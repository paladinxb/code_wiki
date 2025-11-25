import psycopg2
import json
from datetime import datetime, timedelta
import os
import sys

from config_db import DB_CONFIG

REPORT_FILE = "/home/esat/services/output/clean_data.json"
TABLE_NAME = "vector_data.d_data_clean_decoded"
TIMESTAMP_COLUMN = "pps_create"

def get_last_processed_hour():
    """
    Читает последнюю строку файла отчета, парсит её как JSON и возвращает 
    время ОКОНЧАНИЯ последнего обработанного интервала.
    """
    if not os.path.exists(REPORT_FILE):
        return None
    try:
        with open(REPORT_FILE, 'rb') as f:
            try:
                f.seek(-2, os.SEEK_END)
                while f.read(1) != b'\n':
                    f.seek(-2, os.SEEK_CUR)
            except OSError:
                f.seek(0)
            
            last_line = f.readline().decode('utf-8')
            if not last_line.strip():
                return None

            # Парсим строку как JSON-массив
            data_array = json.loads(last_line)
            
            # Проверяем структуру
            if (isinstance(data_array, list) and len(data_array) > 0 and
                    isinstance(data_array[0], dict) and "time_range" in data_array[0]):
                
                time_range_str = data_array[0]["time_range"]
                # Извлекаем время окончания из строки "start_time - end_time"
                end_time_str = time_range_str.split(' - ')[1]
                return datetime.fromisoformat(end_time_str)

    except (json.JSONDecodeError, IndexError, KeyError) as e:
        print(f"Ошибка при парсинге последней строки в файле '{REPORT_FILE}': {e}. Возможно, файл поврежден или имеет старый формат.")
        return None
    except Exception as e:
        print(f"Непредвиденная ошибка при чтении файла отчета '{REPORT_FILE}': {e}")
        return None

def fetch_data(start_time, end_time):
    """
    Выполняет запрос к базе данных за указанный интервал [start_time, end_time).
    """
    conn = None
    records = []
    try:
        conn = psycopg2.connect(**DB_CONFIG)
        cur = conn.cursor()
        
        query = f"""
            SELECT * FROM {TABLE_NAME}
            WHERE {TIMESTAMP_COLUMN} >= %s
            AND {TIMESTAMP_COLUMN} < %s;
        """
        
        cur.execute(query, (start_time, end_time))
        
        colnames = [desc[0] for desc in cur.description]
        
        for row in cur.fetchall():
            # Преобразуем значения datetime в строки, если они есть
            row_dict = {}
            for i, col in enumerate(colnames):
                if isinstance(row[i], datetime):
                    row_dict[col] = row[i].isoformat()
                else:
                    row_dict[col] = row[i]
            records.append(row_dict)
            
        return records
        
    except psycopg2.Error as e:
        print(f"Ошибка при работе с базой данных: {e}")
        return None
    finally:
        if conn:
            conn.close()

def main():
    """Основная функция скрипта."""
    new_data_for_response = []

    last_timestamp = get_last_processed_hour()
    
    if last_timestamp is None:
        start_time = datetime.now() - timedelta(hours=1)
        start_time = start_time.replace(minute=0, second=0, microsecond=0)
    else:
        start_time = last_timestamp

    end_time_limit = datetime.now().replace(minute=0, second=0, microsecond=0)

    # Выводим логи в stderr, чтобы не засорять stdout
    print(f"Начало обработки: {start_time}, Конец обработки: {end_time_limit}", file=sys.stderr)

    current_time = start_time
    while current_time < end_time_limit:
        next_hour = current_time + timedelta(hours=1)
        
        print(f"Запрашиваю данные за интервал: {current_time} - {next_hour}", file=sys.stderr)
        
        db_data = fetch_data(current_time, next_hour)

        if db_data is not None:
            time_range_obj = {
                "time_range": f"{current_time.isoformat(timespec='seconds')} - {next_hour.isoformat(timespec='seconds')}"
            }
            output_data = [time_range_obj] + db_data
            
            new_data_for_response.append(output_data)

            json_output = json.dumps(output_data, ensure_ascii=False, separators=(',', ':'))
            output_line = f"{json_output}\n"  # формат ndjson, чтобы читалась только последняя строка, а не каждый раз весь документ

            try:
                with open(REPORT_FILE, 'a', encoding='utf-8') as f:
                    f.write(output_line)
                print(f"Данные за {time_range_obj['time_range']} успешно записаны в файл.", file=sys.stderr)
            except IOError as e:
                print(f"Ошибка при записи в файл '{REPORT_FILE}': {e}", file=sys.stderr)
        
        current_time = next_hour

    print(json.dumps(new_data_for_response, ensure_ascii=False, separators=(',', ':')))
    
    print("Обработка завершена.", file=sys.stderr)

if __name__ == "__main__":
    main()