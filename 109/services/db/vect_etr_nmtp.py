import os
import json
import time
import re
import sys
from zoneinfo import ZoneInfo
from datetime import datetime
from contextlib import contextmanager
import ijson
import psycopg2
from psycopg2 import sql, pool
from psycopg2.extras import execute_values

from config_t import CONFIG
from logger import setup_logger

# Настройка логирования
logger = setup_logger('vect_etr_nmtp')

# Создание пула соединений
try:
    pool_config = {**CONFIG["db_params"], **CONFIG["pool_params"]}
    db_pool = pool.SimpleConnectionPool(**pool_config)
    logger.info(f"Пул соединений с БД успешно создан (min: {CONFIG['pool_params']['minconn']}, max: {CONFIG['pool_params']['maxconn']}).")
except Exception as e:
    logger.critical(f"Критическая ошибка: не удалось создать пул соединений с БД: {e}")
    logger.info(json.dumps({"status": "error", "message": f"Database connection pool failed: {e}"}), file=sys.stdout)
    sys.exit(1)

@contextmanager
def db_connection():
    conn = None
    try:
        conn = db_pool.getconn()
        yield conn
    except psycopg2.InterfaceError as e:
        logger.error(f"Ошибка интерфейса psycopg2 (соединение, вероятно, уже закрыто): {e}", exc_info=True)
        conn = None
        raise
    except Exception as e:
        logger.error(f"Произошла ошибка при работе с соединением из пула: {e}", exc_info=True)
        if conn:
            db_pool.putconn(conn, close=True)
            conn = None
        raise
    finally:
        if conn:
            db_pool.putconn(conn)

def get_latest_json_file():
    try:
        files = [f for f in os.listdir(CONFIG["json_folder"]) 
                if f.startswith('nmtp_dis_') and f.endswith('.json')]
        if not files:
            logger.error("В директории не найдены JSON-файлы, начинающиеся с 'nmtp_dis'")
            return None
        # ПРАВИЛЬНО: используется lambda-функция для передачи полного пути
        latest_file = max(files, key=lambda x: os.path.getmtime(os.path.join(CONFIG["json_folder"], x)))
        return os.path.join(CONFIG["json_folder"], latest_file)
    except Exception as e:
        logger.error(f"Ошибка при поиске последнего JSON-файла: {e}")
        return None

def load_all_dictionaries(conn):
    encryption_dicts = {}
    logger.info("Начало загрузки справочников...")
    for config in CONFIG["table_mapping"].values():
        if config.get("encrypt"):
            dict_table = config["dict_table"]
            if dict_table not in encryption_dicts:
                try:
                    with conn.cursor() as cursor:
                        query = sql.SQL("SELECT {}::text, {} FROM {}").format(
                            sql.Identifier(config["src_column"]),
                            sql.Identifier(config["dst_column"]),
                            sql.Identifier(*dict_table.split('.')))
                        cursor.execute(query)
                        encryption_dicts[dict_table] = {str(row[0]): row[1] for row in cursor.fetchall()}
                except Exception as e:
                    logger.error(f"Ошибка при загрузке справочника '{dict_table}': {e}")
                    encryption_dicts[dict_table] = {}
    logger.info("Все справочники загружены.")
    return encryption_dicts

def convert_date(date_str):
    """
    Конвертирует дату в стабильный 4-значный код: [последняя цифра года][стабильный день года].
    29 февраля СЧИТАЕТСЯ СУЩЕСТВУЮЩИМ ВСЕГДА для стабильности нумерации.
    """
    if not date_str or not isinstance(date_str, str):
        return 0

    try:
        if 'T' in date_str: date_str = date_str.split('T')[0]
        elif ' ' in date_str: date_str = date_str.split(' ')[0]
        
        if '.' in date_str:
            day, month, year = date_str.split('.')
            iso_date_str = f"{year}-{month}-{day}"
        else:
            iso_date_str = date_str
        
        dt = datetime.fromisoformat(iso_date_str)
        year_digit = int(str(dt.year)[-1])

        days_in_months = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335]
        stable_day_of_year = days_in_months[dt.month - 1] + dt.day
        
        # Формируем итоговый код
        return int(f"{year_digit}{stable_day_of_year:03d}")

    except (ValueError, TypeError, IndexError) as e:
        # Добавляем логгирование для отладки, если дата пришла в неверном формате
        logger.warning(f"Не удалось сконвертировать дату '{date_str}': {e}")
        return 0

def convert_time(date_str):
    """
    Конвертирует строку с датой и временем (в московском времени)
    в количество секунд от НАЧАЛА МОСКОВСКОГО ДНЯ.
    Конвертация в UTC убрана.
    """
    if not date_str or not isinstance(date_str, str):
        return 0
    try:
        # Парсим строку в "наивный" datetime, без информации о часовом поясе
        if re.match(r'^\d{2}:\d{2}:\d{2}$', date_str):
            # Если это просто время
            dt_naive = datetime.strptime(date_str, '%H:%M:%S')
        else:
            # Если это полная дата-время
            dt_naive = datetime.fromisoformat(date_str.replace('Z', ''))

        # Считаем секунды от начала дня напрямую из полученных данных (без преобразований в UTC)
        seconds = dt_naive.hour * 3600 + dt_naive.minute * 60 + dt_naive.second
        
        return int(f"{seconds:05d}")

    except (ValueError, TypeError) as e:
        logger.warning(f"Не удалось сконвертировать время '{date_str}': {e}")
        return 0

