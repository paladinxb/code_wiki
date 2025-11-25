import requests
import os
import xml.etree.ElementTree as ET
import xmltodict
import json
from os.path import dirname, abspath, join, isfile
import sys
from dotenv import load_dotenv
#from logger import get_logger 

#log = get_logger()
load_dotenv('emdpp_config.env')
soap_url = os.getenv('URL_ETRAN')

# --- Конфигурация ---
TARGET_DIR = "D:/49/gu2"
STATE_FILE = join(TARGET_DIR, "last_oper_id_attis.txt")
OUTPUT_PATH = join(TARGET_DIR, "gu2_data_attis.json")
# --------------------

def build_soap_request(payload_xml):
    """Строит полное тело SOAP-запроса на основе XML-начинки."""
    login = os.getenv('ETRAN_ATTIS_LOGIN')
    password = os.getenv('ETRAN_ATTIS_PASSWORD')

    if not login or not password:
        raise ValueError("Ключи 'ETRAN_ATTIS_LOGIN' и/или 'ETRAN_ATTIS_PASSWORD' не найдены в emdpp_config.env файле.")
    
    return f"""<soapenv:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sys="SysEtranInt">
       <soapenv:Header/>
       <soapenv:Body>
          <sys:GetBlock soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
             <Login xsi:type="xsd:string">{login}</Login>
             <Password xsi:type="xsd:string">{password}</Password>
             <Text xsi:type="xsd:string"><![CDATA[{payload_xml}]]></Text>
          </sys:GetBlock>
       </soapenv:Body>
    </soapenv:Envelope>"""

def simplify_response_dict(data):
    """
    Рекурсивно обходит словарь или список, преобразуя словари 
    вида {'@value': 'some_value'} в просто 'some_value'.
    """
    if isinstance(data, dict):
        # Если в словаре только один ключ '@value', возвращаем его значение
        if list(data.keys()) == ['@value']:
            return data['@value']
        
        # Иначе, рекурсивно обрабатываем каждый элемент словаря
        new_dict = {}
        for key, value in data.items():
            new_dict[key] = simplify_response_dict(value)
        return new_dict
    elif isinstance(data, list):
        # Если это список, рекурсивно обрабатываем каждый его элемент
        return [simplify_response_dict(item) for item in data]
    else:
        # Если это не словарь и не список, возвращаем значение как есть
        return data

def parse_cdata_xml_to_dict(response_content):
    """Парсит SOAP-ответ, извлекает XML из CDATA, преобразует в словарь и упрощает его."""
    try:
        namespaces = {'SOAP-ENV': 'http://schemas.xmlsoap.org/soap/envelope/', 'NS1': 'SysEtranInt'}
        root = ET.fromstring(response_content)
        text_element = root.find('.//SOAP-ENV:Body/NS1:GetBlockResponse/Text', namespaces)
        if text_element is not None and text_element.text:
            parsed_dict = xmltodict.parse(text_element.text)
            # ИЗМЕНЕНО: Добавляем вызов новой функции для упрощения структуры
            return simplify_response_dict(parsed_dict)
        else:
            print("Ошибка: Тег <Text> с данными CDATA не найден в ответе.", file=sys.stderr)
            return None
    except ET.ParseError as e:
        print(f"Ошибка парсинга XML: {e}", file=sys.stderr)
        return None

def get_documents_list(payload):
    """Шаг 1: Получает список документов (статусы), используя переданный payload."""
    soap_request = build_soap_request(payload)
    try:
        response = requests.post(soap_url, data=soap_request.encode('utf-8'), headers={"Content-Type": "text/xml; charset=utf-8"})
        if response.status_code == 200:
            print("Список статусов успешно получен.", file=sys.stderr) 
            return parse_cdata_xml_to_dict(response.content)
        else:
            print(f"Ошибка запроса списка документов. Статус-код: {response.status_code}\nТекст ответа: {response.text}", file=sys.stderr) 
            return None
    except requests.exceptions.RequestException as e:
        print(f"Произошла ошибка при запросе списка: {e}", file=sys.stderr) 
        return None

