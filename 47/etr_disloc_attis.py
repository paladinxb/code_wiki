import requests
import xml.etree.ElementTree as ET
import ctypes
import json
import os
import sys
from datetime import datetime
import io
import uuid
from dotenv import load_dotenv
from logger import get_logger

log = get_logger()
load_dotenv('emdpp_config.env')

def hide_console():
    """Скрывает консольное окно (только для Windows)"""
    if os.name == 'nt':
        kernel32 = ctypes.WinDLL('kernel32')
        user32 = ctypes.WinDLL('user32')
        hWnd = kernel32.GetConsoleWindow()
        if hWnd:
            user32.ShowWindow(hWnd, 0)  # 0 = SW_HIDE

hide_console()

def handle_error(error_msg, level='ERROR'):
    """Декоратор для обработки ошибок с логированием."""
    def decorator(func):
        def wrapper(*args, **kwargs):
            try:
                return func(*args, **kwargs)
            except Exception as e:
                if level.upper() == 'ERROR':
                    log.error(f"{error_msg}: {str(e)}", exc_info=True)
                else:
                    log.warning(f"{error_msg}: {str(e)}", exc_info=True)
                return None if level == 'ERROR' else False
        return wrapper
    return decorator

@handle_error(error_msg="Ошибка создания SOAP-запроса")
def create_soap_request():
    """Создает SOAP-запрос для получения данных дислокации."""
    log.info("Создание SOAP-запроса для получения данных дислокации")
    login = os.getenv('ETRAN_ATTIS_LOGIN')
    password = os.getenv('ETRAN_ATTIS_PASSWORD')

    if not login or not password:
        raise ValueError("Ключи 'ETRAN_ATTIS_LOGIN' и/или 'ETRAN_ATTIS_PASSWORD' не найдены в emdpp_config.env файле.")

    request_xml = f"""<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/" 
                                      xmlns:SOAP-ENC="http://schemas.xmlsoap.org/soap/encoding/" 
                                      xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" 
                                      xmlns:xsd="http://www.w3.org/2001/XMLSchema">
        <SOAP-ENV:Body>
            <m:GetBlock xmlns:m="SysEtranInt" SOAP-ENV:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
                <Login>{login}</Login>
                <Password>{password}</Password>
                <Text xsi:type="xsd:string"><![CDATA[
                    <GetInform>
                        <ns0:getReferenceSPV4664 xmlns:ns0="http://service.siw.pktbcki.rzd/">
                            <ns0:ReferenceSPV4664Request>
                                <idUser>0</idUser>
                                <idReference>14</idReference>
                                <gruzpolOkpos>
                                    <gruzpol_okpo>10230304</gruzpol_okpo>
                                </gruzpolOkpos>
                                <idstr>01</idstr>
                            </ns0:ReferenceSPV4664Request>
                        </ns0:getReferenceSPV4664>
                    </GetInform>
                ]]></Text>
            </m:GetBlock>
        </SOAP-ENV:Body>
    </SOAP-ENV:Envelope>"""
    log.info("SOAP-запрос успешно сформирован")
    return request_xml

@handle_error(error_msg="Ошибка отправки SOAP-запроса")
def send_soap_request(soap_request):
    """Отправляет SOAP-запрос и возвращает ответ."""
    headers = {'Content-Type': 'text/xml; charset=utf-8'}
    log.info(f"Отправка запроса")
    start_time = datetime.now()
    soap_url = os.getenv('URL_ETRAN')
    response = requests.post(soap_url, data=soap_request.encode('utf-8'), headers=headers, timeout=30)
    response_time = (datetime.now() - start_time).total_seconds()
    log.info(f"Ответ получен. Статус: {response.status_code}. Время: {response_time:.2f} сек. Кодировка: {response.apparent_encoding}")
    if response.status_code != 200:
        log.info(f"Ошибка ответа. Код: {response.status_code}. Тело: {response.text[:500]}", 'ERROR')
        return None
    log.info("SOAP-запрос успешно выполнен")
    return response.text

