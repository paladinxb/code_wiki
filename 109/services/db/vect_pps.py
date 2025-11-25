import psycopg2
import psycopg2.pool
import psycopg2.extras
import json
import os
import sys
from collections import defaultdict
from pathlib import Path
from datetime import datetime, timezone

from config_db import DB_CONFIG
from config_d import TABLE_CONFIG, SEGMENT_CONFIG, PPS_UPDATE_CONFIG
from logger import setup_logger

# Конфиг
JSON_SOURCE_DIR = Path("/home/esat/services/jsontoesatm/")
STATE_FILE = Path(__file__).resolve().parent / "last_run_pps.txt"
FILE_PATTERNS = ["at_pps_*.json", "nmtp_pps_*.json"]
CHUNK_SIZE = 5000

# Настройка логгера
logger = setup_logger('vect_update_pps')


def load_dictionaries(connection):
    """
    Загружает справочники, используя правильные имена колонок, 
    согласно предоставленному скриншоту.
    """
    loaded_dicts = {}
    # Конфигурация справочников: 
    # логическое имя: (имя таблицы, колонка со ЗНАЧЕНИЕМ из JSON, колонка с КЛЮЧОМ для записи)
    dict_configs = {
        'pps': ('vector_dict.sp_pps', 'pps_number', 'id_pps'),
        'pps_poz': ('vector_dict.sp_pps_poz', 'pps_poz', 'id_pps_poz')
    }
    
    with connection.cursor() as cursor:
        for name, (table_name, value_column, key_column) in dict_configs.items():
            try:
                # ИСПОЛЬЗУЕМ ПРАВИЛЬНЫЕ ИМЕНА КОЛОНОК
                query = f"SELECT {value_column}::text, {key_column} FROM {table_name}"
                cursor.execute(query)
                # Словарь: { 'значение_из_json': id_ключа }
                loaded_dicts[name] = {str(val): id for val, id in cursor.fetchall()}
                logger.info(f"Справочник '{table_name}' успешно загружен, записей: {len(loaded_dicts[name])}.")
            except psycopg2.Error as e:
                logger.error(f"КРИТИЧЕСКАЯ ОШИБКА: не удалось загрузить справочник {table_name}: {e}")
                raise e
    return loaded_dicts


def write_segment_logic(segments_list, value, end_pos_1_indexed, length):
    """
    Ключевая функция, реализующая "обратную запись".
    """
    value_str = str(value).zfill(length)
    if len(value_str) > length:
        value_str = value_str[-length:]

    for i in range(length):
        list_index = (end_pos_1_indexed - 1) - i
        str_index = -(i + 1)
        if 0 <= list_index < len(segments_list):
            segments_list[list_index] = value_str[str_index]

# --- УПРАВЛЕНИЕ ВРЕМЕНЕМ И ПОИСК ФАЙЛОВ ---
def read_last_run_timestamp(state_file_path: Path) -> datetime:
    try:
        last_run_str = state_file_path.read_text().strip()
        return datetime.fromisoformat(last_run_str)
    except FileNotFoundError:
        logger.warning(f"Файл состояния {state_file_path} не найден.")
        return datetime.min.replace(tzinfo=timezone.utc)
    except Exception as e:
        logger.error(f"Ошибка чтения файла состояния {state_file_path}: {e}.")
        return datetime.now(timezone.utc)

def write_last_run_timestamp(state_file_path: Path, run_time: datetime):
    try:
        state_file_path.write_text(run_time.isoformat())
        logger.info(f"Обновлен файл состояния до {run_time.isoformat()}")
    except Exception as e:
        logger.error(f"Не удалось обновить файл состояния {state_file_path}: {e}")

