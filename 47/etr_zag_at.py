import json
import requests
import sys
import os
import logging
import xml.etree.ElementTree as ET
import io
from datetime import datetime
import re

# Настройка кодировки вывода для поддержки UTF-8
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

# Настройка логирования
log_folder = os.path.join(os.path.dirname(__file__), 'logs')
os.makedirs(log_folder, exist_ok=True)
logging.basicConfig(
    filename=os.path.join(log_folder, 'etr_zag_at.log'),
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    encoding='utf-8'
)

# URL SOAP-сервиса
SOAP_URL = "http://10.248.35.14:8092/AppServer/IEtranSysservice"

# Шаблон SOAP-запроса для получения информации о вагонах
SOAP_TEMPLATE = """<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                  xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                  xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"
                  xmlns:sys="SysEtranInt">
   <soapenv:Header/>
   <soapenv:Body>
      <sys:GetBlock soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
         <Login xsi:type="xsd:string">СЕЛИН_СА_АСУ</Login>
         <Password xsi:type="xsd:string">DvKAttEnt*1374</Password>
         <Text xsi:type="xsd:string"><![CDATA[
            <invoiceFiledCars/>
         ]]></Text>
      </sys:GetBlock>
   </soapenv:Body>
</soapenv:Envelope>"""

# Функция для извлечения атрибутов и вложенных тегов из XML
def extract_attributes(element):
    result = {}
    for attr in element.attrib:
        result[attr] = element.attrib[attr]
    
    if element.text and element.text.strip():
        result['value'] = element.text.strip()
    
    for child in element:
        child_tag = child.tag
        child_data = extract_attributes(child)
        if child_data:
            if child_tag in result:
                if not isinstance(result[child_tag], list):
                    result[child_tag] = [result[child_tag]]
                result[child_tag].append(child_data)
            else:
                result[child_tag] = child_data
    
    return result

# Функция для упрощения структуры JSON (убирает вложенные словари с 'value')
def simplify_dict(data):
    if isinstance(data, dict):
        if len(data) == 1 and 'value' in data:
            return data['value']
        return {k: simplify_dict(v) for k, v in data.items()}
    elif isinstance(data, list):
        return [simplify_dict(item) for item in data]
    return data

# Функция для парсинга XML и преобразования в словарь
def parse_xml_to_dict(xml_string):
    logging.info("Начало парсинга XML-ответа")
    try:
        root = ET.fromstring(xml_string)
        
        get_invoice_reply = root.find('.//{SysEtranInt}GetBlockResponse/Text').text
        reply_root = ET.fromstring(get_invoice_reply)
        
        result = {'invoiceFiledCarsReply': extract_attributes(reply_root)}
        result = simplify_dict(result)
        
        logging.info("Парсинг XML-ответа успешно завершен")
        return result
    except Exception as e:
        logging.error(f"Ошибка при парсинге XML: {e}")
        raise

# Функция для очистки поля DocDescription
def clean_doc_description(data):
    """
    Ищет и очищает поле DocDescription в структуре данных, 
    извлекая номер накладной (2 кириллические буквы + 6 цифр).
    """
    try:
        cars = data.get('invoiceFiledCarsReply', {}).get('invoiceFiledCar')
        if not cars:
            logging.info("Список вагонов для очистки пуст.")
            return

        if not isinstance(cars, list):
            cars = [cars]

        for car in cars:
            document = car.get('Document')
            if document and 'DocDescription' in document:
                original_desc = document['DocDescription']
                match = re.search(r'[а-яА-Я]{2}\d{6}', original_desc)
                
                if match:
                    cleaned_desc = match.group(0)
                    document['DocDescription'] = cleaned_desc
                    logging.info(f"Очищено DocDescription: '{original_desc}' -> '{cleaned_desc}'")

    except (KeyError, TypeError, AttributeError) as e:
        logging.warning(f"Не удалось очистить DocDescription, структура данных не соответствует ожидаемой: {e}")

# Функция для отправки SOAP-запроса
def send_soap_request():
    logging.info("Отправка SOAP-запроса для получения информации о вагонах")
    
    headers = {
        "Content-Type": "text/xml; charset=utf-8",
        "SOAPAction": "SysEtranInt#GetBlock"
    }
    
    try:
        logging.info(f"Отправка запроса на {SOAP_URL}")
        response = requests.post(SOAP_URL, data=SOAP_TEMPLATE, headers=headers)
        response.raise_for_status()
        logging.info("SOAP-запрос успешно выполнен")
        
        parsed_response = parse_xml_to_dict(response.text)
        
        clean_doc_description(parsed_response)
        
        # Преобразуем в JSON и выводим в терминал
        json_response = json.dumps(parsed_response, ensure_ascii=False, indent=4)
        print(json_response)
        
        # Сохранение ответа с меткой времени
        responses_dir = "D:/49/responses_zag"
        os.makedirs(responses_dir, exist_ok=True)
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        response_file = os.path.join(responses_dir, f"response_{timestamp}.json")
        logging.info(f"Сохранение ответа в файл: {response_file}")
        
        with open(response_file, "w", encoding="utf-8") as f:
            f.write(json_response)
        
        return {
            "status": "success",
            "message": f"Данные успешно получены, ответ сохранен в {response_file}",
            "response": parsed_response
        }
    
    except requests.exceptions.HTTPError as http_err:
        logging.error(f"HTTP ошибка: {http_err}")
        return {"status": "error", "message": f"HTTP ошибка: {http_err}"}
    except requests.exceptions.ConnectionError as conn_err:
        logging.error(f"Ошибка соединения: {conn_err}")
        return {"status": "error", "message": "Ошибка соединения"}
    except requests.exceptions.RequestException as req_err:
        logging.error(f"Ошибка запроса: {req_err}")
        return {"status": "error", "message": f"Ошибка запроса: {req_err}"}
    except Exception as e:
        logging.error(f"Неизвестная ошибка: {e}")
        return {"status": "error", "message": f"Неизвестная ошибка: {e}"}

# Основная функция
def main():
    logging.info("Запуск скрипта etr_zag_at.py")
    
    # Выполнение SOAP-запроса
    result = send_soap_request()
    logging.info("Запрос выполнен")

if __name__ == '__main__':
    main()