import json
import requests
import sys
import os
import logging
import xml.etree.ElementTree as ET
import io

# Настройка кодировки вывода для поддержки UTF-8
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

# Настройка логирования
log_folder = os.path.join(os.path.dirname(__file__), 'logs')
os.makedirs(log_folder, exist_ok=True)
logging.basicConfig(
    filename=os.path.join(log_folder, 'etr_vag.log'),
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    encoding='utf-8'
)

# URL SOAP-сервиса
SOAP_URL = "http://10.248.35.14:8092/AppServer/IEtranSysservice"

# Шаблон SOAP-запроса для поиска по номеру вагона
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
            <invoiceByCar version="1.0">
                <car>
                    <carNumber value="{wag_number}"/>
                </car>
                <all/>
                <useMod11/>
            </invoiceByCar>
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
        
        result = {'invoiceByCarReply': {}}
        
        # Обрабатываем основные элементы ответа
        for child in reply_root:
            tag_name = child.tag
            if tag_name not in ['inv', 'car']:
                result['invoiceByCarReply'][tag_name] = extract_attributes(child)
        
        # Обрабатываем список накладных
        invoices = reply_root.findall('inv')
        if invoices:
            result['invoiceByCarReply']['inv'] = [extract_attributes(inv) for inv in invoices]
        
        # Обрабатываем информацию о вагоне
        car_info = reply_root.find('car')
        if car_info:
            result['invoiceByCarReply']['car'] = extract_attributes(car_info)
        
        result = simplify_dict(result)
        logging.info("Парсинг XML-ответа успешно завершен")
        return result
    except Exception as e:
        logging.error(f"Ошибка при парсинге XML: {e}")
        raise

# Функция для отправки SOAP-запроса с номером вагона
def send_soap_request(wag_number):
    logging.info(f"Отправка SOAP-запроса для номера вагона: {wag_number}")
    
    soap_request = SOAP_TEMPLATE.format(wag_number=wag_number)
    headers = {
        "Content-Type": "text/xml; charset=utf-8",
        "SOAPAction": "SysEtranInt#GetBlock"
    }
    
    try:
        logging.info(f"Отправка запроса на {SOAP_URL}")
        response = requests.post(SOAP_URL, data=soap_request, headers=headers)
        response.raise_for_status()
        logging.info("SOAP-запрос успешно выполнен")
        
        parsed_response = parse_xml_to_dict(response.text)
        
        # Преобразуем в JSON и выводим в терминал
        json_response = json.dumps(parsed_response, ensure_ascii=False, indent=4)
        print(json_response)
        
        # Сохранение распарсенного JSON в папку D:/49/processed_vag
        processed_dir = "D:/49/processed_vag"
        os.makedirs(processed_dir, exist_ok=True)
        processed_file = os.path.join(processed_dir, f"processed_{wag_number}.json")
        logging.info(f"Сохранение распарсенного JSON в файл: {processed_file}")
        
        response_dict = {"wag_number": wag_number, "parsed_response": parsed_response}
        try:
            json_str = json.dumps(response_dict, ensure_ascii=False, indent=4)
            with open(processed_file, "w", encoding="utf-8") as f:
                f.write(json_str)
        except Exception as e:
            logging.error(f"Ошибка сохранения JSON: {e}")
            return {"status": "error", "message": f"Ошибка сохранения JSON: {e}"}
        
        return {
            "status": "success",
            "message": f"Данные успешно получены, ответ сохранен в {processed_file}",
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
    logging.info("Запуск скрипта etr_vag.py")
    
    # Проверка, что передан ровно один аргумент (wag_number)
    if len(sys.argv) != 2:
        error_msg = "Требуется номер вагона (8 цифр)"
        logging.error(f"Неверное количество аргументов: {len(sys.argv)-1}. {error_msg}")
        result = {"status": "error", "message": error_msg}
        print(json.dumps(result, ensure_ascii=False))
        return
    
    # Получение номера вагона из аргумента командной строки
    wag_number = sys.argv[1]
    
    # Проверка, что номер вагона — строка из 8 цифр
    if not isinstance(wag_number, str) or not wag_number.isdigit() or len(wag_number) != 8:
        error_msg = "Номер вагона должен быть строкой из 8 цифр"
        logging.error(f"Неверный формат номера вагона: {wag_number}")
        result = {"status": "error", "message": error_msg}
        print(json.dumps(result, ensure_ascii=False))
        return
    
    # Выполнение SOAP-запроса
    result = send_soap_request(wag_number)
    logging.info("Запрос выполнен")

if __name__ == '__main__':
    main()