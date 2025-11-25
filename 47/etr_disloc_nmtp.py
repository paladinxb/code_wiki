import requests
from lxml import etree
import ctypes
import json
import os
import sys
from datetime import datetime, timedelta
import io
from dotenv import load_dotenv
from logger import get_logger

log = get_logger()
load_dotenv('emdpp_config.env')

# --- КОНФИГУРАЦИЯ ---
BASE_DIR = os.path.dirname(os.path.abspath(__file__)) 
CACHE_FOLDER = os.path.join(BASE_DIR, "cache")
os.makedirs(CACHE_FOLDER, exist_ok=True) # Создаем папку для кэша, если ее нет

# --- КОНФИГУРАЦИЯ КЭШИРОВАНИЯ ---
CACHE_ENABLED = True
CACHE_LIFETIME_SECONDS = 600 # 10 минут
CACHE_FILE = os.path.join(CACHE_FOLDER, "nmtp_disloc_cache.json")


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
    """Создает SOAP-запрос для получения данных дислокации НМТП."""
    log.info("Создание SOAP-запроса для НМТП")
    login = os.getenv('ETRAN_NMTP_LOGIN')
    password = os.getenv('ETRAN_NMTP_PASSWORD')

    if not login or not password:
        raise ValueError("Ключи 'ETRAN_NMTP_LOGIN' и/или 'ETRAN_NMTP_PASSWORD' не найдены в emdpp_config.env")

    return f"""<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/"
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
                                <gruzpol_okpo>01126022</gruzpol_okpo>
                            </gruzpolOkpos>
                            <idstr>01</idstr>
                        </ns0:ReferenceSPV4664Request>
                    </ns0:getReferenceSPV4664>
                </GetInform>
            ]]></Text>
        </m:GetBlock>
    </SOAP-ENV:Body>
</SOAP-ENV:Envelope>"""

@handle_error(error_msg="Ошибка отправки SOAP-запроса")
def send_soap_request(soap_request):
    """Отправляет SOAP-запрос и возвращает ответ в виде байтов."""
    headers = {'Content-Type': 'text/xml; charset=utf-8'}
    soap_url = os.getenv('URL_ETRAN')
    if not soap_url:
        raise ValueError("Ключ 'URL_ETRAN' не найден в emdpp_config.env")
    
    log.info(f"Отправка запроса на {soap_url}")
    start_time = datetime.now()
    response = requests.post(soap_url, data=soap_request.encode('utf-8'), headers=headers, timeout=120)
    response_time = (datetime.now() - start_time).total_seconds()
    
    log.info(f"Ответ получен. Статус: {response.status_code}. Время: {response_time:.2f} сек.")
    response.raise_for_status() # Вызовет исключение для кодов 4xx/5xx
    
    log.info("SOAP-запрос успешно выполнен")
    return response.content

@handle_error(error_msg="Ошибка парсинга SOAP-ответа")
def parse_soap_response_lxml(xml_bytes):
    """Парсит XML-ответ SOAP с помощью lxml и возвращает данные в виде словаря."""
    log.info("Начало парсинга XML-ответа с помощью lxml")
    if not xml_bytes:
        return {'getReferenceSPV4664Response': {'error': "XML-данные для парсинга пусты"}}

    ns = {
        'soapenv': 'http://schemas.xmlsoap.org/soap/envelope/',
        'etran': 'SysEtranInt',
        'xsi': 'http://www.w3.org/2001/XMLSchema-instance'
    }

    parser = etree.XMLParser(recover=True, huge_tree=True)
    root = etree.fromstring(xml_bytes, parser)

    text_elem = root.find('.//etran:GetBlockResponse/Text', namespaces=ns)
    if text_elem is None or not text_elem.text:
        return {'getReferenceSPV4664Response': {'error': "Тег 'Text' в GetBlockResponse не найден или пуст"}}

    reply_root = etree.fromstring(text_elem.text.encode('utf-8'), parser)
    asoup_reply_elem = reply_root.find('.//ASOUPReply')
    if asoup_reply_elem is None or not asoup_reply_elem.text:
        return {'getReferenceSPV4664Response': {'error': "Тег 'ASOUPReply' не найден или пуст"}}

    asoup_root = etree.fromstring(asoup_reply_elem.text.encode('utf-8'), parser)

    fault_elem = asoup_root.find('.//soapenv:Fault', namespaces=ns)
    if fault_elem is not None:
        fault_string = fault_elem.findtext('faultstring', default="Неизвестно")
        log.error(f"Ошибка SOAP в ответе: {fault_string}")
        return {'getReferenceSPV4664Response': {'error': f"Ошибка SOAP: {fault_string}"}}

    return_elem = asoup_root.find('.//return')
    if return_elem is None:
        return {'getReferenceSPV4664Response': {'error': "Тег 'return' не найден в ASOUPReply"}}

    result = {'getReferenceSPV4664Response': {}}
    for child in return_elem:
        tag_name = etree.QName(child.tag).localname
        if tag_name != 'referenceSPV4664':
             is_nil = child.get(f'{{{ns["xsi"]}}}nil') == 'true'
             result['getReferenceSPV4664Response'][tag_name] = None if is_nil else child.text

    vagons_data = []
    rows = return_elem.xpath('.//referenceSPV4664/row')
    if rows:
        for row in rows:
            vagon_data = {etree.QName(field.tag).localname: (None if field.get(f'{{{ns["xsi"]}}}nil') == 'true' else field.text) for field in row}
            vagons_data.append(vagon_data)
        log.info(f"Извлечено {len(vagons_data)} вагонов")

    result['getReferenceSPV4664Response']['vagons'] = vagons_data
    log.info("Парсинг XML-ответа успешно завершен")
    return result

