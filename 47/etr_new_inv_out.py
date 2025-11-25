import requests
import xml.etree.ElementTree as ET
import json
from datetime import datetime, timedelta
import pytz
import os

# Конфигурация
SOAP_URL = "http://10.248.35.14:8092/AppServer/IEtranSysservice"
TIME_CHECK_FILE = "etr_inv_out_time_check.json"

def load_time_intervals():
    """Загружает сохраненные временные интервалы из файла"""
    if os.path.exists(TIME_CHECK_FILE):
        with open(TIME_CHECK_FILE, 'r', encoding='utf-8') as f:
            return json.load(f)
    return {"last_request_time": None, "processed_intervals": []}

def save_time_intervals(data):
    """Сохраняет временные интервалы в файл"""
    with open(TIME_CHECK_FILE, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

def create_soap_request(from_date, to_date):
    from_str = from_date.strftime('%d.%m.%Y %H:%M')
    to_str = to_date.strftime('%d.%m.%Y %H:%M')
    return f"""<soapenv:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" 
                            xmlns:xsd="http://www.w3.org/2001/XMLSchema" 
                            xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" 
                            xmlns:sys="SysEtranInt">
       <soapenv:Header/>
       <soapenv:Body>
          <sys:GetBlock soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
             <Login xsi:type="xsd:string">СЕЛИН_СА_АСУ</Login>
             <Password xsi:type="xsd:string">DvKAttEnt*1374</Password>
             <Text xsi:type="xsd:string">
              <invoiceStatus version="1.0">
               <fromDate value="{from_str}"/>
               <toDate value="{to_str}"/>
               <useRecip/>
               <useAll/>
               </invoiceStatus>
             </Text>
          </sys:GetBlock>
       </soapenv:Body>
    </soapenv:Envelope>"""

def send_soap_request(soap_request):
    headers = {'Content-Type': 'text/xml; charset=utf-8'}
    try:
        response = requests.post(SOAP_URL, data=soap_request, headers=headers)
        response.raise_for_status()
        return response.text
    except requests.RequestException as e:
        return None

def parse_soap_response(response):
    try:
        root = ET.fromstring(response)
        namespace = {'SOAP-ENV': 'http://schemas.xmlsoap.org/soap/envelope/', 'NS1': 'SysEtranInt'}
        text_element = root.find('.//NS1:GetBlockResponse/Text', namespace)
        if text_element is None:
            return {"error": "Элемент Text не найден в SOAP-ответе"}
        
        inner_xml = text_element.text
        if inner_xml.startswith('<![CDATA['):
            inner_xml = inner_xml[9:-3]
        
        inner_root = ET.fromstring(inner_xml)
        result = {'invoices': []}
        
        for invoice in inner_root.findall('invoice'):
            invoice_data = {
                'invoiceID': invoice.find('invoiceID').get('value'),
                'invNumber': invoice.find('invNumber').get('value'),
                'invoiceStateID': invoice.find('invoiceStateID').get('value'),
                'invoiceState': invoice.find('invoiceState').get('value'),
                'invNeedForECP': invoice.find('invNeedForECP').get('value'),
                'invoiceLastOper': invoice.find('invoiceLastOper').get('value'),
                'docPrice': invoice.find('docPrice').get('value')
            }
            result['invoices'].append(invoice_data)
        
        return result
    except Exception as e:
        return {"error": f"Ошибка разбора SOAP-ответа: {str(e)}"}

def get_hourly_intervals(last_time, current_time):
    """Генерирует часовые интервалы между last_time и current_time"""
    intervals = []
    msc_tz = pytz.timezone('Europe/Moscow')
    
    if last_time is None:
        # Первый запрос - берем предыдущий час
        start_time = current_time.replace(minute=0, second=0, microsecond=0) - timedelta(hours=1)
        intervals.append((start_time, start_time + timedelta(hours=1)))
    else:
        # Создаем интервалы по часу от last_time до current_time
        start_time = last_time.replace(minute=0, second=0, microsecond=0)
        end_time = current_time.replace(minute=0, second=0, microsecond=0)
        
        # Проверяем, что текущий час уже наступил (чтобы не запрашивать будущее)
        if end_time > current_time:
            end_time = current_time.replace(minute=0, second=0, microsecond=0)
        
        while start_time < end_time:
            intervals.append((start_time, start_time + timedelta(hours=1)))
            start_time += timedelta(hours=1)
    
    return intervals

def main():
    try:
        msc_tz = pytz.timezone('Europe/Moscow')
        current_time = datetime.now(msc_tz)
        current_hour = current_time.replace(minute=0, second=0, microsecond=0)
        
        # Загружаем историю запросов
        time_data = load_time_intervals()
        last_request_time = datetime.fromisoformat(time_data["last_request_time"]) if time_data["last_request_time"] else None
        
        # Получаем интервалы для запроса
        intervals = get_hourly_intervals(last_request_time, current_time)
        
        # Проверяем, есть ли новые данные для запроса
        if not intervals:
            print(json.dumps({
                "message": "Нет новых данных для запроса",
                "reason": "Текущий час еще не завершен или все интервалы уже обработаны",
                "current_time": current_time.strftime('%Y-%m-%d %H:%M:%S'),
                "last_processed_interval": time_data["processed_intervals"][-1] if time_data["processed_intervals"] else None
            }, ensure_ascii=False))
            return
        
        # Выполняем запросы для каждого интервала
        results = []
        for from_date, to_date in intervals:
            # Проверяем, не был ли уже обработан этот интервал
            interval_str = {
                "from": from_date.strftime('%Y-%m-%d %H:%M:%S'),
                "to": to_date.strftime('%Y-%m-%d %H:%M:%S')
            }
            
            if interval_str in time_data["processed_intervals"]:
                continue
                
            soap_request = create_soap_request(from_date, to_date)
            response = send_soap_request(soap_request)
            
            if response:
                parsed_data = parse_soap_response(response)
                if "error" not in parsed_data:
                    parsed_data["interval"] = interval_str
                    results.append(parsed_data)
                    time_data["processed_intervals"].append(interval_str)
        
        # Обновляем время последнего запроса
        time_data["last_request_time"] = current_time.isoformat()
        save_time_intervals(time_data)
        
        # Формируем ответ
        if results:
            response_data = {
                "message": "Получены новые данные",
                "results": results,
                "processed_intervals": [interval["interval"] for interval in results]
            }
        else:
            response_data = {
                "message": "Нет новых накладных",
                "reason": "Все интервалы уже были обработаны или данные отсутствуют",
                "last_processed_interval": time_data["processed_intervals"][-1] if time_data["processed_intervals"] else None,
                "current_time": current_time.strftime('%Y-%m-%d %H:%M:%S')
            }
        
        print(json.dumps(response_data, ensure_ascii=False))
        
    except Exception as e:
        print(json.dumps({"error": f"Ошибка в main(): {str(e)}"}))

if __name__ == "__main__":
    main()