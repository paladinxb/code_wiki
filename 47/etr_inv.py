import json
import requests
import sys
import os
import logging
from datetime import datetime
import xml.etree.ElementTree as ET
import io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

# Настройка логирования
log_folder = os.path.join(os.path.dirname(__file__), 'logs')
os.makedirs(log_folder, exist_ok=True)
logging.basicConfig(
    filename=os.path.join(log_folder, 'etr_inv.log'),
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    encoding='utf-8'
)

# URL SOAP-сервиса
SOAP_URL = "http://10.248.35.14:8092/AppServer/IEtranSysservice"

# Шаблон SOAP-запроса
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
            <getInvoice version="1.0">
                <invNumber value="{invoice_number}"/>
                <useMod11/>
                <useValid/>
            </getInvoice>
         ]]></Text>
      </sys:GetBlock>
   </soapenv:Body>
</soapenv:Envelope>"""

# Русский алфавит для дешифровки. С кириллицей проблемы при передаче
RUSSIAN_ALPHABET = [
    'А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ё', 'Ж', 'З', 'И', 'Й',
    'К', 'Л', 'М', 'Н', 'О', 'П', 'Р', 'С', 'Т', 'У', 'Ф',
    'Х', 'Ц', 'Ч', 'Ш', 'Щ', 'Ъ', 'Ы', 'Ь', 'Э', 'Ю', 'Я'
]

# Функция для извлечения атрибутов и вложенных тегов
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

# Функция для упрощения структуры (убираем вложенные словари с 'value'). Будет написано просто Название: значение
def simplify_dict(data):
    if isinstance(data, dict):
        if len(data) == 1 and 'value' in data:
            return data['value']
        return {k: simplify_dict(v) for k, v in data.items()}
    elif isinstance(data, list):
        return [simplify_dict(item) for item in data]
    return data

# Функция для фильтрации данных на основе правил из файла rules.json
def filter_data(data, rules):
    if not isinstance(data, dict):
        return data
    
    filtered_data = {}
    for key, value in data.items():
        if key in rules and rules[key]:
            logging.debug(f"Фильтрация: включаем атрибут {key}")
            filtered_data[key] = filter_data(value, rules)
        else:
            logging.debug(f"Фильтрация: исключаем атрибут {key}")
    
    return filtered_data

# Функция для парсинга XML и преобразования в словарь
def parse_xml_to_dict(xml_string):
    logging.info("Начало парсинга XML-ответа")
    try:
        root = ET.fromstring(xml_string)
        
        get_invoice_reply = root.find('.//{SysEtranInt}GetBlockResponse/Text').text
        reply_root = ET.fromstring(get_invoice_reply)
        
        result = {'getInvoiceReply': {}}
        
        for child in reply_root:
            tag_name = child.tag
            if tag_name not in ['invFreight', 'invDistance', 'invCar', 'invDue', 'invSPC', 'invDOC', 'invOtprRoute']:
                result['getInvoiceReply'][tag_name] = extract_attributes(child)
        
        freight = reply_root.find('invFreight')
        if freight:
            result['getInvoiceReply']['invFreight'] = extract_attributes(freight)
        
        distances = reply_root.findall('invDistance')
        result['getInvoiceReply']['invDistance'] = [extract_attributes(dist) for dist in distances]
        
        cars = reply_root.findall('invCar')
        if not cars:
            logging.warning("Вагоны (invCar) не найдены в XML")
        else:
            cars_data = [extract_attributes(car) for car in cars]
            logging.info(f"Извлечено {len(cars)} вагонов")
            logging.debug(f"Данные по вагонам: {str(cars_data[:1])[:50]}...")
            result['getInvoiceReply']['invCar'] = cars_data
        
        dues = reply_root.findall('invDue')
        result['getInvoiceReply']['invDue'] = [extract_attributes(due) for due in dues]
        
        spcs = reply_root.findall('invSPC')
        result['getInvoiceReply']['invSPC'] = [extract_attributes(spc) for spc in spcs]
        
        docs = reply_root.findall('invDOC')
        result['getInvoiceReply']['invDOC'] = [extract_attributes(doc) for doc in docs]
        
        otpr_route = reply_root.find('invOtprRoute')
        if otpr_route:
            route_data = extract_attributes(otpr_route)
            result['getInvoiceReply']['invOtprRoute'] = route_data
        
        if 'invCar' not in result['getInvoiceReply']:
            logging.error("invCar отсутствует в result['getInvoiceReply'] после извлечения")
        else:
            logging.info(f"invCar присутствует в результате, количество вагонов: {len(result['getInvoiceReply']['invCar'])}")
        
        result = simplify_dict(result)
        
        if 'invCar' not in result['getInvoiceReply']:
            logging.error("invCar отсутствует в result['getInvoiceReply'] после simplify_dict")
        else:
            logging.info(f"invCar присутствует после simplify_dict, количество вагонов: {len(result['getInvoiceReply']['invCar'])}")
            logging.debug(f"Данные по вагонам после simplify: {str(result['getInvoiceReply']['invCar'][:1])[:50]}...")
        
        logging.info("Парсинг XML-ответа успешно завершен")
        return result
    except Exception as e:
        logging.error(f"Ошибка при парсинге XML: {e}")
        raise

def decode_invoice_number(number_str):
    logging.info(f"Получена строка для дешифровки: {number_str}")
    
    if not number_str.isdigit() or len(number_str) != 10:
        error_msg = "Требуется строка из ровно 10 цифр"
        logging.error(f"Ошибка дешифровки: {error_msg}")
        return None, error_msg
    
    numbers = [int(digit) for digit in number_str]
    first_code = numbers[0] * 10 + numbers[1]
    second_code = numbers[2] * 10 + numbers[3]
    
    if first_code < 1 or first_code > 33 or second_code < 1 or second_code > 33:
        error_msg = "Коды букв должны быть в диапазоне 01-33"
        logging.error(f"Ошибка дешифровки: {error_msg}")
        return None, error_msg
    
    first_letter = RUSSIAN_ALPHABET[first_code - 1]
    second_letter = RUSSIAN_ALPHABET[second_code - 1]
    digits = number_str[4:]
    invoice_number = f"{first_letter}{second_letter}{digits}"
    logging.info(f"Итоговый номер накладной: {invoice_number}")
    return invoice_number, None

def send_soap_request(invoice_number):
    logging.info(f"Отправка SOAP-запроса для номера: {invoice_number}")
    
    soap_request = SOAP_TEMPLATE.format(invoice_number=invoice_number)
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
        
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        output_file = f"responses/response_{invoice_number}_{timestamp}.json"
        
        os.makedirs("responses", exist_ok=True)
        logging.info(f"Сохранение ответа в файл: {output_file}")
        
        if 'invCar' not in parsed_response['getInvoiceReply']:
            logging.error("invCar отсутствует в parsed_response перед сохранением")
        else:
            #logging.info(f"invCar в parsed_response перед сохранением, вагонов: {len(parsed_response['getInvoiceReply']['invCar'])}")
            logging.debug(f"Первый вагон перед сохранением: {str(parsed_response['getInvoiceReply']['invCar'][0])[:50]}...")
        
        response_dict = {"invoice_number": invoice_number, "parsed_response": parsed_response}
        try:
            json_str = json.dumps(response_dict, ensure_ascii=False, indent=4)
            logging.debug(f"Итоговый JSON после сериализации: {json_str[:50]}...")
        except Exception as e:
            logging.error(f"Ошибка сериализации JSON: {e}")
            raise
        
        with open(output_file, "w", encoding="utf-8") as f:
            f.write(json_str)
        
        # Читаем правила из rules.json
        logging.info("Чтение правил из rules.json")
        try:
            with open("rules.json", "r", encoding="utf-8") as f:
                rules = json.load(f)
        except FileNotFoundError:
            logging.error("Файл rules.json не найден")
            return {"status": "error", "message": "Файл rules.json не найден"}
        except Exception as e:
            logging.error(f"Ошибка чтения rules.json: {e}")
            return {"status": "error", "message": f"Ошибка чтения rules.json: {e}"}
        
        # Фильтруем данные на основе правил
        logging.info("Фильтрация данных на основе правил")
        filtered_get_invoice_reply = filter_data(parsed_response['getInvoiceReply'], rules)
        filtered_response = {'getInvoiceReply': filtered_get_invoice_reply}
        
        # Логируем результат фильтрации
        logging.debug(f"Отфильтрованные данные: {str(filtered_response)[:50]}...")
        
        # Сохраняем отфильтрованный JSON в папку processed с фиксированным именем
        processed_file = f"processed/processed_{invoice_number}.json"
        os.makedirs("processed", exist_ok=True)
        logging.info(f"Сохранение отфильтрованного ответа в файл: {processed_file}")
        
        filtered_dict = {"invoice_number": invoice_number, "parsed_response": filtered_response}
        try:
            filtered_json_str = json.dumps(filtered_dict, ensure_ascii=False, indent=4)
            with open(processed_file, "w", encoding="utf-8") as f:
                f.write(filtered_json_str)
            
            # Выводим отфильтрованный JSON в терминал
            #print("Отфильтрованный JSON:")
            print(filtered_json_str)
        except Exception as e:
            logging.error(f"Ошибка сохранения отфильтрованного JSON: {e}")
            error_output = {"status": "error", "message": f"Ошибка формирования финального JSON в Python: {e}"}
            print(json.dumps(error_output, ensure_ascii=False, indent=4)) # Отправляем JSON с ошибкой
            return {"status": "error", "message": f"Ошибка сохранения отфильтрованного JSON: {e}"}
        
        return {
            "status": "success",
            "message": f"Ответ сохранен в {output_file}, отфильтрованный ответ сохранен в {processed_file}",
            "response_internal_python_processing": parsed_response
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

def main():
    logging.info("Запуск скрипта etr_inv.py")
    
    if len(sys.argv) != 2:
        error_msg = "Требуется строка из 10 цифр"
        logging.error(f"Неверное количество аргументов: {len(sys.argv)-1}. {error_msg}")
        result = {"status": "error", "message": error_msg}
        print(json.dumps(result))
        return
    
    number_str = sys.argv[1]
    logging.info(f"Получен аргумент: {number_str}")
    
    invoice_number, error = decode_invoice_number(number_str)
    
    if error:
        result = {"status": "error", "message": error}
        logging.error(f"Ошибка в main: {error}")
        print(json.dumps(result))
        return
    
    result = send_soap_request(invoice_number)
    logging.info(f"Результат SOAP-запроса: он есть, не печатаю его сюда")
    # Убираем вывод результата send_soap_request в терминал

if __name__ == '__main__':
    main()