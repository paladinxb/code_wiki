import json
import os
import sys
import logging
import psycopg2
from logging.handlers import TimedRotatingFileHandler
from datetime import datetime, timedelta
from config import DB_CONFIG_2

# конфиг
INPUT_FILE_PATH = '/opt/myserver/services/jsontoesat/filed_cars_nmtp.json' # появляется каждые 10 мин и удаляется в результате работы этого скрипта
OUTPUT_DIR = '/opt/myserver/services/' 
OUTPUT_FILENAME = 'wagons_state.json'
OUTPUT_FILE_PATH = os.path.join(OUTPUT_DIR, OUTPUT_FILENAME) # /opt/myserver/services/wagons_state.json итоговый файл работы скрипта

# Настройка логов
LOG_DIR = "/opt/myserver/scripts/logs"
LOG_FILE_PATH = os.path.join(LOG_DIR, "zag_nmtp.log")
LOG_BACKUP_COUNT = 3  # Хранить логи за 3 дня

# Настройка логирования
def setup_logging():
    """Настройка системы логирования"""
    global logger  # Делаем logger глобальной переменной
    
    logger = logging.getLogger(__name__)
    logger.setLevel(logging.INFO)
    
    # Удаляем все существующие обработчики
    for handler in logger.handlers[:]:
        logger.removeHandler(handler)
        handler.close()
    
    # Создаем обработчик для ротации логов
    file_handler = TimedRotatingFileHandler(
        filename=LOG_FILE_PATH,
        when='midnight',
        backupCount=LOG_BACKUP_COUNT,
        encoding='utf-8'
    )
    file_handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))
    
    # Консольный обработчик
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))
    
    logger.addHandler(file_handler)
    logger.addHandler(console_handler)
    
    cleanup_old_logs()

def cleanup_old_logs():
    """Удаление старых лог-файлов"""
    try:
        log_dir = os.path.dirname(LOG_FILE_PATH)
        log_base = os.path.basename(LOG_FILE_PATH)
        cutoff_time = datetime.now() - timedelta(days=LOG_BACKUP_COUNT)
        
        for filename in os.listdir(log_dir):
            if filename.startswith(log_base):
                filepath = os.path.join(log_dir, filename)
                try:
                    file_time = datetime.fromtimestamp(os.path.getmtime(filepath))
                    if file_time < cutoff_time:
                        os.remove(filepath)
                        logger.info(f"Удален старый лог: {filename}")
                except Exception as e:
                    logger.error(f"Ошибка обработки файла {filename}: {e}")
    except Exception as e:
        logger.error(f"Ошибка при очистке старых логов: {e}")

def insert_data_to_postgres(json_data):
    """
    Подключается к базе данных PostgreSQL и вставляет предоставленные
    JSON-данные в таблицу client2.json_data_zag_nmtp.
    """
    conn = None
    cursor = None
    try:
        # Устанавливаем соединение с базой данных
        conn = psycopg2.connect(**DB_CONFIG_2)
        cursor = conn.cursor()

        # Преобразуем словарь Python в строку JSON для вставки в поле jsonb
        # ensure_ascii=False важен для корректной записи кириллицы
        json_string_to_insert = json.dumps(json_data, ensure_ascii=False)

        # SQL-запрос для вставки данных. 
        # id_data_zag и created_at не указываем, т.к. они автозаполняемые
        sql_query = """
            INSERT INTO client2.json_data_zag_nmtp (data_zag) 
            VALUES (%s);
        """
        
        # Выполняем запрос, передавая JSON как параметр
        cursor.execute(sql_query, (json_string_to_insert,))
        
        # Подтверждаем транзакцию
        conn.commit()
        logger.info("Данные успешно записаны в базу данных PostgreSQL.")

    except psycopg2.Error as e:
        logger.error(f"Ошибка при работе с PostgreSQL: {e}")
        if conn:
            conn.rollback() # Откатываем транзакцию в случае ошибки
    except Exception as e:
        logger.error(f"Непредвиденная ошибка при записи в БД: {e}")
    finally:
        # Обязательно закрываем курсор и соединение
        if cursor:
            cursor.close()
        if conn:
            conn.close()

def process_filed_cars():
    """
    Основная функция для обработки данных о поданных вагонах из файла
    и сохранения результата в новый JSON-файл.
    """
    logger.info("--- Запуск скрипта обработки вагонов---")
    
    if not os.path.exists(INPUT_FILE_PATH):
        logger.error(f"Исходный файл не найден по пути: {INPUT_FILE_PATH}")
        sys.exit(1)

    logger.info(f"Найден исходный файл: {INPUT_FILE_PATH}")
    
    try:
        # 1. Чтение и парсинг исходного JSON файла
        with open(INPUT_FILE_PATH, 'r', encoding='utf-8') as f:
            data = json.load(f)

        car_list = data.get('invoiceFiledCarsReply', {}).get('invoiceFiledCar', [])

        # Создаем список для хранения обработанных вагонов
        processed_wagons = []
        for car_data in car_list:
            car_number = car_data.get('Car', {}).get('carNumber')
            if not car_number:
                logger.warning(f"Пропущена запись без номера вагона: {car_data}")
                continue
            
            # Собираем информацию по вагону в новый словарь (entry)
            new_entry = {
                "wag_number": car_number,
                "filed_car_date": car_data.get('FiledCarDate', None)
            }
            
            # Добавляем информацию из вложенных структур, если они есть
            document = car_data.get('Document', {})
            to_station = car_data.get('ToStation', {})

            new_entry["DocDescription"] = document.get('DocDescription', 'Неоформленный вагон')
            new_entry["DocState"] = document.get('DocState', {}).get('StateName', None)
            new_entry["Last_Date"] = document.get('Last_Date', None)
            new_entry["StationName"] = to_station.get('StationName', None)
            
            # Добавляем готовый словарь в итоговый список
            processed_wagons.append(new_entry)
        
        if not processed_wagons:
            logger.warning("В исходном файле не найдено корректных записей о вагонах.")
        else:
            logger.info(f"Из файла обработано {len(processed_wagons)} вагонов.")

        # 2. Сохранение результата в новый JSON файл
        os.makedirs(OUTPUT_DIR, exist_ok=True)
        update_token = datetime.now().isoformat()
        
        final_output_data = {
            "update_token": update_token,
            "wagons": processed_wagons # Используем созданный нами список
        }
        
        with open(OUTPUT_FILE_PATH, 'w', encoding='utf-8') as f:
            json.dump(final_output_data, f, ensure_ascii=False, indent=4)
        
        logger.info(f"Итоговое состояние ({len(processed_wagons)} вагонов) сохранено в файл: {OUTPUT_FILE_PATH}")

        insert_data_to_postgres(final_output_data)
        
        # 3. Удаление исходного файла после успешной обработки
        try:
            os.remove(INPUT_FILE_PATH)
            logger.info(f"Исходный файл успешно удален: {INPUT_FILE_PATH}")
        except OSError as e:
            logger.error(f"Ошибка при удалении исходного файла {INPUT_FILE_PATH}: {e}")

    except json.JSONDecodeError as e:
        logger.error(f"Ошибка парсинга JSON: {e}")
        sys.exit(1)
    except Exception as e:
        logger.error(f"Произошла непредвиденная ошибка: {e}", exc_info=True)
        sys.exit(1)
    
    logger.info("--- Скрипт успешно завершил работу ---")

if __name__ == "__main__":
    setup_logging()
    process_filed_cars()