def process_record(record, encryption_dicts):
    row = {}
    for field, config in CONFIG["table_mapping"].items():
        if field not in record: continue
        value = record[field]
        convert_type = config.get("convert")
        try:
            if convert_type == "date_time":
                date_part = convert_date(value)
                time_part = convert_time(value)
                row[config["column"]] = int(f"{date_part:04d}{time_part:05d}") if date_part and time_part else 0
            elif convert_type == "date": row[config["column"]] = convert_date(value)
            elif convert_type == "time": row[config["column"]] = convert_time(value)
            elif config.get("encrypt"):
                dict_table = config["dict_table"]
                

                lookup_value = str(value)
                
                if config.get("strip_leading_zeros"):
                    lookup_value = lookup_value.lstrip('0')
                
                encrypted_value = encryption_dicts.get(dict_table, {}).get(lookup_value)

                if encrypted_value is not None:
                    row[config["column"]] = encrypted_value
                else:
                    # Логируем, если значение не найдено, показывая и исходное, и поисковое значение
                    logger.warning(f"Значение '{value}' (поиск по ключу '{lookup_value}') для поля '{field}' не найдено в справочнике '{dict_table}'. Запись будет пропущена для этого столбца.")
            else:
                row[config["column"]] = value
        except Exception as e:
            logger.warning(f"Ошибка обработки поля {field} со значением {value}: {e}")
    return row

def stream_process_json(file_path, encryption_dicts):
    try:
        with open(file_path, 'rb') as f:
            vagons = ijson.items(f, 'data.getReferenceSPV4664Response.vagons.item')
            for record in vagons:
                if isinstance(record, dict):
                    yield process_record(record, encryption_dicts)
    except Exception as e:
        logger.error(f"Критическая ошибка при потоковой обработке JSON: {e}", exc_info=True)

def insert_data_to_db(conn, data_generator):
    staging_table = sql.Identifier("t_data_nmtp_staging")
    target_table = sql.SQL(".").join(map(sql.Identifier, "vector_data.t_data_nmtp".split('.')))
    columns = [config["column"] for config in CONFIG["table_mapping"].values()]
    
    with conn.cursor() as cursor:
        try:
            logger.info("Создание временной staging-таблицы...")
            cursor.execute(sql.SQL("CREATE TEMP TABLE {} (LIKE {})").format(staging_table, target_table))

            logger.info("Начало загрузки данных в staging-таблицу...")
            # Запрос для execute_values должен содержать ОДИН %s для данных
            insert_query = sql.SQL("INSERT INTO {} ({}) VALUES %s").format(
                staging_table, sql.SQL(',').join(map(sql.Identifier, columns)))
            
            values_generator = ([row.get(col) for col in columns] for row in data_generator)
            
            # ИЗМЕНЕНИЕ: Используем execute_values
            execute_values(cursor, insert_query, values_generator, page_size=CONFIG["batch_size"])
            
            # В psycopg2 rowcount после execute_values может не вернуть точное число.
            # Для надежности можно сделать SELECT COUNT(*), но для лога это не критично.
            logger.info("Вставка данных в staging-таблицу завершена.")
            
            logger.info("Атомарная замена данных в основной таблице...")
            cursor.execute(sql.SQL("TRUNCATE TABLE {}").format(target_table))
            cursor.execute(sql.SQL("INSERT INTO {} SELECT * FROM {}").format(target_table, staging_table))
            inserted_count = cursor.rowcount # Получаем количество перенесенных строк
            logger.info(f"Данные в основной таблице успешно заменены. Перенесено {inserted_count} записей.")

            conn.commit()
            logger.info("Транзакция успешно зафиксирована.")
            return inserted_count
            
        except Exception as e:
            logger.error(f"Ошибка при вставке данных: {e}", exc_info=True)
            conn.rollback()
            raise

def main():
    logger.info("Начало загрузки данных в вектор из ASU")
    try:
        json_file = get_latest_json_file()
        if not json_file:
            return {"status": "error", "message": "No suitable JSON file found"}
            
        logger.info(f"Обработка файла: {json_file}")
        
        with db_connection() as conn:
            encryption_dicts = load_all_dictionaries(conn)
            data_generator = stream_process_json(json_file, encryption_dicts)
            inserted_count = insert_data_to_db(conn, data_generator)

            return {
                "status": "success",
                "message": f"Data loaded successfully ({inserted_count} records)"
            }
            
    except Exception as e:
        logger.error(f"Критическая ошибка в main: {e}", exc_info=True)
        return {"status": "error", "message": str(e)}

if __name__ == "__main__":
    result = main()
    logger.info(f"Результат выполнения: {result}")
    
    if 'db_pool' in globals():
        db_pool.closeall()
        logger.info("Все соединения с базой данных в пуле закрыты.")