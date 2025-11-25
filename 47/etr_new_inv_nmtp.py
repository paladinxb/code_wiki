import requests
import xml.etree.ElementTree as ET
import json
import logging
import os
# ИЗМЕНЕНИЕ 1: Импортируем только базовые объекты для работы со временем
from datetime import datetime, timedelta, timezone 

# --- Конфигурация ---
SOAP_URL = "http://10.248.35.14:8092/AppServer/IEtranSysservice"
CLOUD_SERVER_URL = "http://109.71.242.169:50060" 
GET_LAST_INTERVAL_ENDPOINT = "/soap/invoice/last-interval-nmtp"
POST_RESULTS_ENDPOINT = "/soap/invoice/process-invoices-nmtp"

# Настройка логирования
log_folder = os.path.join(os.path.dirname(__file__), 'logs')
os.makedirs(log_folder, exist_ok=True)
logging.basicConfig(
    filename=os.path.join(log_folder, 'etr_new_inv_nmtp.log'),
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    encoding='utf-8'
)
logger = logging.getLogger(__name__)

# --- Функции для работы с облачным API (без изменений) ---

def get_last_processed_interval_from_cloud():
    try:
        url = f"{CLOUD_SERVER_URL}{GET_LAST_INTERVAL_ENDPOINT}"
        logger.info(f"Запрос последнего интервала с облака: {url}")
        print(f"INFO - Запрос последнего интервала с облака: {url}")
        response = requests.get(url, timeout=10)
        response.raise_for_status()
        data = response.json()
        
        last_interval_str = data.get('lastInterval')
        if not last_interval_str:
            logger.info("Облако не вернуло последний интервал.")
            print("INFO - Облако не вернуло последний интервал.")
            return None
            
        last_interval_dt = datetime.fromisoformat(last_interval_str.replace('Z', '+00:00'))
        logger.info(f"С облака получен последний интервал: {last_interval_dt}")
        print(f"INFO - С облака получен последний интервал: {last_interval_dt}")
        return last_interval_dt

    except requests.RequestException as e:
        logger.error(f"Ошибка при запросе последнего интервала с облака: {e}")
        print(f"ERROR - Ошибка при запросе последнего интервала с облака: {e}")
        return None
    except (ValueError, json.JSONDecodeError) as e:
        logger.error(f"Ошибка парсинга ответа от облака: {e}")
        print(f"ERROR - Ошибка парсинга ответа от облака: {e}")
        return None

def send_results_to_cloud(payload):
    try:
        url = f"{CLOUD_SERVER_URL}{POST_RESULTS_ENDPOINT}"
        logger.info(f"Отправка {len(payload['data']['results'])} результатов на облако: {url}")
        print(f"INFO - Отправка {len(payload['data']['results'])} результатов на облако: {url}")
        
        response = requests.post(url, json=payload, timeout=30)
        response.raise_for_status()
        
        logger.info(f"Данные успешно отправлены на облако. Статус: {response.status_code}")
        print(f"INFO - Данные успешно отправлены на облако. Статус: {response.status_code}")
        return True
    except requests.RequestException as e:
        logger.error(f"Ошибка при отправке результатов на облако: {e}")
        print(f"ERROR - Ошибка при отправке результатов на облако: {e}")
        return False

# --- Вспомогательные функции (с изменениями) ---

def get_time_intervals(last_processed_time, current_time_vl):
    # ИЗМЕНЕНИЕ 2: Жестко задаем смещение для Москвы (UTC+3)
    msc_tz = timezone(timedelta(hours=3))
    intervals = []
    
    current_msc_hour = current_time_vl.astimezone(msc_tz).replace(minute=0, second=0, microsecond=0)
    end_of_period = current_msc_hour
    
    if last_processed_time is None:
        start_time = end_of_period - timedelta(hours=1)
        logger.info("Нет предыдущих интервалов, запрос за предыдущий час.")
        print("INFO - Нет предыдущих интервалов, запрос за предыдущий час.")
    else:
        start_time = last_processed_time.astimezone(msc_tz)
    
    logger.info(f"Формирование интервалов с {start_time} до {end_of_period}")
    print(f"INFO - Формирование интервалов с {start_time} до {end_of_period}")

    while start_time < end_of_period:
        interval_end = start_time + timedelta(hours=1)
        intervals.append((start_time, interval_end))
        start_time = interval_end
        
    logger.info(f"Сформировано интервалов для запроса: {len(intervals)}")
    print(f"INFO - Сформировано интервалов для запроса: {len(intervals)}")
    return intervals