def find_all_new_files_to_process(directory: Path, patterns: list, after_timestamp: datetime) -> list[Path]:
    new_files = []
    for pattern in patterns:
        try:
            for file_path in directory.glob(pattern):
                file_mod_time = datetime.fromtimestamp(file_path.stat().st_mtime, tz=timezone.utc)
                if file_mod_time > after_timestamp:
                    new_files.append(file_path)
        except Exception as e:
            logger.error(f"Ошибка при поиске файлов по паттерну '{pattern}': {e}")
    if new_files:
        new_files.sort(key=lambda p: p.stat().st_mtime)
        logger.info(f"Всего для обработки найдено: {len(new_files)} файлов.")
    return new_files


def process_pps_updates(connection, file_paths: list[Path]):
    """
    Обновленная функция с правильной логикой "зашифровки" и записи.
    """
    # 1. Подготовка
    dictionaries = load_dictionaries(connection)
    segment_definitions = {s['name']: s for s in SEGMENT_CONFIG['segments']}
    status_config = PPS_UPDATE_CONFIG['status_segment']
    op_map = PPS_UPDATE_CONFIG["operation_to_status_map"]

    updates_data = defaultdict(list)
    skipped_wagons = []

    # 2. Чтение JSON и сбор "сырых" данных
    for file_path in file_paths:
        logger.info(f"Начало обработки файла: {file_path.name}")
        try:
            with open(file_path, 'r', encoding='utf-8') as f: data = json.load(f)
        except Exception as e:
            logger.error(f"Не удалось прочитать файл {file_path}: {e}"); continue
        
        for doc in data:
            doc_data = doc.get("data", {})
            oper_type = doc_data.get("oper_type")
            new_status = op_map.get(oper_type)
            if not new_status: continue

            wagons_data = doc_data.get("wagons", {}).get("wagon")
            wagons_list = wagons_data if isinstance(wagons_data, list) else ([wagons_data] if isinstance(wagons_data, dict) else [])
            if not wagons_list: continue

            for wagon in wagons_list:
                try:
                    wagon_number = int(wagon["wagon_number"])
                    vag_id = int(wagon_number - TABLE_CONFIG["vag_id_offset"] + 1)
                    if vag_id <= 0:
                        skipped_wagons.append(wagon_number); continue
                        
                    table_index = (vag_id - 1) // TABLE_CONFIG["table_index_divisor"] + 1
                    table_name = f"{TABLE_CONFIG['source_schema']}.{TABLE_CONFIG['target_table_prefix']}{table_index}"
                    
                    update_info = {
                        'vag_id': vag_id,
                        'status': new_status,
                        'raw_pps_poz': str(wagon.get("order_number", "0")),
                        'raw_pps_id': str(doc_data.get("number", "0"))
                    }
                    updates_data[table_name].append(update_info)
                except (ValueError, TypeError, KeyError) as e:
                    logger.error(f"Ошибка обработки вагона: {wagon}. Ошибка: {e}")

    if skipped_wagons:
        logger.warning(f"Пропущено вагонов (номер вне диапазона): {len(skipped_wagons)}")

    if not updates_data:
        logger.info("Нет данных для обновления в базе."); return

    debug_vag_id, debug_final_value = None, None

    # 3. Основной цикл: чтение из БД, модификация в памяти, запись в БД
    with connection.cursor() as cursor:
        for table_name, records in updates_data.items():
            vag_ids = tuple(r['vag_id'] for r in records)
            
            existing_values = {}
            select_query = f"SELECT vag_id, numeric_value FROM \"{table_name.split('.')[0]}\".\"{table_name.split('.')[1]}\" WHERE vag_id IN %s"
            cursor.execute(select_query, (vag_ids,))
            for v_id, num_val in cursor:
                existing_values[v_id] = str(num_val).zfill(TABLE_CONFIG["numeric_value_length"])

            updates_for_db = []
            default_value_str = "0" * TABLE_CONFIG["numeric_value_length"]

            for record in records:
                vag_id = record['vag_id']
                current_value_str = existing_values.get(vag_id, default_value_str)
                segments_list = list(current_value_str)

                # "Зашифровываем" значения
                encoded_pps_poz = dictionaries.get('pps_poz', {}).get(record['raw_pps_poz'], 0)
                encoded_pps_id = dictionaries.get('pps', {}).get(record['raw_pps_id'], 0)

                # а) Статус (0-индексная позиция)
                segments_list[status_config['position']] = record['status']

                # б) pps_poz (логика "обратной записи")
                if 'pps_poz' in segment_definitions:
                    config = segment_definitions['pps_poz']
                    write_segment_logic(segments_list, encoded_pps_poz, config['position'], config['length'])

                # в) pps_id (логика "обратной записи")
                if 'pps_id' in segment_definitions:
                    config = segment_definitions['pps_id']
                    write_segment_logic(segments_list, encoded_pps_id, config['position'], config['length'])

                new_numeric_value_str = "".join(segments_list)
                updates_for_db.append((int(new_numeric_value_str), vag_id))
                
                debug_vag_id, debug_final_value = vag_id, new_numeric_value_str

            if updates_for_db:
                update_query = f"""
                    UPDATE \"{table_name.split('.')[0]}\".\"{table_name.split('.')[1]}\" AS t
                    SET numeric_value = v.numeric_value
                    FROM (VALUES %s) AS v (numeric_value, vag_id)
                    WHERE t.vag_id = v.vag_id;
                """
                psycopg2.extras.execute_values(cursor, update_query, updates_for_db, page_size=CHUNK_SIZE)
                logger.info(f"Обновлено {cursor.rowcount} строк в {table_name}.")

    logger.info("Все обновления успешно сгруппированы. Коммичу транзакцию.")
    connection.commit()

    if debug_vag_id:
        logger.info(f"--- ОТЛАДКА: Последний вагон (vag_id: {debug_vag_id}) -> {debug_final_value} ---")