# Парсинг и трансформация
@handle_error(error_msg="Ошибка парсинга SOAP-ответа")
def parse_soap_response(xml_string):
    """Парсит XML-ответ SOAP и возвращает данные в формате JSON."""
    log.info("Начало парсинга XML-ответа")
    result = {'getReferenceSPV4664Response': {}}
    if not xml_string:
        log.info("XML-строка для парсинга пуста", 'ERROR')
        result['getReferenceSPV4664Response']['error'] = "XML-строка для парсинга пуста"
        return result

    xml_string = xml_string.decode('utf-8', errors='replace') if isinstance(xml_string, bytes) else xml_string
    root = ET.fromstring(xml_string)
    text_elem = root.find('.//{SysEtranInt}GetBlockResponse/Text')
    if text_elem is None or text_elem.text is None:
        log.info("Тег 'Text' в GetBlockResponse не найден или пуст")
        result['getReferenceSPV4664Response']['error'] = "Тег 'Text' в GetBlockResponse не найден или пуст"
        return result

    reply_root = ET.fromstring(text_elem.text)
    asoup_reply_elem = reply_root.find('.//ASOUPReply')
    if asoup_reply_elem is None or asoup_reply_elem.text is None:
        log.info("Тег 'ASOUPReply' не найден или пуст")
        result['getReferenceSPV4664Response']['error'] = "Тег 'ASOUPReply' не найден или пуст"
        return result

    asoup_root = ET.fromstring(asoup_reply_elem.text)
    fault_elem = asoup_root.find('.//{http://schemas.xmlsoap.org/soap/envelope/}Fault')
    if fault_elem is not None:
        fault_code = fault_elem.find('faultcode').text or "Неизвестно"
        fault_string = fault_elem.find('faultstring').text or "Неизвестно"
        log.info(f"Ошибка SOAP: faultcode={fault_code}, faultstring={fault_string}")
        result['getReferenceSPV4664Response']['error'] = f"Ошибка SOAP: faultcode={fault_code}, faultstring={fault_string}"
        return result

    return_elem = asoup_root.find('.//return')
    if return_elem is None:
        log.info("Тег 'return' не найден в ASOUPReply")
        result['getReferenceSPV4664Response']['error'] = "Тег 'return' не найден в ASOUPReply"
        return result

    for child in return_elem:
        tag_name = child.tag.split('}')[-1] if '}' in child.tag else child.tag
        is_nil = '{http://www.w3.org/2001/XMLSchema-instance}nil' in child.attrib and child.attrib['{http://www.w3.org/2001/XMLSchema-instance}nil'] == 'true'
        result['getReferenceSPV4664Response'][tag_name] = None if is_nil else child.text

    reference_elem = return_elem.find('.//referenceSPV4664')
    vagons_data = []
    if reference_elem is not None:
        rows = reference_elem.findall('row')
        if rows:
            for row in rows:
                vagon_data = {field.tag.split('}')[-1] if '}' in field.tag else field.tag: 
                              None if '{http://www.w3.org/2001/XMLSchema-instance}nil' in field.attrib and 
                                      field.attrib['{http://www.w3.org/2001/XMLSchema-instance}nil'] == 'true' 
                              else field.text 
                              for field in row}
                vagons_data.append(vagon_data)
            log.info(f"Извлечено {len(vagons_data)} вагонов")
        else:
            log.info("Тег 'row' не найден внутри 'referenceSPV4664'. Вагонов нет или структура XML иная.")
    result['getReferenceSPV4664Response']['vagons'] = vagons_data
    log.info("Парсинг XML-ответа успешно завершен")
    return result

