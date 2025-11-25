import requests
import ctypes
import xml.etree.ElementTree as ET
import json
import os
import sys
import io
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

def create_soap_request():
    """Создает XML-тело SOAP запроса, читая учетные данные из .env."""
    login = os.getenv('EMD_PP_LOGIN_ATTIS')
    password = os.getenv('EMD_PP_PASSWORD_ATTIS')
    
    if not login or not password:
        raise ValueError("Ключи 'EMD_PP_LOGIN_ATTIS' и/или 'EMD_PP_PASSWORD_ATTIS' не найдены в .env файле.")
    
    return f"""<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:asu="http://asuer.emdpp.pktbcdt.rzd/">
   <soapenv:Header/>
   <soapenv:Body>
      <asu:Execute>
         <asu:Login>{login}</asu:Login>
         <asu:Password>{password}</asu:Password>
         <asu:Text><![CDATA[<get_disloc/>]]></asu:Text>
      </asu:Execute>
   </soapenv:Body>
</soapenv:Envelope>"""

def parse_and_extract_wagons(inner_xml_text):
    """
    Парсит внутренний XML и извлекает все атрибуты.
    """
    inner_root = ET.fromstring(inner_xml_text)
    vagons = []
    
    for train in inner_root.findall('.//train'):
        # Собираем все атрибуты тега <train>
        train_data = train.attrib
        
        for otpr in train.findall('.//otpr'):
            # Собираем все атрибуты тега <otpr>
            otpr_data = otpr.attrib
            
            for wagon in otpr.findall('.//wagon'):
                # Собираем все атрибуты тега <wagon>
                wagon_data = wagon.attrib
                
                # Объединяем словари с данными от train, otpr и wagon в один
                full_wagon_info = {**train_data, **otpr_data, **wagon_data}
                vagons.append(full_wagon_info)
    
    return vagons

def process_soap_response(response_text):
    """
    Извлекает внутренний XML из SOAP-ответа и передает его парсеру вагонов.
    """
    try:
        # Убираем BOM, если он есть, так как он может мешать парсингу
        if response_text.startswith('\ufeff'):
            response_text = response_text[1:]
            
        root = ET.fromstring(response_text)
        ns = {'asu': 'http://asuer.emdpp.pktbcdt.rzd/'}
        
        text_element = root.find('.//asu:Text', ns)
        if text_element is None or not text_element.text:
            raise ValueError("Тег <asu:Text> с данными ответа не найден или пуст.")
        
        inner_xml_text = text_element.text
        return parse_and_extract_wagons(inner_xml_text)
    
    except ET.ParseError as e:
        # Добавляем контекст к ошибке, чтобы было понятнее
        raise ValueError(f"Ошибка парсинга SOAP-конверта: {e}") from e

def format_custom_json(result_data):
    """
    Создает JSON-строку с кастомным форматированием.
    Основная структура отформатирована с отступами, а каждый вагон
    записан в одну компактную строку для лучшей читаемости и производительности.
    """
    # Извлекаем список вагонов
    vagons = result_data.get('data', {}).get('getReferenceSPV4664Response', {}).get('vagons', [])

    # Форматируем каждый вагон в одну строку
    vagons_lines = []
    if vagons:
        for vagon in vagons:
            # json.dumps без отступов для компактности
            vagons_lines.append('        ' + json.dumps(vagon, ensure_ascii=False))
    
    # Собираем итоговую строку
    vagons_block = ',\n'.join(vagons_lines)
    
    # Используем f-string для сборки финального JSON
    return f"""{{
  "status": {json.dumps(result_data.get('status'), ensure_ascii=False)},
  "message": {json.dumps(result_data.get('message'), ensure_ascii=False)},
  "data": {{
    "getReferenceSPV4664Response": {{
      "vagons": [
{vagons_block}
      ]
    }}
  }}
}}"""

def main():
    """Основная логика скрипта."""
    log.info("Запуск скрипта etr_at_disloc_emdpp.py")
    result_data = None
    
    try:
        # 1. Скрываем консоль
        hide_console()

        # 2. Создаем и отправляем SOAP-запрос
        soap_url = os.getenv('URL')
        if not soap_url:
            raise ValueError("Ключ 'URL' не найден в .env файле.")
        
        soap_request = create_soap_request()
        
        log.info(f"Отправка запроса на {soap_url}")
        response = requests.post(
            soap_url,
            data=soap_request.encode('utf-8'), # Явно кодируем в UTF-8
            headers={'Content-Type': 'text/xml; charset=utf-8'}
        )
        response.raise_for_status() # Проверка на ошибки HTTP (4xx, 5xx)
        response_text = response.text
        log.info(f"Ответ получен, статус {response.status_code}, длина {len(response_text)} байт.")

        # 3. Обрабатываем ответ и извлекаем данные
        wagons_data = process_soap_response(response_text)
        log.info(f"Успешно обработано {len(wagons_data)} вагонов.")
        
        # 4. Формируем успешный результат
        result_data = {
            'status': 'success',
            'message': f'Данные по {len(wagons_data)} вагонам успешно получены',
            'data': {'getReferenceSPV4664Response': {'vagons': wagons_data}}
        }

    except requests.exceptions.RequestException as e:
        error_message = f"Сетевая ошибка: {e}"
        log.error(error_message, 'ERROR')
        result_data = {'status': 'error', 'message': error_message, 'data': None}
        
    except ValueError as e:
        error_message = f"Ошибка данных или конфигурации: {e}"
        log.error(error_message, 'ERROR')
        result_data = {'status': 'error', 'message': error_message, 'data': None}

    except Exception as e:
        error_message = f"Непредвиденная ошибка: {e}"
        log.error(error_message, 'ERROR')
        result_data = {'status': 'error', 'message': error_message, 'data': None}

    finally:
        # Этот блок выполнится всегда, гарантируя вывод результата для Node.js
        if result_data is None:
             # На случай, если что-то пошло не так до инициализации result_data
            result_data = {'status': 'error', 'message': 'Неизвестная критическая ошибка в блоке finally', 'data': None}
        
        # Форматируем и выводим результат в stdout
        custom_formatted_output = format_custom_json(result_data)
        print(custom_formatted_output)
        log.info("Завершение скрипта.")

if __name__ == "__main__":
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')
    main()