import json
import os
import psycopg2
import psycopg2.pool
import psycopg2.extras
from datetime import datetime, timezone
from pathlib import Path
import sys
from collections import defaultdict

from logger import setup_logger
from config_db import DB_CONFIG
from config_d import TABLE_CONFIG, SEGMENT_CONFIG

# Настройка логирования
logger = setup_logger('invoice_update_rich')

# ========== КОНФИГУРАЦИЯ ==========
JSON_FOLDER = Path('/home/esat/services/invoice_storage')
STATE_FILE = Path(__file__).resolve().parent / "last_update_invoice.txt"
CHUNK_SIZE = 5000

# --- ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ---
def load_dictionaries(connection):
    """Загружает справочники owner и tenant в память."""
    loaded_dicts = {}
    dict_configs = {
        'owner': ('vector_dict.sp_owner', 'owner_okpo', 'id_owner'),
        'tenant': ('vector_dict.sp_tenant', 'tenant_okpo', 'id_tenant')
    }
    with connection.cursor() as cursor:
        for name, (table_name, value_column, key_column) in dict_configs.items():
            try:
                query = f"SELECT {value_column}, {key_column} FROM {table_name}"
                cursor.execute(query)
                loaded_dicts[name] = {str(val): id for val, id in cursor.fetchall()}
                logger.info(f"Справочник '{table_name}' успешно загружен, записей: {len(loaded_dicts[name])}.")
            except psycopg2.Error as e:
                logger.error(f"КРИТИЧЕСКАЯ ОШИБКА: не удалось загрузить справочник {table_name}: {e}")
                raise e
    return loaded_dicts

def write_segment_logic(segments_list, value, end_pos_0_indexed, length):
    """
    Корректно записывает значение в сегмент, используя "обратную" логику,
    где 'position' из конфига является КОНЕЧНЫМ индексом сегмента (считая с 0).
    Эта логика полностью скопирована из предоставленного рабочего примера.
    """
    # 1. Подготовка строки значения (например, 3 -> "03")
    value_str = str(value).zfill(length)
    if len(value_str) > length:
        value_str = value_str[-length:]

    # 2. Реализация "обратной" записи.
    # Цикл идет от 0 до length-1.
    for i in range(length):
        # Индекс в целевом списке: end_pos, end_pos-1, ...
        list_index = end_pos_0_indexed - i
        # Индекс в строке-источнике: -1 (последний), -2 (предпоследний), ...
        str_index = -(i + 1)

        # 3. Проверка границ и запись
        if 0 <= list_index < len(segments_list):
            segments_list[list_index] = value_str[str_index]
        else:
            logger.warning(
                f"Попытка записи сегмента за пределы строки. "
                f"Целевой индекс: {list_index}, Длина строки: {len(segments_list)}"
            )

# --- УПРАВЛЕНИЕ ВРЕМЕНЕМ И ПОИСК ФАЙЛОВ ---
def read_last_run_timestamp(state_file_path: Path) -> datetime:
    try:
        last_run_str = state_file_path.read_text().strip()
        return datetime.fromisoformat(last_run_str)
    except FileNotFoundError:
        logger.warning(f"Файл состояния {state_file_path} не найден. Будут обработаны все найденные файлы.")
        return datetime.min.replace(tzinfo=timezone.utc)
    except Exception as e:
        logger.error(f"Ошибка чтения файла состояния {state_file_path}: {e}. Обработка будет пропущена.")
        return datetime.now(timezone.utc)

def write_last_run_timestamp(state_file_path: Path, run_time: datetime):
    try:
        state_file_path.write_text(run_time.isoformat())
        logger.info(f"Обновлен файл состояния: {state_file_path} до времени {run_time.isoformat()}")
    except Exception as e:
        logger.error(f"КРИТИЧЕСКАЯ ОШИБКА: не удалось обновить файл состояния {state_file_path}: {e}")

def find_new_files(directory: Path, after_timestamp: datetime) -> list[Path]:
    new_files = []
    logger.info(f"Поиск файлов, созданных после {after_timestamp.isoformat()}")
    for filename in os.listdir(directory):
        if filename.endswith('.json'):
            filepath = directory / filename
            try:
                file_mod_time = datetime.fromtimestamp(os.path.getmtime(filepath), tz=timezone.utc)
                if file_mod_time > after_timestamp:
                    new_files.append(filepath)
            except Exception as e:
                logger.error(f"Не удалось получить время для файла {filepath}: {e}")
    if new_files:
        new_files.sort(key=os.path.getmtime)
        logger.info(f"Найдено новых файлов для обработки: {len(new_files)}")
    return new_files

