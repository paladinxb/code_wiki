import json
import os
import sys
import logging
import psycopg2
from logging.handlers import TimedRotatingFileHandler
from datetime import datetime, timedelta
from config import DB_CONFIG_2

# --- КОНФИГУРАЦИЯ ---
INPUT_FILE_PATH = '/opt/myserver/services/jsontoesat/gu2_nmtp.json'
OUTPUT_DIR = '/opt/myserver/services/'
OUTPUT_FILENAME = 'wagons_gu2.json'
OUTPUT_FILE_PATH = os.path.join(OUTPUT_DIR, OUTPUT_FILENAME)

# --- НОВЫЕ КОНСТАНТЫ ДЛЯ ОТЧЕТА ---
REPORTS_DIR = '/opt/myserver/services/reports'
LONG_JSON_FILENAME = 'gu_nmpt_data.json'
LONG_JSON_FILE_PATH = os.path.join(REPORTS_DIR, LONG_JSON_FILENAME)

# --- Настройка логов ---
LOG_DIR = "/opt/myserver/scripts/logs"
LOG_FILE_PATH = os.path.join(LOG_DIR, "gu2_nmtp.log")
LOG_BACKUP_COUNT = 3

# Глобальная переменная для логгера
logger = logging.getLogger(__name__)

def setup_logging():
    """Настройка системы логирования с ротацией."""
    logger.setLevel(logging.INFO)

    if logger.hasHandlers():
        logger.handlers.clear()

    file_handler = TimedRotatingFileHandler(
        filename=LOG_FILE_PATH,
        when='midnight',
        backupCount=LOG_BACKUP_COUNT,
        encoding='utf-8'
    )
    file_handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))

    console_handler = logging.StreamHandler()
    console_handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))

    logger.addHandler(file_handler)
    logger.addHandler(console_handler)

    cleanup_old_logs()

def cleanup_old_logs():
    """Удаление старых лог-файлов."""
    try:
        log_dir = os.path.dirname(LOG_FILE_PATH)
        log_base = os.path.basename(LOG_FILE_PATH)
        cutoff_time = datetime.now() - timedelta(days=LOG_BACKUP_COUNT)

        for filename in os.listdir(log_dir):
            if filename.startswith(log_base):
                filepath = os.path.join(log_dir, filename)
                try:
                    file_mod_time = datetime.fromtimestamp(os.path.getmtime(filepath))
                    if file_mod_time < cutoff_time:
                        os.remove(filepath)
                        logger.info(f"Удален старый лог-файл: {filename}")
                except Exception as e:
                    logger.error(f"Ошибка при обработке старого лог-файла {filename}: {e}")
    except Exception as e:
        logger.error(f"Ошибка при очистке старых логов: {e}")

def write_long_json_report(processed_list):
    """
    Записывает обработанный список вагонов в JSON-файл в одну строку.
    Формат: [{"вагон1"}, {"вагон2"}, ...]
    """
    if not processed_list:
        logger.warning("Список для записи в 'длинный' JSON-отчет пуст. Операция пропущена.")
        return

    try:
        os.makedirs(REPORTS_DIR, exist_ok=True)

        # Конвертируем список в JSON-строку без переносов и отступов
        json_line = json.dumps(processed_list, ensure_ascii=False)

        with open(LONG_JSON_FILE_PATH, 'a', encoding='utf-8') as f:
            f.write(json_line + '\n') # Добавляем перенос строки в конце

        logger.info(f"Данные ({len(processed_list)} вагонов) успешно добавлены в 'длинный' JSON-отчет: {LONG_JSON_FILE_PATH}")

    except IOError as e:
        logger.error(f"Ошибка ввода-вывода при записи в файл {LONG_JSON_FILE_PATH}: {e}")
    except Exception as e:
        logger.error(f"Непредвиденная ошибка при создании 'длинного' JSON-отчета: {e}")


