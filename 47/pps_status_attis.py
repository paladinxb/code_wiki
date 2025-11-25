import requests
import os
import xml.etree.ElementTree as ET
import xmltodict
import json
import base64
from os.path import dirname, abspath, join, isfile
import sys

# --- Конфигурация ---
SERVICE_URL = "http://10.248.35.14:8092/AppServer/IEtranSysservice"
LOGIN = "СЕЛИН_СА_АСУ"
PASSWORD = "DvKAttEnt*1374"
TARGET_DIR = "D:/49/pps"
STATE_FILE = join(TARGET_DIR, "last_oper_id_attis.txt")
OUTPUT_PATH = join(TARGET_DIR, "pps_data_attis.json")
# --------------------

def build_soap_request(payload_xml):
    """Строит полное тело SOAP-запроса на основе XML-начинки."""
    return f"""<soapenv:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sys="SysEtranInt">
       <soapenv:Header/>
       <soapenv:Body>
          <sys:GetBlock soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
             <Login xsi:type="xsd:string">{LOGIN}</Login>
             <Password xsi:type="xsd:string">{PASSWORD}</Password>
             <Text xsi:type="xsd:string">{payload_xml}</Text>
          </sys:GetBlock>
       </soapenv:Body>
    </soapenv:Envelope>"""

def parse_cdata_xml_to_dict(response_content):
    """Парсит SOAP-ответ, извлекает XML из CDATA и преобразует в словарь."""
    try:
        namespaces = {'SOAP-ENV': 'http://schemas.xmlsoap.org/soap/envelope/', 'NS1': 'SysEtranInt'}
        root = ET.fromstring(response_content)
        text_element = root.find('.//SOAP-ENV:Body/NS1:GetBlockResponse/Text', namespaces)
        if text_element is not None and text_element.text:
            return xmltodict.parse(text_element.text)
        else:
            # <--- ИЗМЕНЕНИЕ: Все print теперь в stderr
            print("Ошибка: Тег <Text> с данными CDATA не найден в ответе.", file=sys.stderr)
            return None
    except ET.ParseError as e:
        print(f"Ошибка парсинга XML: {e}", file=sys.stderr)
        return None

def get_documents_list(payload):
    """Шаг 1: Получает список документов (статусы), используя переданный payload."""
    soap_request = build_soap_request(payload)
    try:
        response = requests.post(SERVICE_URL, data=soap_request.encode('utf-8'), headers={"Content-Type": "text/xml; charset=utf-8"})
        if response.status_code == 200:
            print("Список статусов успешно получен.", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
            return parse_cdata_xml_to_dict(response.content)
        else:
            print(f"Ошибка запроса списка документов. Статус-код: {response.status_code}\nТекст ответа: {response.text}", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
            return None
    except requests.exceptions.RequestException as e:
        print(f"Произошла ошибка при запросе списка: {e}", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
        return None

def get_document_details(doc_id):
    """Шаг 2: Получает детали конкретного документа по его ID."""
    print(f"Запрашиваем детали для документа с ID: {doc_id}...", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
    payload = f"<getPPS><DocId>{doc_id}</DocId></getPPS>"
    soap_request = build_soap_request(payload)
    try:
        response = requests.post(SERVICE_URL, data=soap_request.encode('utf-8'), headers={"Content-Type": "text/xml; charset=utf-8"})
        if response.status_code == 200:
            print(f"Ответ для документа {doc_id} получен, начинаем разбор.", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
            parsed_cdata = parse_cdata_xml_to_dict(response.content)
            if not parsed_cdata: return None
            try:
                doc_content_base64 = parsed_cdata['getPPSReply']['Request']['Documentdata']['Doccontent']
                if doc_content_base64:
                    print("Тег <Doccontent> найден, декодируем из Base64...", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
                    decoded_xml_bytes = base64.b64decode(doc_content_base64)
                    document_data = xmltodict.parse(decoded_xml_bytes.decode('utf-8'))
                    print(f"Документ {doc_id} успешно раскодирован и разобран.", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
                    return document_data
                else:
                    print(f"Тег <Doccontent> для документа {doc_id} пуст.", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
                    return None
            except KeyError:
                print(f"Ошибка: не удалось найти тег <Doccontent> в ответе для DocId {doc_id}.", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
                print("Структура полученного ответа:", json.dumps(parsed_cdata, indent=2), file=sys.stderr) # <--- ИЗМЕНЕНИЕ
                return None
        else:
            print(f"Ошибка запроса деталей документа {doc_id}. Статус-код: {response.status_code}\nТекст ответа: {response.text}", file=sys.stderr) # <--- ИЗМЕНЕНИЕ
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
        exit(1) # Выходим с кодом ошибки

    last_oper_id = None
    if isfile(STATE_FILE):
        with open(STATE_FILE, 'r') as f:
            last_oper_id = f.read().strip()

    if last_oper_id:
        print(f"Найден сохраненный OperId: {last_oper_id}. Используем его для запроса.", file=sys.stderr) 
        list_payload = f"<PPSStatus><OperId>{last_oper_id}</OperId></PPSStatus>"
    else:
        start_date = "10.09.2025 12:00:00" 
        print(f"Файл с OperId не найден. Выполняем первый запуск с даты: {start_date}", file=sys.stderr) 
        list_payload = f"<PPSStatus><fromDate>{start_date}</fromDate></PPSStatus>"
    
    documents_summary_dict = get_documents_list(list_payload)
    
    all_full_documents = []
    if documents_summary_dict:
        try:
            pps_list = documents_summary_dict['PPSStatusReply'].get('PPS', [])
            if pps_list and not isinstance(pps_list, list):
                pps_list = [pps_list]

            for doc_summary in pps_list:
                doc_id = doc_summary.get('DocId')
                if doc_id:
                    details = get_document_details(doc_id)
                    if details:
                        details['summary'] = doc_summary
                        all_full_documents.append(details)
                print("-" * 30, file=sys.stderr) 
            
            new_oper_id = documents_summary_dict['PPSStatusReply'].get('OperId')
            if new_oper_id:
                with open(STATE_FILE, 'w') as f:
                    f.write(new_oper_id)
                print(f"\nНовый OperId '{new_oper_id}' успешно сохранен в файл: {STATE_FILE}", file=sys.stderr) 
            else:
                print("\nВнимание: в ответе не найден новый OperId. Состояние не обновлено.", file=sys.stderr) 

        except KeyError:
            print("Структура ответа PPSStatusReply не соответствует ожидаемой.", file=sys.stderr) 
    
    # --- Основные изменения здесь ---
    
    # 1. Сохраняем результат в файл, как и раньше
    if all_full_documents:
        with open(OUTPUT_PATH, 'w', encoding='utf-8') as json_file:
            json.dump(all_full_documents, json_file, ensure_ascii=False, indent=4)
        print(f"Работа завершена. {len(all_full_documents)} документ(ов) сохранены в файл: {OUTPUT_PATH}", file=sys.stderr) 
    else:
        print("Работа завершена. Новых документов для обработки не найдено.", file=sys.stderr)

    # 2. Печатаем тот же самый результат в stdout для Node.js
    #    json.dumps преобразует python-объект в строку формата JSON
    print(json.dumps(all_full_documents, ensure_ascii=False, indent=4))