def save_to_cache(data):
    """Сохраняет данные в кэш-файл."""
    if not CACHE_ENABLED:
        return
    try:
        with open(CACHE_FILE, 'w', encoding='utf-8') as f:
            # Используем компактный формат для экономии места и ускорения записи/чтения
            json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
        log.info(f"Результат сохранен в кэш: {CACHE_FILE}")
    except Exception as e:
        log.error(f"Не удалось сохранить кэш: {e}", exc_info=True)

def load_from_cache():
    """Загружает данные из кэша, если он валиден."""
    if not CACHE_ENABLED or not os.path.exists(CACHE_FILE):
        return None
    
    try:
        cache_age = datetime.now() - datetime.fromtimestamp(os.path.getmtime(CACHE_FILE))
        if cache_age < timedelta(seconds=CACHE_LIFETIME_SECONDS):
            log.info("Возврат данных из свежего кэша.")
            with open(CACHE_FILE, 'r', encoding='utf-8') as f:
                return json.load(f)
        else:
            log.info("Кэш устарел.")
            return None
    except Exception as e:
        log.error(f"Ошибка чтения кэша: {e}", exc_info=True)
        return None

# Основная логика
def main():
    """Основная функция выполнения скрипта."""
    log.info("Запуск скрипта etr_nmtp_disloc")
    hide_console()
    
    # 1. Попытка загрузить из кэша
    cached_result = load_from_cache()
    if cached_result:
        return cached_result
    
    log.info("Кэш не найден или устарел. Выполнение нового запроса.")
    result = {'status': 'error', 'message': 'Неизвестная ошибка', 'data': None}
    
    # 2. Создание и отправка запроса
    soap_request = create_soap_request()
    if not soap_request:
        result['message'] = 'Не удалось создать SOAP запрос'
        return result

    response_content = send_soap_request(soap_request)
    if not response_content:
        result['message'] = 'Ошибка при отправке SOAP запроса или пустой ответ'
        return result

    # 3. Парсинг ответа
    wagons_info = parse_soap_response_lxml(response_content)
    if not wagons_info:
        result['message'] = "Критическая ошибка при парсинге SOAP-ответа. См. лог для деталей."
        return result
        
    if 'error' in wagons_info.get('getReferenceSPV4664Response', {}):
        result['message'] = wagons_info['getReferenceSPV4664Response']['error']
        result['data'] = wagons_info
    else:
        result['status'] = 'success'
        result['message'] = 'Данные успешно получены'
        result['data'] = wagons_info
        
        # 4. Сохранение в кэш при успехе
        save_to_cache(result)

    return result

if __name__ == "__main__":
    # Настройка кодировок для корректного вывода в консоль
    if sys.stdout.encoding != 'utf-8':
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    if sys.stderr.encoding != 'utf-8':
        sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

    final_result = main()

    # Вывод результата в компактном формате JSON
    print(json.dumps(final_result, ensure_ascii=False, separators=(',', ':')))