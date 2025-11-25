# update_sp.py (Обновленная версия)

import os
import json
import time
import psycopg2
import psycopg2.pool
from psycopg2 import sql
from psycopg2.extras import RealDictCursor
import fnmatch
from datetime import datetime
from logger import setup_logger
from config_update import CONFIG
from config_db import DB_CONFIG

# КОНСТАНТЫ
STATE_FILE = '/home/esat/services/db/update_sp_last_processed_files.json'
logger = setup_logger('update_sp')

# ФУНКЦИИ ДЛЯ РАБОТЫ С БД 
def connect_db():
    try:
        conn = psycopg2.connect(**DB_CONFIG, cursor_factory=RealDictCursor)
        logger.info("Успешное подключение к БД.")
        return conn
    except Exception as e:
        logger.error(f"Ошибка подключения к БД: {e}")
        raise

def check_value_exists(cur, table, column, value):
    query = sql.SQL("SELECT EXISTS (SELECT 1 FROM {table} WHERE {column} = %s)").format(
        table=sql.Identifier(*table.split('.')), column=sql.Identifier(column))
    cur.execute(query, (value,))
    return cur.fetchone()['exists']

def insert_value(cur, table, columns, values):
    placeholders = sql.SQL(', ').join(sql.Placeholder() * len(values))
    query = sql.SQL("INSERT INTO {table} ({columns}) VALUES ({placeholders})").format(
        table=sql.Identifier(*table.split('.')),
        columns=sql.SQL(', ').join(map(sql.Identifier, columns)),
        placeholders=placeholders)
    cur.execute(query, values)
    logger.info(f"Подготовлена вставка в {table}: {dict(zip(columns, values))}")

# Вспомогательные функции
def format_pps_timestamp(date_str, time_str):
    """
    Форматирует дату и время из ППС в строку timestamptz для БД.
    Пример: '05.10', '14:38' -> '2025-10-05 14:38:00+03:00'
    """
    if not date_str or not time_str:
        return None
    try:
        # Добавляем текущий год, т.к. в файле его нет
        current_year = datetime.now().year
        # Собираем полную строку даты и времени
        full_datetime_str = f"{current_year}-{date_str.replace('.', '-')} {time_str}:00"
        # Преобразуем в объект datetime
        dt_obj = datetime.strptime(full_datetime_str, '%Y-%d-%m %H:%M:%S')
        # Форматируем в нужный формат с таймзоной +03
        return dt_obj.strftime('%Y-%m-%d %H:%M:%S+03:00')
    except (ValueError, TypeError) as e:
        logger.warning(f"Не удалось отформатировать дату и время: {date_str} {time_str}. Ошибка: {e}")
        return None