def refresh_materialized_views(connection):
    views_to_refresh = ["vector_data.d_data_clean_decoded", "vector_data.d_data_filed_decoded"]
    logger.info("Начало обновления материализованных представлений...")
    with connection.cursor() as cursor:
        for view_name in views_to_refresh:
            try:
                logger.info(f"Обновление: {view_name} (CONCURRENTLY)...")
                cursor.execute(f"REFRESH MATERIALIZED VIEW CONCURRENTLY \"{view_name.split('.')[0]}\".\"{view_name.split('.')[1]}\";")
                connection.commit()
            except Exception:
                connection.rollback()
                logger.warning(f"Не удалось обновить {view_name} с CONCURRENTLY. Пробую без него...")
                try:
                    cursor.execute(f"REFRESH MATERIALIZED VIEW \"{view_name.split('.')[0]}\".\"{view_name.split('.')[1]}\";")
                    connection.commit()
                except Exception as fallback_error:
                    connection.rollback()
                    logger.error(f"Не удалось обновить {view_name}: {fallback_error}", exc_info=True)
    logger.info("Обновление материализованных представлений завершено.")


if __name__ == "__main__":
    logger.info("Запуск скрипта обновления статусов вагонов (PPS).")
    
    current_run_time = datetime.now(timezone.utc)
    last_run_timestamp = read_last_run_timestamp(STATE_FILE)

    files_to_process = find_all_new_files_to_process(JSON_SOURCE_DIR, FILE_PATTERNS, last_run_timestamp)

    if not files_to_process:
        logger.info("Новых файлов для обработки не найдено. Завершение работы.")
        sys.exit(0)

    db_pool = None
    try:
        db_pool = psycopg2.pool.SimpleConnectionPool(minconn=1, maxconn=2, **DB_CONFIG)
        with db_pool.getconn() as conn:
            process_pps_updates(conn, files_to_process)
            refresh_materialized_views(conn)
        
        write_last_run_timestamp(STATE_FILE, current_run_time)
    except Exception as e:
        logger.critical(f"Произошла неперехваченная ошибка: {e}", exc_info=True)
        logger.critical("Файл состояния НЕ был обновлен из-за ошибки.")
    finally:
        if db_pool:
            db_pool.closeall()
            logger.info("Все соединения с базой данных в пуле закрыты.")
    
    logger.info("Скрипт завершил работу.")