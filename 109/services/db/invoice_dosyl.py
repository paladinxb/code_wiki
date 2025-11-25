import os
import json
import logging
from datetime import datetime
import psycopg2
import pytz
from collections import defaultdict

from logger import setup_logger
from config_db import DB_CONFIG

# Настройка логирования
logger = setup_logger('invoice_dosyl')

# Получает последний json файл в директории
def get_latest_json_file(json_dir):
    try:
        json_files = [f for f in os.listdir(json_dir) if f.startswith("at_dis_") and f.endswith(".json")]
        if not json_files:
            return None
        return max(json_files, key=lambda x: os.path.getctime(os.path.join(json_dir, x)))
    except Exception as e:
        logging.error(f"Ошибка при поиске JSON-файлов: {e}")
        return None

# Обрабатывает JSON-файл и обновляет parent_id и wag_count для досылочных накладных
def process_json_file(file_path, conn):
    try:
        with open(file_path, 'r') as f:
            data = json.load(f)
            wagons = data["data"]["getReferenceSPV4664Response"]["vagons"]
            
            # Собираем все уникальные пары UNO_DOSYL -> UNO (без ведущих нулей)
            # и подсчитываем количество вагонов для каждой досылочной накладной
            dosyl_mapping = {}
            wag_counts = defaultdict(int)
            
            for wagon in wagons:
                uno_dosyl = wagon.get("UNO_DOSYL", "").lstrip('0') or None
                uno = wagon.get("UNO", "").lstrip('0') or None
                
                if uno_dosyl and uno:
                    dosyl_mapping[uno_dosyl] = uno
                    wag_counts[uno_dosyl] += 1
            
            if not dosyl_mapping:
                logging.info("Не найдено соответствий UNO_DOSYL -> UNO в файле")
                return
            
            logging.info(f"Найдено {len(dosyl_mapping)} соответствий UNO_DOSYL -> UNO")
            
            with conn.cursor() as cursor:
                # Для каждой досылочной накладной находим родительскую и обновляем parent_id + wag_count
                for uno_dosyl, uno_parent in dosyl_mapping.items():
                    try:
                        # Получаем количество вагонов для этой накладной
                        current_wag_count = wag_counts.get(uno_dosyl, 0)
                        
                        # 1. Находим ID досылочной накладной
                        cursor.execute("""
                            SELECT id_invoice, wag_count 
                            FROM vector_dict.sp_invoice 
                            WHERE invoice_id = %s 
                            AND inv_type_name = 'Досылочная накладная'
                        """, (uno_dosyl,))
                        dosyl_invoice = cursor.fetchone()
                        
                        if not dosyl_invoice:
                            logging.warning(f"Досылочная накладная {uno_dosyl} не найдена в базе")
                            continue
                        
                        dosyl_id, current_db_wag_count = dosyl_invoice
                        
                        # 2. Находим ID родительской накладной
                        cursor.execute("""
                            SELECT id_invoice 
                            FROM vector_dict.sp_invoice 
                            WHERE invoice_id = %s
                        """, (uno_parent,))
                        parent_invoice = cursor.fetchone()
                        
                        if not parent_invoice:
                            logging.warning(f"Родительская накладная {uno_parent} не найдена в базе")
                            continue
                        
                        parent_id = parent_invoice[0]
                        
                        # 3. Обновляем parent_id и wag_count для досылочной накладной
                        update_fields = {
                            'parent_id': parent_id,
                            'update_at': datetime.now(pytz.timezone('Europe/Moscow')),
                            'wag_count': current_wag_count
                        }
                        
                        # Проверяем, нужно ли обновлять запись
                        if current_db_wag_count == current_wag_count and dosyl_invoice[0] == parent_id:
                            logging.info(f"Накладная {uno_dosyl} (ID={dosyl_id}) уже актуальна: parent_id={parent_id}, wag_count={current_wag_count}")
                            continue
                        
                        cursor.execute("""
                            UPDATE vector_dict.sp_invoice
                            SET parent_id = %(parent_id)s,
                                update_at = %(update_at)s,
                                wag_count = %(wag_count)s
                            WHERE id_invoice = %(id_invoice)s
                        """, {
                            'parent_id': parent_id,
                            'update_at': update_fields['update_at'],
                            'wag_count': current_wag_count,
                            'id_invoice': dosyl_id
                        })
                        
                        logging.info(
                            f"Обновлена накладная {uno_dosyl} (ID={dosyl_id}): "
                            f"parent_id={parent_id} (UNO={uno_parent}), "
                            f"wag_count={current_db_wag_count}->{current_wag_count}"
                        )
                    
                    except psycopg2.Error as e:
                        conn.rollback()
                        logging.error(f"Ошибка при обработке накладной {uno_dosyl}: {e}")
                        continue
                
                conn.commit()
                logging.info("Обновление parent_id и wag_count для досылочных накладных завершено")
    
    except (json.JSONDecodeError, IOError) as e:
        logging.error(f"Ошибка при обработке файла {file_path}: {e}")
    except Exception as e:
        logging.error(f"Неожиданная ошибка: {e}")

# Основная функция
def main():
    conn = None
    try:
        logger.info("Попытка подключения к базе данных...")
        conn = psycopg2.connect(**DB_CONFIG)
        logger.info("Подключение к базе данных успешно.")
        
        latest_file_path = get_latest_json_file(JSON_DIR)
        
        if latest_file_path:
            logger.info(f"Начата обработка файла: {os.path.basename(latest_file_path)}")
            process_json_file(latest_file_path, conn)
        
    except psycopg2.Error as e:
        logger.critical(f"Критическая ошибка: не удалось подключиться к базе данных. {e}")
    except Exception as e:
        logger.critical(f"Произошла непредвиденная критическая ошибка в main: {e}")
    finally:
        if conn:
            conn.close()
            logger.info("Соединение с базой данных закрыто.")

if __name__ == "__main__":
    main()