# --- НОВАЯ ОСНОВНАЯ ЛОГИКА ---
def find_cars_in_json(data):
    """Рекурсивно ищет ключ 'invCar' в любой структуре JSON (словарь или список)."""
    if isinstance(data, dict):
        if 'invCar' in data:
            return data['invCar']
        for key, value in data.items():
            result = find_cars_in_json(value)
            if result is not None:
                return result
    elif isinstance(data, list):
        for item in data:
            result = find_cars_in_json(item)
            if result is not None:
                return result
    return None

def process_invoice_updates(connection, file_paths: list[Path]):
    """Обрабатывает JSON-файлы накладных и обновляет owner/tenant в d_data таблицах."""
    # 1. Подготовка
    dictionaries = load_dictionaries(connection)
    segment_definitions = {s['name']: s for s in SEGMENT_CONFIG['segments']}
    updates_data = defaultdict(list)
    
    # 2. Чтение JSON и сбор "сырых" данных
    for filepath in file_paths:
        try:
            with open(filepath, 'r', encoding='utf-8') as f:
                data = json.load(f)

            # Гибкий поиск блока с вагонами
            cars = find_cars_in_json(data)
            if cars is None:
                logger.debug(f"В файле {filepath.name} не найден блок 'invCar'. Файл пропущен.")
                continue

            cars_list = cars if isinstance(cars, list) else ([cars] if isinstance(cars, dict) else [])

            for car_data in cars_list:
                if 'carNumber' not in car_data: continue
                
                vag_id = int(car_data['carNumber']) - TABLE_CONFIG["vag_id_offset"] + 1
                if vag_id <= 0: continue

                table_index = (vag_id - 1) // TABLE_CONFIG["table_index_divisor"] + 1
                table_name = f"{TABLE_CONFIG['source_schema']}.{TABLE_CONFIG['target_table_prefix']}{table_index}"
                
                updates_data[table_name].append({
                    'vag_id': vag_id,
                    'raw_owner_okpo': str(car_data.get("carOwnerOKPO", "")),
                    'raw_tenant_okpo': str(car_data.get("carTenantOKPO", ""))
                })

        except (json.JSONDecodeError, UnicodeDecodeError) as e:
            logger.error(f"Ошибка декодирования файла {filepath.name}: {e}. Файл будет пропущен.")
        except Exception as e:
            logger.error(f"Непредвиденная ошибка при чтении файла {filepath.name}: {e}", exc_info=True)

    if not updates_data:
        logger.info("Нет данных для обновления в базе."); return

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

                # "Зашифровываем" и обновляем owner
                if 'owner' in segment_definitions and record['raw_owner_okpo']:
                    encoded_owner_id = dictionaries.get('owner', {}).get(record['raw_owner_okpo'], 0)
                    if encoded_owner_id != 0:
                        config = segment_definitions['owner']
                        write_segment_logic(segments_list, encoded_owner_id, config['position'], config['length'])

                # "Зашифровываем" и обновляем tenant
                if 'tenant' in segment_definitions and record['raw_tenant_okpo']:
                    encoded_tenant_id = dictionaries.get('tenant', {}).get(record['raw_tenant_okpo'], 0)
                    if encoded_tenant_id != 0:
                        config = segment_definitions['tenant']
                        write_segment_logic(segments_list, encoded_tenant_id, config['position'], config['length'])
                
                new_numeric_value = int("".join(segments_list))
                updates_for_db.append((new_numeric_value, vag_id))
            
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

# --- Главный блок ---
if __name__ == "__main__":
    logger.info("=" * 50)
    logger.info("Запуск скрипта обновления owner/tenant по накладным")
    
    current_run_time = datetime.now(timezone.utc)
    last_run_timestamp = read_last_run_timestamp(STATE_FILE)
    
    files_to_process = find_new_files(JSON_FOLDER, last_run_timestamp)
    
    if not files_to_process:
        logger.info("Новых файлов для обработки не найдено. Завершение работы.")
        sys.exit(0)

    conn = None
    try:
        conn = psycopg2.connect(**DB_CONFIG)
        process_invoice_updates(conn, files_to_process)
        write_last_run_timestamp(STATE_FILE, current_run_time)

    except Exception as e:
        logger.critical(f"Произошла ошибка во время выполнения. Транзакция была откатана. Ошибка: {e}", exc_info=True)
        if conn and not conn.closed:
            conn.rollback()
        logger.critical("Файл состояния НЕ был обновлен из-за ошибки.")
        
    finally:
        if conn:
            conn.close()
            logger.info("Соединение с базой данных закрыто.")
    
    logger.info("Скрипт завершил работу.")