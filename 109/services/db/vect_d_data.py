import psycopg2
import psycopg2.pool
import psycopg2.extras
import pandas as pd
import os
import sys
from datetime import datetime
from contextlib import contextmanager
from collections import defaultdict

# --- КОНФИГУРАЦИЯ ---
from config_db import DB_CONFIG
from config_d import TABLE_CONFIG, SEGMENT_CONFIG, SQL_QUERIES, SOURCE_TABLES
from logger import setup_logger

# --- НАСТРОЙКА ---
logger = setup_logger('vect_d_data')

try:
    db_pool = psycopg2.pool.SimpleConnectionPool(minconn=1, maxconn=3, **DB_CONFIG)
    logger.info("Пул соединений с базой данных успешно создан.")
except Exception as e:
    logger.critical(f"Критическая ошибка: не удалось создать пул соединений с БД: {e}")
    sys.exit(1)

# --- КОНТЕКСТНЫЙ МЕНЕДЖЕР (без изменений) ---
@contextmanager
def db_connection():
    conn = None
    try:
        conn = db_pool.getconn()
        yield conn
    except Exception:
        logger.error("Ошибка при работе с соединением из пула.", exc_info=True)
        raise
    finally:
        if conn:
            db_pool.putconn(conn)

# --- ИСПРАВЛЕННЫЙ ГЕНЕРАТОР ЧИСЛА (ВОССТАНОВЛЕНА СТАРАЯ ЛОГИКА) ---
def generate_segmented_number(row, current_value):
    """
    Генерирует число, используя правильную "старую" логику записи сегментов
    и новую гибкую систему правил из конфигурации.
    """
    segments = list(str(current_value).zfill(TABLE_CONFIG["numeric_value_length"]))
    
    # --- Вспомогательные функции (из старой работающей версии) ---
    def convert_value(value, segment_name):
        if value is None or pd.isna(value): return 0
        try:
            if isinstance(value, (datetime, pd.Timestamp)): return int(value.timestamp())
            return int(float(value))
        except (ValueError, TypeError) as e:
            logger.warning(f"Не удалось преобразовать {value} для {segment_name}: {str(e)}. Используется 0.")
            return 0
    def write_segment(value, start_position, length, current_segment_value, no_overwright=False):
        if no_overwright and value == 0 and current_segment_value != 0: return
        value_str = str(value).zfill(length)
        for i in range(length):
            segments[start_position - i] = value_str[-(i + 1)]
    current_value_str = str(current_value).zfill(TABLE_CONFIG["numeric_value_length"])
    for segment in SEGMENT_CONFIG["segments"]:
        if segment["name"] in row:
            raw_value = row[segment["name"]]
            numeric_value = convert_value(raw_value, segment["name"])
            start = segment["position"] - segment["length"] + 1
            end = segment["position"] + 1
            current_segment_value = int(current_value_str[start:end] if len(current_value_str) >= end else 0)
            write_segment(numeric_value, segment["position"], segment["length"], current_segment_value, segment.get("no_overwright", False))

    # --- 2. Обработка особых правил из конфига (вместо жестко закодированного date_kon) ---
    if "special_rules" in SEGMENT_CONFIG:
        for rule_name, rule in SEGMENT_CONFIG["special_rules"].items():
            pos = rule["position"] # position здесь - это 0-based индекс
            # Проверяем, защищено ли текущее значение от перезаписи
            if current_value_str[pos] in rule["protected_values"]:
                continue  # Если да, переходим к следующему правилу

            # Если значение не защищено, применяем логику
            source_value = row.get(rule["source_column"])
            if source_value is not None and not pd.isna(source_value) and source_value != 0:
                segments[pos] = rule["value_if_present"]
            else:
                segments[pos] = rule["value_if_absent"]
    
    # --- 3. Установка префикса и суффикса (без изменений) ---
    segments[0] = SEGMENT_CONFIG["prefix_value"]
    segments[-1] = SEGMENT_CONFIG["suffix_value"]
    
    return int("".join(segments))


