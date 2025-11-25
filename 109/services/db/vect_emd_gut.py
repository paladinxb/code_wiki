import os
import json
import time
import re
from datetime import datetime
import psycopg2
from psycopg2 import sql
from psycopg2.extras import execute_values
from typing import Dict, Any, Optional, List, Tuple

from config_emdpp_t import CONFIG
from logger import setup_logger

# Настройка логирования
logger = setup_logger('vect_emd_gut')

# --- Новые функции конвертации даты и времени от пользователя ---

def convert_date(date_str: Optional[str]) -> int:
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
            parts = date_str.split('.')
            if len(parts) == 3:
                day, month, year = parts
                iso_date_str = f"{year}-{month}-{day}"
            else:
                raise ValueError("Неверный формат даты с точками")
        else:
            iso_date_str = date_str
        
        dt = datetime.fromisoformat(iso_date_str)
        year_digit = int(str(dt.year)[-1])

        # Стабильная нумерация дней в году (с учетом 29 февраля)
        days_in_months = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335]
        stable_day_of_year = days_in_months[dt.month - 1] + dt.day
        
        return int(f"{year_digit}{stable_day_of_year:03d}")

    except (ValueError, TypeError, IndexError) as e:
        logger.warning(f"Не удалось сконвертировать дату '{date_str}': {e}")
        return 0

def convert_time(date_str: Optional[str]) -> int:
    """
    Конвертирует время в секунды с начала дня.
    """
    if not date_str or not isinstance(date_str, str): return 0
    try:
        # Простая проверка на наличие времени в строке
        if ' ' in date_str:
            time_part_str = date_str.split(' ')[1]
        elif 'T' in date_str:
            time_part_str = date_str.split('T')[1].split('+')[0].split('Z')[0]
        else:
            # Если только дата, возвращаем полночь
            return 0
            
        # Поддерживаем разные форматы времени
        time_formats = ['%H:%M:%S', '%H:%M']
        dt = None
        for fmt in time_formats:
            try:
                dt = datetime.strptime(time_part_str, fmt)
                break
            except ValueError:
                continue

        if dt is None:
            raise ValueError(f"Не удалось распознать формат времени: {time_part_str}")

        seconds = dt.hour * 3600 + dt.minute * 60 + dt.second
        return int(f"{seconds:05d}")
        
    except (ValueError, TypeError, IndexError) as e:
        logger.warning(f"Не удалось сконвертировать время '{date_str}': {e}")
        return 0

# --- Остальные функции, адаптированные под новую задачу ---

def get_latest_json_file() -> Optional[str]:
    """Поиск последнего JSON-файла с улучшенной обработкой ошибок."""
    try:
        if not os.path.exists(CONFIG["json_folder"]):
            logger.error(f"Директория {CONFIG['json_folder']} не существует")
            return None
            
        files = [
            f for f in os.listdir(CONFIG["json_folder"]) 
            if f.startswith('gut_emd_dis') and f.endswith('.json')
        ]
        
        if not files:
            logger.warning("Не найдены JSON-файлы с префиксом 'gut_emd_dis'")
            return None
            
        latest_file = max(
            files,
            key=lambda x: os.path.getmtime(os.path.join(CONFIG["json_folder"], x))
        )
        full_path = os.path.join(CONFIG["json_folder"], latest_file)
        
        logger.info(f"Найден файл для обработки: {full_path}")
        return full_path
        
    except Exception as e:
        logger.error(f"Ошибка при поиске JSON-файла: {e}")
        return None

def validate_json_structure(json_data: Dict[str, Any]) -> bool:
    """Проверка структуры JSON перед обработкой."""
    if not isinstance(json_data, dict):
        logger.error("JSON данные не являются словарем")
        return False
        
    if json_data.get("status") != "success":
        logger.error(f"Неверный статус: {json_data.get('message', 'Нет сообщения об ошибке')}")
        return False
        
    if 'data' not in json_data or not isinstance(json_data['data'], dict):
        logger.error("Отсутствует или неверный формат поля 'data'")
        return False
        
    response_data = json_data['data'].get('getReferenceSPV4664Response', {})
    if not isinstance(response_data, dict):
        logger.error("Неверный формат getReferenceSPV4664Response")
        return False
        
    if 'vagons' not in response_data or not isinstance(response_data['vagons'], list):
        logger.error("Отсутствует или неверный формат массива 'vagons'")
        return False
        
    return True