def get_document_details(doc_id):
    """Шаг 2: Получает детали конкретного документа по его ID."""
    print(f"Запрашиваем детали для документа с ID: {doc_id}...", file=sys.stderr) 
    payload = f"<getCargoEndNtf><cargoEndNotificationID value=\"{doc_id}\"/></getCargoEndNtf>"
    soap_request = build_soap_request(payload)
    try:
        response = requests.post(soap_url, data=soap_request.encode('utf-8'), headers={"Content-Type": "text/xml; charset=utf-8"})
        if response.status_code == 200:
            print(f"Ответ для документа {doc_id} получен, начинаем разбор.", file=sys.stderr) 
            parsed_data = parse_cdata_xml_to_dict(response.content)
            if parsed_data:
                 print(f"Документ {doc_id} успешно разобран.", file=sys.stderr)
            return parsed_data
        else:
            print(f"Ошибка запроса деталей документа {doc_id}. Статус-код: {response.status_code}\nТекст ответа: {response.text}", file=sys.stderr)
            return None
    except requests.exceptions.RequestException as e:
        print(f"Произошла ошибка при запросе деталей документа {doc_id}: {e}", file=sys.stderr) 
        return None

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    try:
        os.makedirs(TARGET_DIR, exist_ok=True)
    except OSError as e:
        print(f"Критическая ошибка: не удалось создать директорию '{TARGET_DIR}': {e}", file=sys.stderr)
        exit(1)

    last_oper_id = None
    if isfile(STATE_FILE):
        with open(STATE_FILE, 'r') as f:
            last_oper_id = f.read().strip()

    if last_oper_id:
        print(f"Найден сохраненный OperId: {last_oper_id}. Используем его для запроса.", file=sys.stderr) 
        list_payload = f"<CargoEndNTFStatus><OperId value=\"{last_oper_id}\"/></CargoEndNTFStatus>"
    else:
        start_date = "01.10.2025 12:00:00" # Укажите нужную дату первого запуска
        print(f"Файл с OperId не найден. Выполняем первый запуск с даты: {start_date}", file=sys.stderr) 
        list_payload = f"<CargoEndNTFStatus><fromDate value=\"{start_date}\"/></CargoEndNTFStatus>"
    
    documents_summary_dict = get_documents_list(list_payload)
    
    all_full_documents = []
    if documents_summary_dict:
        try:
            reply_root = documents_summary_dict.get('CargoEndNTFStatusReply', {})
            doc_list = reply_root.get('CEN', [])
            
            if doc_list and not isinstance(doc_list, list):
                doc_list = [doc_list] 

            for doc_summary in doc_list:
                doc_id = doc_summary.get('DocId') # Теперь получаем значение напрямую
                if doc_id:
                    details = get_document_details(doc_id)
                    if details:
                        details['summary'] = doc_summary
                        all_full_documents.append(details)
                print("-" * 30, file=sys.stderr) 

            new_oper_id = reply_root.get('OperId') # Получаем значение напрямую
            if new_oper_id:
                with open(STATE_FILE, 'w') as f:
                    f.write(new_oper_id)
                print(f"\nНовый OperId '{new_oper_id}' успешно сохранен в файл: {STATE_FILE}", file=sys.stderr) 
            elif not doc_list:
                print("\nНовых документов не найдено. OperId не обновлялся.", file=sys.stderr)
            else:
                print("\nВнимание: в ответе не найден новый OperId. Состояние не обновлено.", file=sys.stderr) 

        except (KeyError, AttributeError) as e:
            print(f"Структура ответа со списком документов не соответствует ожидаемой. Ошибка: {e}", file=sys.stderr)
            print("Полученная структура:", json.dumps(documents_summary_dict, indent=2), file=sys.stderr)
    
    if all_full_documents:
        with open(OUTPUT_PATH, 'w', encoding='utf-8') as json_file:
            json.dump(all_full_documents, json_file, ensure_ascii=False, indent=4)
        print(f"Работа завершена. {len(all_full_documents)} документ(ов) сохранены в файл: {OUTPUT_PATH}", file=sys.stderr) 
    else:
        print("Работа завершена. Новых документов для обработки не найдено.", file=sys.stderr)

    print(json.dumps(all_full_documents, ensure_ascii=False, indent=4))