@handle_error(error_msg="Ошибка трансформации данных вагонов")
def transform_vagons_data(parsed_data):
    """Трансформирует данные вагонов в словарь по NOM_VAG."""
    log.info("Начало трансформации данных о вагонах")
    if not parsed_data or 'getReferenceSPV4664Response' not in parsed_data:
        log.info("Нет данных getReferenceSPV4664Response для трансформации", 'WARNING')
        return None

    response_data = parsed_data['getReferenceSPV4664Response']
    vagons = response_data.get('vagons', [])
    if not vagons:
        log.info("Список 'vagons' пуст или отсутствует в ответе", 'WARNING')
        return {key: value for key, value in response_data.items() if key != 'vagons'} | {'vagons_by_nom_vag': {}}

    transformed_vagons = {vagon.get('NOM_VAG'): vagon.copy() for vagon in vagons if vagon.get('NOM_VAG')}
    log.info(f"Трансформировано {len(transformed_vagons)} вагонов.")
    return {key: value for key, value in response_data.items() if key != 'vagons'} | {'vagons_by_nom_vag': transformed_vagons}


def custom_format_json_output(data_to_format, pretty_print_main=True, compact_vagons=True):
    """
    Форматирует JSON: основная структура с отступами, а список вагонов - компактно.
    """
    if not compact_vagons or \
       not isinstance(data_to_format, dict) or \
       'data' not in data_to_format or \
       not isinstance(data_to_format['data'], dict) or \
       'getReferenceSPV4664Response' not in data_to_format['data'] or \
       not isinstance(data_to_format['data']['getReferenceSPV4664Response'], dict) or \
       'vagons' not in data_to_format['data']['getReferenceSPV4664Response'] or \
       not isinstance(data_to_format['data']['getReferenceSPV4664Response']['vagons'], list):
        
        # Если структура не та или не нужно компактное форматирование вагонов, используем стандартный dumps
        return json.dumps(data_to_format, ensure_ascii=False, indent=2 if pretty_print_main else None)

    # Создаем глубокую копию, чтобы не изменять оригинальные данные
    data_copy = json.loads(json.dumps(data_to_format))

    vagons_list = data_copy['data']['getReferenceSPV4664Response']['vagons']
    
    placeholders = {}
    compact_vagon_strings = []

    for i, vagon_obj in enumerate(vagons_list):
        placeholder = f"__VAGON_PLACEHOLDER_{uuid.uuid4()}__"
        compact_json_vagon = json.dumps(vagon_obj, ensure_ascii=False, separators=(',', ':'))
        placeholders[placeholder] = compact_json_vagon
        compact_vagon_strings.append(placeholder) # Сохраняем только плейсхолдер для замены

    # Заменяем список объектов вагонов на список плейсхолдеров в копии данных
    data_copy['data']['getReferenceSPV4664Response']['vagons'] = compact_vagon_strings
    
    formatted_json_with_placeholders = json.dumps(data_copy, ensure_ascii=False, indent=2)
    
    final_json_string = formatted_json_with_placeholders
    for placeholder, compact_vagon_str in placeholders.items():
        # Плейсхолдер в formatted_json_with_placeholders будет выглядеть как: "___VAGON_PLACEHOLDER_..."
        # Мы должны заменить эту строку (включая кавычки) на compact_vagon_str (которая уже является валидной JSON строкой объекта)
        final_json_string = final_json_string.replace(f'"{placeholder}"', compact_vagon_str)
        
    return final_json_string

# Основная логика
def main():
    log.info("Запуск скрипта wagons_attis_disloc")
    result = {'status': 'error', 'message': 'Неизвестная ошибка', 'data': None}

    soap_request = create_soap_request()
    if soap_request:
        response_text = send_soap_request(soap_request)
        if response_text:
            wagons_info = parse_soap_response(response_text)
            if not wagons_info or 'error' in wagons_info.get('getReferenceSPV4664Response', {}):
                result['message'] = wagons_info.get('getReferenceSPV4664Response', {}).get('error', 'Ошибка парсинга SOAP-ответа')
                result['data'] = wagons_info
            else:
                log.info("Данные успешно получены и распарсены.")
                result['status'] = 'success'
                result['message'] = 'Данные успешно получены и сохранены'
                result['data'] = wagons_info

    return result

if __name__ == "__main__":
    if sys.stdout.encoding != 'utf-8':
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    if sys.stderr.encoding != 'utf-8':
        sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

    result = main()
    print(custom_format_json_output(result, pretty_print_main=True, compact_vagons=True))