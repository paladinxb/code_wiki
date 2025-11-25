import json
import requests
import os
import logging
import xml.etree.ElementTree as ET
import sys
import io

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

STORAGE_DIR = r"D:\49\invoice_storage"

# Настройка логирования
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    handlers=[
        logging.FileHandler('etr_in_id.log', encoding='utf-8'),
        logging.StreamHandler()
    ]
)
logger = logging.getLogger()

# Конфигурация SOAP-сервиса
SOAP_URL = "http://10.248.35.14:8092/AppServer/IEtranSysservice"
SOAP_HEADERS = {
    "Content-Type": "text/xml; charset=utf-8",
    "SOAPAction": "SysEtranInt#GetBlock"
}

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
                <invoiceID value="{invoice_id}"/>
            </getInvoice>
         ]]></Text>
      </sys:GetBlock>
   </soapenv:Body>
</soapenv:Envelope>"""

def save_data_to_json(data, invoice_id, directory):
    """
    Сохраняет данные в JSON-файл в указанную директорию.
    Имя файла формируется на основе invoice_id.
    """
    try:
        # Создаем директорию, если она не существует.
        # exist_ok=True предотвращает ошибку, если папка уже есть.
        os.makedirs(directory, exist_ok=True)
        
        # Формируем полный путь к файлу
        file_path = os.path.join(directory, f"{invoice_id}.json")
        
        # Записываем данные в файл
        with open(file_path, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=4)
        
        logger.info(f"Результат для накладной {invoice_id} успешно сохранен в {file_path}")
        return True
    except IOError as e:
        logger.error(f"Ошибка при сохранении файла для накладной {invoice_id}: {e}")
        return False
    except Exception as e:
        logger.error(f"Непредвиденная ошибка при сохранении файла для {invoice_id}: {e}")
        return False
    
def extract_data(element):
    """Извлекает данные из XML элемента"""
    result = {}
    if element.attrib:
        result.update(element.attrib)
    if element.text and element.text.strip():
        result['value'] = element.text.strip()
    
    for child in element:
        child_data = extract_data(child)
        if child.tag in result:
            if not isinstance(result[child.tag], list):
                result[child.tag] = [result[child.tag]]
            result[child.tag].append(child_data)
        else:
            result[child.tag] = child_data
    
    return result

def simplify_structure(data):
    """Упрощает структуру данных"""
    if isinstance(data, dict):
        if len(data) == 1 and 'value' in data:
            return data['value']
        return {k: simplify_structure(v) for k, v in data.items()}
    elif isinstance(data, list):
        return [simplify_structure(item) for item in data]
    return data

def parse_soap_response(xml_response):
    """Парсит SOAP ответ и преобразует в словарь"""
    try:
        root = ET.fromstring(xml_response)
        reply_text = root.find('.//{SysEtranInt}GetBlockResponse/Text').text
        reply_root = ET.fromstring(reply_text)
        
        result = {'getInvoiceReply': {}}
        sections = ['invFreight', 'invDistance', 'invCar', 'invDue', 'invSPC', 'invDOC', 'invOtprRoute']
        
        for child in reply_root:
            if child.tag not in sections:
                result['getInvoiceReply'][child.tag] = extract_data(child)
        
        for section in sections:
            elements = reply_root.findall(section)
            if elements:
                result['getInvoiceReply'][section] = [extract_data(el) for el in elements]
        
        return simplify_structure(result)
    except Exception as e:
        logger.error(f"XML parsing error: {str(e)}")
        raise

def process_invoice_request(invoice_id):
    """Обрабатывает запрос по номеру накладной"""
    if not isinstance(invoice_id, str) or not invoice_id.isdigit() or len(invoice_id) != 10:
        error_msg = "Invalid invoice_id format - must be 10 digits"
        logger.error(error_msg)
        return {"status": "error", "message": error_msg}, 400
    
    try:
        logger.info(f"Processing request for invoice_id: {invoice_id}")
        soap_request = SOAP_TEMPLATE.format(invoice_id=invoice_id)
        
        logger.debug(f"Sending SOAP request to {SOAP_URL}")
        response = requests.post(SOAP_URL, data=soap_request, headers=SOAP_HEADERS)
        response.raise_for_status()
        
        parsed_data = parse_soap_response(response.text)
        logger.info("SOAP request processed successfully")

        # Сохраняем результат в файл после успешной обработки
        save_data_to_json(parsed_data, invoice_id, STORAGE_DIR)
        
        return {
            "status": "success",
            "invoice_id": invoice_id,
            "response": parsed_data
        }, 200
        
    except requests.exceptions.RequestException as e:
        logger.error(f"Request failed: {str(e)}")
        return {"status": "error", "message": f"Service request failed: {str(e)}"}, 502
    except Exception as e:
        logger.error(f"Processing error: {str(e)}")
        return {"status": "error", "message": f"Internal processing error: {str(e)}"}, 500

if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1].isdigit() and len(sys.argv[1]) == 10:
        # Работа с аргументом командной строки
        invoice_id = sys.argv[1]
        result, status_code = process_invoice_request(invoice_id)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        sys.exit(0 if status_code == 200 else 1)
    else:
        # Оригинальная обработка через stdin
        try:
            input_data = json.load(sys.stdin)
            invoice_id = input_data.get('invoice_id')
            
            if not invoice_id:
                error_msg = "Missing required field: invoice_id"
                logger.error(error_msg)
                print(json.dumps({"status": "error", "message": error_msg}))
                sys.exit(1)
            
            result, status_code = process_invoice_request(invoice_id)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            sys.exit(0 if status_code == 200 else 1)
            
        except json.JSONDecodeError:
            error_msg = "Invalid input format - expected JSON"
            logger.error(error_msg)
            print(json.dumps({"status": "error", "message": error_msg}))
            sys.exit(1)
        except Exception as e:
            logger.error(f"Unexpected error: {str(e)}")
            print(json.dumps({"status": "error", "message": f"System error: {str(e)}"}))
            sys.exit(1)