# ... функции create_soap_request, send_soap_request, parse_soap_response остаются без изменений ...
def create_soap_request(from_date, to_date):
    from_str = from_date.strftime('%d.%m.%Y %H:%M')
    to_str = (to_date - timedelta(minutes=1)).strftime('%d.%m.%Y %H:%M')
    return f"""<soapenv:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" 
                            xmlns:xsd="http://www.w3.org/2001/XMLSchema" 
                            xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" 
                            xmlns:sys="SysEtranInt">
       <soapenv:Header/>
       <soapenv:Body>
          <sys:GetBlock soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
             <Login xsi:type="xsd:string">ЯКОВЛЕВА_АИ_АСУ</Login>
             <Password xsi:type="xsd:string">etran</Password>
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
        response = requests.post(SOAP_URL, data=soap_request, headers=headers, timeout=20)
        response.raise_for_status()
        return response.text
    except requests.RequestException:
        return ""

def parse_soap_response(response):
    try:
        root = ET.fromstring(response)
        namespace = {'SOAP-ENV': 'http://schemas.xmlsoap.org/soap/envelope/', 'NS1': 'SysEtranInt'}
        text_element = root.find('.//NS1:GetBlockResponse/Text', namespace)
        if text_element is None: return []
        inner_xml = text_element.text
        if inner_xml.startswith('<![CDATA['): inner_xml = inner_xml[9:-3]
        inner_root = ET.fromstring(inner_xml)
        invoices_list = []
        for invoice in inner_root.findall('invoice'):
            invoices_list.append({k.tag: v.get('value') for k, v in zip(invoice, invoice.findall('*'))})
        return invoices_list
    except Exception:
        return []

# --- Основная функция ---

def main():
    try:
        # ИЗМЕНЕНИЕ 3: Жестко задаем смещение для Владивостока (UTC+10)
        vl_tz = timezone(timedelta(hours=10))
        current_time_vl = datetime.now(vl_tz)
        logger.info(f"Старт скрипта, время в Хабаровске/Владивостоке: {current_time_vl}")
        print(f"INFO - Старт скрипта, время в Хабаровске/Владивостоке: {current_time_vl}")
        
        last_processed_time = get_last_processed_interval_from_cloud()
        intervals_to_process = get_time_intervals(last_processed_time, current_time_vl)
        
        if not intervals_to_process:
            logger.warning("Нет новых интервалов для обработки.")
            print("WARNING - Нет новых интервалов для обработки.")
            return

        all_results = []
        processed_intervals_for_api = []
        
        for from_date, to_date in intervals_to_process:
            soap_request = create_soap_request(from_date, to_date)
            response_xml = send_soap_request(soap_request)
            
            if response_xml:
                invoices = parse_soap_response(response_xml)
                all_results.append({
                    "invoices": invoices,
                    "soap_interval": {"from": from_date.strftime('%Y-%m-%d %H:%M:%S'), "to": to_date.strftime('%Y-%m-%d %H:%M:%S')}
                })
                processed_intervals_for_api.append({"from": from_date.strftime('%Y-%m-%d %H:%M:%S'), "to": to_date.strftime('%Y-%m-%d %H:%M:%S')})

        if not all_results:
            logger.warning("После обработки не осталось данных для отправки на облако.")
            print("WARNING - После обработки не осталось данных для отправки на облако.")
            return

        final_payload = {
            "status": "success",
            "data": {
                "message": f"Получены новые данные за {len(all_results)} интервалов",
                "results": all_results,
                "api_processed_intervals": processed_intervals_for_api
            },
            # ИЗМЕНЕНИЕ 4: Используем стандартный timezone.utc
            "api_timestamp": datetime.now(timezone.utc).isoformat()
        }

        send_results_to_cloud(final_payload)

    except Exception as e:
        # Добавил вывод полного traceback в лог для лучшей диагностики, если что-то еще пойдет не так
        logger.exception(f"Критическая ошибка в main: {str(e)}")
        print(f"ERROR - Критическая ошибка в main: {str(e)}")

if __name__ == "__main__":
    main()