def process_and_update_data(conn: psycopg2.extensions.connection, file_path: str) -> bool:
    """Основная функция обработки и обновления данных."""
    try:
        # Чтение JSON-файла
        try:
            with open(file_path, 'r', encoding='utf-8') as f:
                json_data = json.load(f)
                logger.info(f"Успешно прочитан JSON-файл: {file_path}")
        except Exception as e:
            logger.error(f"Ошибка чтения JSON-файла: {e}")
            return False

        # Валидация структуры JSON
        if not validate_json_structure(json_data):
            return False
            
        vagons_data = json_data['data']['getReferenceSPV4664Response'].get('vagons', [])
        logger.info(f"Найдено {len(vagons_data)} вагонов в JSON для обработки")

        # Обработка записей и подготовка данных для обновления
        updates_to_perform: List[Tuple[int, int]] = []
        
        wagon_field = CONFIG["source_wagon_field"]
        date_field = CONFIG["source_date_field"]

        for record in vagons_data:
            if not isinstance(record, dict):
                continue

            wagon_number = record.get(wagon_field)
            prognosis_date_str = record.get(date_field)

            if not wagon_number or not prognosis_date_str:
                continue

            # Конвертируем дату и время в единое число
            date_part = convert_date(prognosis_date_str)
            time_part = convert_time(prognosis_date_str)
            
            if date_part == 0: # Если дата не сконвертировалась, пропускаем
                continue

            # Формируем итоговое значение date_prognoz и номера вагона
            try:
                wagon_number_int = int(wagon_number)
                final_date_value = int(f"{date_part:04d}{time_part:05d}")
                updates_to_perform.append((wagon_number_int, final_date_value))
            except (ValueError, TypeError):
                logger.warning(
                    f"Не удалось обработать запись: номер вагона '{wagon_number}' "
                    "не является числом или ошибка в дате."
                )
                continue

        logger.info(f"Всего подготовлено {len(updates_to_perform)} записей для обновления")

        # Пакетное обновление данных
        if updates_to_perform:
            try:
                with conn.cursor() as cursor:
                    update_query = sql.SQL("""
                        UPDATE {table} AS t
                        SET date_prognoz = v.date_prognoz
                        FROM (VALUES %s) AS v (nom_vag, date_prognoz)
                        WHERE t.nom_vag = v.nom_vag;
                    """).format(table=sql.Identifier(*CONFIG["target_table_nmtp"].split('.')))
                    
                    logger.info(f"Начинаем обновление {len(updates_to_perform)} записей в таблице {CONFIG['target_table_nmtp']}...")
                    
                    execute_values(
                        cursor, 
                        update_query, 
                        updates_to_perform, 
                        template=None, 
                        page_size=CONFIG["batch_size"]
                    )
                    
                    logger.info(f"Обновление данных успешно завершено. Обновлено строк: {cursor.rowcount}")
                    
                    return True
                    
            except Exception as e:
                logger.error(f"Ошибка при обновлении данных: {e}", exc_info=True)
                conn.rollback()
                return False
        else:
            logger.warning("Нет данных для обновления")
            return True
            
    except Exception as e:
        logger.error(f"Критическая ошибка при обработке данных: {e}", exc_info=True)
        conn.rollback()
        return False
    finally:
        pass

def main() -> Dict[str, Any]:
    """Основная функция с улучшенной обработкой ошибок и повторными попытками."""
    logger.info(f"Начало обновления прогноза в таблице {CONFIG['target_table_nmtp']}")
    
    result = {"status": "error", "message": "Неизвестная ошибка"}
    
    try:
        json_file = get_latest_json_file()
        if not json_file:
            msg = "Не найден подходящий JSON-файл для обработки"
            logger.error(msg)
            return {"status": "error", "message": msg}
        
        max_attempts = 3
        for attempt in range(1, max_attempts + 1):
            conn = None
            try:
                logger.info(f"Попытка подключения {attempt} из {max_attempts}")
                conn = psycopg2.connect(**CONFIG["db_params"])
                logger.info("Подключение к БД успешно установлено")
                
                if process_and_update_data(conn, json_file):
                    conn.commit()
                    result = {"status": "success", "message": "Данные успешно обновлены"}
                    break
                else:
                    conn.rollback()
                    result = {"status": "error", "message": "Ошибка обработки данных"}
                    if attempt < max_attempts:
                        logger.info("Повторная попытка через 5 секунд...")
                        time.sleep(5)
            except psycopg2.OperationalError as e:
                logger.error(f"Ошибка подключения к БД (попытка {attempt}): {e}")
                if attempt == max_attempts:
                    result = {"status": "error", "message": f"Не удалось подключиться к БД после {max_attempts} попыток"}
                else:
                    time.sleep(5)
            except Exception as e:
                if conn: conn.rollback()
                logger.critical(f"Критическая ошибка: {e}", exc_info=True)
                result = {"status": "error", "message": str(e)}
                break
            finally:
                if conn:
                    conn.close()
                    logger.info("Подключение к БД закрыто")
                
    except Exception as e:
        logger.critical(f"Неожиданная ошибка в main(): {e}", exc_info=True)
        result = {"status": "error", "message": str(e)}
        
    logger.info(f"Завершение работы. Результат: {result['status']}")
    return result

if __name__ == "__main__":
    main()