# --- ФУНКЦИЯ ОБРАБОТКИ (без изменений, т.к. оптимизация корректна) ---
def process_data_optimized(connection):
    """
    Оптимизированная версия: обрабатывает данные пакетами, чтобы минимизировать
    количество запросов к базе данных, и корректно логирует количество
    записей, добавленных в историю.
    """
    CHUNK_SIZE = 5000

    for source_table in SOURCE_TABLES:
        # --- ИСПРАВЛЕНИЕ: Счетчик инициализируется здесь, для каждой исходной таблицы ---
        total_history_records_for_table = 0
        try:
            logger.info(f"Начало пакетной обработки таблицы {source_table}")
            
            with connection.cursor(name=f'fetch_cursor_{source_table}', cursor_factory=psycopg2.extras.DictCursor) as cursor:
                cursor.itersize = CHUNK_SIZE
                
                query = SQL_QUERIES["select_source"].format(
                    columns=", ".join(TABLE_CONFIG["columns"]),
                    source_schema=TABLE_CONFIG["source_schema"],
                    source_table=source_table
                )
                cursor.execute(query)

                while True:
                    rows_chunk = cursor.fetchmany(CHUNK_SIZE)
                    if not rows_chunk:
                        break

                    logger.info(f"Обработка пакета из {len(rows_chunk)} строк...")
                    
                    grouped_by_target_table = defaultdict(list)

                    for row in rows_chunk:
                        try:
                            nom_vag = row.get("nom_vag")
                            if nom_vag is None:
                                logger.warning(f"Пропуск строки из-за отсутствующего nom_vag. Данные строки: {dict(row)}")
                                continue

                            vag_id = int(nom_vag) - TABLE_CONFIG["vag_id_offset"] + 1
                            table_index = (vag_id - 1) // TABLE_CONFIG["table_index_divisor"] + 1
                            
                            if table_index <= 0:
                                logger.warning(f"Пропуск вагона с некорректным номером {nom_vag}, который приводит к неверному индексу таблицы ({table_index}).")
                                continue

                            table_name = f"{TABLE_CONFIG['source_schema']}.{TABLE_CONFIG['target_table_prefix']}{table_index}"
                            grouped_by_target_table[table_name].append({'vag_id': vag_id, 'data': dict(row)})
                        
                        except (ValueError, TypeError) as e:
                            logger.warning(f"Пропуск вагона из-за нечислового номера '{row.get('nom_vag')}'. Ошибка: {e}")
                            continue

                    for table_name, records in grouped_by_target_table.items():
                        vag_ids = [r['vag_id'] for r in records]
                        
                        existing_values = {}
                        if not vag_ids:
                            continue
                        
                        with connection.cursor() as inner_cursor:
                            select_query = SQL_QUERIES.get("select_numeric_value_batch", 
                                                           "SELECT vag_id, numeric_value FROM {table_name} WHERE vag_id IN %s")
                            inner_cursor.execute(
                                select_query.format(table_name=table_name),
                                (tuple(vag_ids),)
                            )
                            for vag_id_db, numeric_value in inner_cursor:
                                existing_values[vag_id_db] = int(numeric_value)
                        
                        updates_to_perform = []
                        inserts_to_perform = []
                        history_to_insert = [] 

                        default_value = int("0"*TABLE_CONFIG["numeric_value_length"])

                        for record in records:
                            vag_id = record['vag_id']
                            current_value = existing_values.get(vag_id, default_value)
                            updated_number = generate_segmented_number(record['data'], current_value)
                            
                            if updated_number != current_value:
                                history_to_insert.append((vag_id, updated_number))

                                if vag_id in existing_values:
                                    updates_to_perform.append((updated_number, vag_id))
                                else:
                                    inserts_to_perform.append((vag_id, updated_number))
                        
                        # Мы суммируем количество записей после того, как пакет для целевой таблицы полностью сформирован
                        total_history_records_for_table += len(history_to_insert)

                        with connection.cursor() as inner_cursor:
                            if inserts_to_perform:
                                insert_query = SQL_QUERIES["insert_data"].format(table_name=table_name)
                                psycopg2.extras.execute_values(inner_cursor, insert_query, inserts_to_perform, page_size=CHUNK_SIZE)
                            
                            if updates_to_perform:
                                update_query = SQL_QUERIES["update_data_batch"].format(table_name=table_name)
                                psycopg2.extras.execute_values(inner_cursor, update_query, updates_to_perform, page_size=CHUNK_SIZE)

                            if history_to_insert:
                                history_query = SQL_QUERIES["insert_history"]
                                psycopg2.extras.execute_values(inner_cursor, history_query, history_to_insert, page_size=CHUNK_SIZE)
            
            logger.info(f"Для таблицы {source_table} в историю будет добавлено {total_history_records_for_table} записей.")
            connection.commit()
            logger.info(f"Данные из {source_table} успешно обработаны и сохранены.")
        
        except psycopg2.Error as db_err:
            logger.error(f"Ошибка базы данных при обработке таблицы {source_table}: {db_err}", exc_info=True)
            if connection and not connection.closed:
                connection.rollback()
        except Exception as e:
            logger.error(f"Неожиданная ошибка при обработке таблицы {source_table}: {e}", exc_info=True)
            if connection and not connection.closed:
                connection.rollback()
            
# --- ОСНОВНОЙ БЛОК ВЫПОЛНЕНИЯ (без изменений) ---
if __name__ == "__main__":
    logger.info("Запуск оптимизированного скрипта обработки данных.")
    try:
        with db_connection() as conn:
            process_data_optimized(conn)

            logger.info("Начало обновления материализованных представлений...")
            views_to_refresh = ["vector_data.d_data_move_decoded", "vector_data.d_data_arrive_decoded"]

            with conn.cursor() as cursor:
                for view_name in views_to_refresh:
                    try:
                        logger.info(f"Обновление представления: {view_name} (CONCURRENTLY)...")
                        cursor.execute(f"REFRESH MATERIALIZED VIEW CONCURRENTLY {view_name};")
                        conn.commit()
                    except Exception:
                        conn.rollback()
                        logger.warning(f"Не удалось обновить {view_name} с CONCURRENTLY. Пробую без него...")
                        try:
                            cursor.execute(f"REFRESH MATERIALIZED VIEW {view_name};")
                            conn.commit()
                        except Exception as fallback_error:
                            conn.rollback()
                            logger.error(f"Не удалось обновить представление {view_name}: {fallback_error}", exc_info=True)
            
            logger.info("Обновление материализованных представлений завершено.")
        logger.info("Скрипт успешно завершил работу.")

    except Exception as e:
        logger.critical(f"Произошла неперехваченная критическая ошибка: {e}", exc_info=True)
        
    finally:
        if 'db_pool' in globals():
            db_pool.closeall()
            logger.info("Все соединения с базой данных в пуле закрыты.")