def insert_data_to_postgres(processed_list):
    """
    Подключается к PostgreSQL и вставляет обработанный список вагонов
    (как одну JSON-строку) в таблицу client2.json_data_gu.
    """
    if not processed_list:
        logger.warning("Список для вставки в БД пуст. Операция пропущена.")
        return

    conn = None
    cursor = None
    try:
        conn = psycopg2.connect(**DB_CONFIG_2)
        cursor = conn.cursor()

        json_string_to_insert = json.dumps(processed_list, ensure_ascii=False)

        sql_query = """
            INSERT INTO client2.json_data_gu (data_gu) VALUES (%s);
        """

        cursor.execute(sql_query, (json_string_to_insert,))
        conn.commit()
        logger.info(f"Данные ({len(processed_list)} вагонов) успешно записаны в PostgreSQL.")

    except psycopg2.Error as e:
        logger.error(f"Ошибка при работе с PostgreSQL: {e}")
        if conn:
            conn.rollback()
    except Exception as e:
        logger.error(f"Непредвиденная ошибка при записи в БД: {e}")
    finally:
        if cursor:
            cursor.close()
        if conn:
            conn.close()

def process_gu2_data():
    """
    Основная функция для обработки данных из gu2_nmtp.json.
    Создает плоский список вагонов, обогащенный данными из родительских объектов.
    """
    logger.info("--- Запуск скрипта обработки уведомлений ГУ-2 (формат: плоский список) ---")

    if not os.path.exists(INPUT_FILE_PATH):
        logger.error(f"Исходный файл не найден: {INPUT_FILE_PATH}")
        sys.exit(1)

    logger.info(f"Обработка файла: {INPUT_FILE_PATH}")

    try:
        with open(INPUT_FILE_PATH, 'r', encoding='utf-8') as f:
            data = json.load(f)

        processed_wagons = []
        for notification_block in data:
            notification = notification_block.get('getCargoEndNtfReply', {})

            if not notification:
                logger.warning(f"Пропущен неполный блок в JSON (отсутствует 'getCargoEndNtfReply'): {notification_block}")
                continue

            parent_info = {
                "cargoEndNotificationNumber": notification.get('cargoEndNotificationNumber'),
                "crgStationName": notification.get('crgStationName'),
                "crgDateCreate": notification.get('crgDateCreate'),
                "crgPCALLastDate": notification.get('crgPCALLastDate')
            }

            cars_data_raw = notification.get('crgCar', [])
            car_list = []
            if isinstance(cars_data_raw, list):
                car_list = cars_data_raw
            elif isinstance(cars_data_raw, dict):
                car_list = [cars_data_raw]
            
            for car_data in car_list:
                if not isinstance(car_data, dict):
                    logger.warning(f"Пропущен элемент в списке вагонов, т.к. он не является словарем: {car_data}")
                    continue

                if 'carNumber' not in car_data:
                    logger.warning(f"Пропущена запись о вагоне без номера: {car_data}")
                    continue

                new_entry = car_data.copy()
                new_entry.update(parent_info)
                processed_wagons.append(new_entry)

        if not processed_wagons:
            logger.warning("В исходном файле не найдено корректных записей о вагонах для обработки.")
        else:
            logger.info(f"Всего обработано и подготовлено к записи: {len(processed_wagons)} вагонов.")

        # --- Сохранение и запись в разные приемники ---
        os.makedirs(OUTPUT_DIR, exist_ok=True)

        # 1. Сохраняем "красивый" JSON для отладки
        with open(OUTPUT_FILE_PATH, 'w', encoding='utf-8') as f:
            json.dump(processed_wagons, f, ensure_ascii=False, indent=4)
        logger.info(f"Итоговый список из {len(processed_wagons)} вагонов сохранен в: {OUTPUT_FILE_PATH}")

        # 2. Записываем данные в PostgreSQL
        insert_data_to_postgres(processed_wagons)
        
        # 3. ВЫЗОВ НОВОЙ ФУНКЦИИ: Записываем данные в "длинный" JSON-отчет
        write_long_json_report(processed_wagons)

        # 4. Удаляем исходный файл
        try:
            # можно закоментить чтобы файл gi2_nmtp.json остался
            os.remove(INPUT_FILE_PATH)
            logger.info(f"Исходный файл успешно удален: {INPUT_FILE_PATH}")
        except OSError as e:
            logger.error(f"Ошибка при удалении исходного файла {INPUT_FILE_PATH}: {e}")

    except json.JSONDecodeError as e:
        logger.error(f"Ошибка парсинга JSON файла: {e}")
        sys.exit(1)
    except Exception as e:
        logger.error(f"Произошла непредвиденная ошибка: {e}", exc_info=True)
        sys.exit(1)

    logger.info("--- Скрипт успешно завершил работу ---")


if __name__ == "__main__":
    setup_logging()
    process_gu2_data()