def process_file(file_path, conn, mappings, file_type, checked_cache):
    """
    Обрабатывает один JSON-файл, поддерживая разные структуры данных.
    """
    added_records = 0
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            data = json.load(f)
    except (json.JSONDecodeError, FileNotFoundError) as e:
        logger.error(f"Не удалось прочитать или декодировать JSON файл {file_path}: {e}")
        return 0

    items_to_process = []
    # --- ОПРЕДЕЛЕНИЕ ОБЪЕКТОВ ДЛЯ ОБРАБОТКИ В ЗАВИСИМОСТИ ОТ ТИПА ФАЙЛА ---
    if file_type in ['at_pps', 'nmtp_pps']:
        if isinstance(data, list):
            items_to_process = data
        else:
            logger.warning(f"Ожидался список в корне PPS файла {file_path}, но получен другой тип.")
    elif file_type == 'invoice_files':
        try:
            items_to_process = data['response']['getInvoiceReply']['invCar']
        except KeyError:
            logger.warning(f"В файле (invoice_files) {file_path} не найдена структура 'response.getInvoiceReply.invCar'")
    else: # Для файлов дислокации
        try:
            items_to_process = data['data']['getReferenceSPV4664Response']['vagons']
        except KeyError:
            logger.warning(f"В файле (дислокация) {file_path} не найдена структура 'data.getReferenceSPV4664Response.vagons'")

    if not items_to_process:
        return 0

    try:
        with conn.cursor() as cur:
            for item in items_to_process:
                for mapping in mappings:
                    
                    if mapping.get('type') == 'pps_mapping':
                        
                        fields_map = {
                            'number_attr': 'number_column',
                            'type_attr': 'type_column',
                            'path_owner_attr': 'path_owner_column',
                            'station_attr': 'station_column'
                        }

                        columns_to_insert = []
                        values_to_insert = []
                        
                        pps_number = None
                        table = mapping['table']
                        column_to_check = mapping['number_column']

                        item_data = item.get('data', {})

                        for attr_key, col_key in fields_map.items():
                            if attr_key in mapping and col_key in mapping:
                                json_attr = mapping[attr_key]
                                db_column = mapping[col_key]
                                
                                value = item_data.get(json_attr)
                                
                                if value is not None:
                                    columns_to_insert.append(db_column)
                                    values_to_insert.append(value)
                                    
                                    if attr_key == 'number_attr':
                                        pps_number = value

                        if pps_number is None:
                            logger.warning(f"В документе файла {file_path} отсутствует обязательный номер ППС. Пропуск.")
                            continue

                        oper_type = item_data.get(mapping.get('type_attr'))
                        wagons = item_data.get('wagons', {}).get('wagon', [])

                        if wagons:
                            # Берем данные из первого вагона, т.к. они обычно идентичны для всей памятки
                            first_wagon = wagons[0]
                            
                            if oper_type == 'уборку':
                                date_col = mapping.get('get_out_date_column')
                                date_val = first_wagon.get('get_out_date')
                                time_val = first_wagon.get('get_out_time')
                                
                                if date_col and date_val and time_val:
                                    timestamp_tz = format_pps_timestamp(date_val, time_val)
                                    if timestamp_tz:
                                        columns_to_insert.append(date_col)
                                        values_to_insert.append(timestamp_tz)
                                        
                            else: # Считаем, что все остальное - "подача"
                                date_col = mapping.get('get_in_date_column')
                                date_val = first_wagon.get('get_in_date')
                                time_val = first_wagon.get('get_in_time')

                                if date_col and date_val and time_val:
                                    timestamp_tz = format_pps_timestamp(date_val, time_val)
                                    if timestamp_tz:
                                        columns_to_insert.append(date_col)
                                        values_to_insert.append(timestamp_tz)

                        cache_key = f"{table}:{column_to_check}:{pps_number}"
                        if cache_key in checked_cache:
                            continue
                        
                        if not check_value_exists(cur, table, column_to_check, pps_number):
                            if columns_to_insert:
                                insert_value(cur, table, columns_to_insert, tuple(values_to_insert))
                                added_records += 1
                        
                        checked_cache.add(cache_key)

                    # --- СТАРАЯ ЛОГИКА ДЛЯ ДРУГИХ ФАЙЛОВ ---
                    else:
                        is_pair_mapping = 'okpo_attr' in mapping
                        if is_pair_mapping:
                            value = item.get(mapping['okpo_attr'])
                            name_val = item.get(mapping['name_attr'])
                            table = mapping['table']
                            column = mapping['okpo_column']
                            if not (value and name_val): continue
                        else:
                            value = item.get(mapping['attribute'])
                            table = mapping['table']
                            column = mapping['column']
                            if not value: continue
                        
                        cache_key = f"{table}:{column}:{value}"
                        if cache_key in checked_cache:
                            continue

                        if not check_value_exists(cur, table, column, value):
                            if is_pair_mapping:
                                insert_value(cur, table, [column, mapping['name_column']], (value, name_val))
                            else:
                                insert_value(cur, table, [column], (value,))
                            added_records += 1
                        
                        checked_cache.add(cache_key)

            if added_records > 0:
                conn.commit()
                logger.info(f"Файл {file_path}: добавлено {added_records} новых записей в справочники.")
            else:
                conn.rollback()
            
            return added_records

    except Exception as e:
        logger.error(f"Ошибка при обработке данных из файла {file_path} в БД: {e}", exc_info=True)
        conn.rollback()
        return 0

# --- ФУНКЦИИ УПРАВЛЕНИЯ СОСТОЯНИЕМ И ГЛАВНЫЙ ЦИКЛ (без изменений) ---
def load_last_processed_files():
    if not os.path.exists(STATE_FILE): return {}
    try:
        with open(STATE_FILE, 'r') as f: return json.load(f)
    except (json.JSONDecodeError, IOError): return {}

def save_last_processed_files(state):
    try:
        with open(STATE_FILE, 'w') as f: json.dump(state, f, indent=4)
    except IOError as e: logger.error(f"Ошибка сохранения файла состояния {STATE_FILE}: {e}")

def scan_folders():
    conn = None
    try:
        conn = connect_db()
        last_processed = load_last_processed_files()
        new_state = last_processed.copy()
        checked_cache = set()

        for folder_config in CONFIG['folders_to_watch']:
            folder_path = folder_config['path']
            logger.info(f"Сканирование папки: {folder_path}")
            if not os.path.isdir(folder_path):
                logger.warning(f"Папка не найдена, пропуск: {folder_path}")
                continue

            all_files_in_folder = os.listdir(folder_path)

            for file_type_key, type_config in folder_config['file_types'].items():
                pattern = type_config['pattern']
                mappings = type_config['mappings']
                last_mtime = new_state.get(file_type_key, 0)
                
                new_files_to_process = []
                for filename in fnmatch.filter(all_files_in_folder, pattern):
                    filepath = os.path.join(folder_path, filename)
                    try:
                        file_mtime = os.path.getmtime(filepath)
                        if file_mtime > last_mtime:
                            new_files_to_process.append((filepath, file_mtime))
                    except FileNotFoundError: continue
                
                new_files_to_process.sort(key=lambda x: x[1])

                if new_files_to_process:
                    logger.info(f"Найдено {len(new_files_to_process)} новых файлов для '{file_type_key}'")

                for filepath, file_mtime in new_files_to_process:
                    logger.info(f"Обработка файла: {os.path.basename(filepath)}")
                    process_file(filepath, conn, mappings, file_type_key, checked_cache)
                    
                    new_state[file_type_key] = max(new_state.get(file_type_key, 0), file_mtime)
                    save_last_processed_files(new_state)
        
    except Exception as e:
        logger.critical(f"Критическая ошибка в процессе сканирования: {e}", exc_info=True)
    finally:
        if conn:
            conn.close()
            logger.info("Соединение с БД закрыто.")


if __name__ == "__main__":
    logger.info("Запуск скрипта обновления справочников")
    scan_folders()
    logger.info("Скрипт завершил работу")