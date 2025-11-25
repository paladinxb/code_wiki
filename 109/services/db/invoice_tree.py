import os
import json
import logging
from datetime import datetime
import psycopg2
import pytz
from collections import defaultdict

# Настройка логирования
logging.basicConfig(
    filename='/home/esat/logs/invoice_tree.log',
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s'
)

def main():
    try:
        # Подключение к базе данных
        conn = psycopg2.connect(
            dbname="esat",
            user="vectorinn",
            password="Vect@109",
            host="localhost",
            port="5486"
        )
        cursor = conn.cursor()

        # Пути и настройки
        json_dir = "/home/esat/services/jsontoesatm"
        last_processed_file = "/home/esat/services/db/last_processed.txt"
        moscow_tz = pytz.timezone('Europe/Moscow')

        def get_index_poezd_id(index_poezd):
            """Получаем id_index_poezd по значению index_poezd"""
            try:
                cursor.execute(
                    "SELECT id_index_poezd FROM vector_dict.sp_index_poezd WHERE index_poezd = %s",
                    (index_poezd,)
                )
                result = cursor.fetchone()
                return result[0] if result else None
            except psycopg2.Error as e:
                logging.error(f"Ошибка при получении id_index_poezd: {e}")
                return None

        def get_stan_id(stan_op):
            """Получаем id_stan по stan_code (STAN_OP из JSON)"""
            if not stan_op:
                return None
            try:
                cursor.execute(
                    "SELECT id_stan FROM vector_dict.sp_stan WHERE stan_code = %s",
                    (stan_op,)
                )
                result = cursor.fetchone()
                return result[0] if result else None
            except psycopg2.Error as e:
                logging.error(f"Ошибка при получении id_stan: {e}")
                return None

        def create_new_invoice_record(parent_id, id_index_poezd, wag_count, nom_nak, id_stan=None):
            """Создаем новую запись в sp_invoice"""
            try:
                # Получаем все колонки кроме id_invoice
                cursor.execute("""
                    SELECT column_name FROM information_schema.columns 
                    WHERE table_name = 'sp_invoice' AND table_schema = 'vector_dict'
                    AND column_name != 'id_invoice'
                    ORDER BY ordinal_position
                """)
                columns = [col[0] for col in cursor.fetchall()]
                
                if parent_id:
                    # Копируем данные из родительской записи
                    cursor.execute(f"""
                        SELECT {', '.join(columns)} FROM vector_dict.sp_invoice 
                        WHERE id_invoice = %s
                    """, (parent_id,))
                    result = cursor.fetchone()
                    if result is None:
                        logging.error(f"Родительская запись {parent_id} не найдена")
                        return None
                    values = list(result)
                else:
                    values = [None] * len(columns)
                
                # Обновляем нужные поля
                if 'id_index_poezd' in columns:
                    values[columns.index('id_index_poezd')] = id_index_poezd
                if 'parent_id' in columns:
                    values[columns.index('parent_id')] = parent_id
                if 'wag_count' in columns:
                    values[columns.index('wag_count')] = wag_count
                if 'invoice_name' in columns:
                    values[columns.index('invoice_name')] = nom_nak
                if 'id_stan' in columns:
                    values[columns.index('id_stan')] = id_stan
                if 'update_at' in columns:
                    values[columns.index('update_at')] = datetime.now(moscow_tz)
                
                cursor.execute(
                    f"INSERT INTO vector_dict.sp_invoice ({', '.join(columns)}) VALUES ({', '.join(['%s']*len(columns))}) RETURNING id_invoice",
                    values
                )
                new_id = cursor.fetchone()[0]
                conn.commit()
                return new_id
            except psycopg2.Error as e:
                conn.rollback()
                logging.error(f"Ошибка при создании записи: {e}")
                return None

        def check_invoice_exists(nom_nak):
            """Проверяем существование накладной в системе"""
            try:
                cursor.execute(
                    "SELECT 1 FROM vector_dict.sp_invoice WHERE invoice_name = %s LIMIT 1",
                    (nom_nak,)
                )
                return cursor.fetchone() is not None
            except psycopg2.Error as e:
                logging.error(f"Ошибка при проверке существования накладной: {e}")
                return False

        def calculate_wag_counts(wagons):
            """Считаем количество вагонов с группировкой по накладной, индексу и станции"""
            counts = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
            
            for wagon in wagons:
                try:
                    nom_nak = wagon.get("NOM_NAK")
                    index_poezd = wagon.get("INDEX_POEZD")
                    stan_op = wagon.get("STAN_OP")
                    
                    if not nom_nak or not index_poezd:
                        logging.warning(f"Пропущен вагон с отсутствующими обязательными полями: {wagon}")
                        continue
                        
                    counts[nom_nak][index_poezd][stan_op] += 1
                except Exception as e:
                    logging.error(f"Ошибка при обработке вагона {wagon}: {e}")
                    continue
            
            return counts

        def process_invoice_group(nom_nak, index_poezd, stan_op, wag_count):
            """Обрабатываем группу вагонов с одинаковыми параметрами"""
            try:
                # Получаем id_index_poezd и id_stan
                id_index_poezd = get_index_poezd_id(index_poezd)
                if not id_index_poezd:
                    logging.warning(f"Пропуск накладной {nom_nak}: индекс {index_poezd} не найден")
                    return
                
                id_stan = get_stan_id(stan_op)
                current_time = datetime.now(moscow_tz)

                # 1. Проверяем, есть ли запись с ТАКИМ ЖЕ id_index_poezd и wag_count
                cursor.execute("""
                    SELECT id_invoice, id_stan
                    FROM vector_dict.sp_invoice
                    WHERE invoice_name = %s 
                    AND id_index_poezd = %s 
                    AND wag_count = %s
                    ORDER BY update_at DESC
                    LIMIT 1
                """, (nom_nak, id_index_poezd, wag_count))
                existing_record = cursor.fetchone()

                # 2. Если запись найдена — обновляем только станцию и время
                if existing_record:
                    record_id, existing_id_stan = existing_record
                    if existing_id_stan != id_stan:
                        cursor.execute("""
                            UPDATE vector_dict.sp_invoice
                            SET id_stan = %s, update_at = %s
                            WHERE id_invoice = %s
                        """, (id_stan, current_time, record_id))
                        conn.commit()
                        logging.info(f"Обновлена станция для {nom_nak} (ID: {record_id})")
                    else:
                        cursor.execute("""
                            UPDATE vector_dict.sp_invoice
                            SET update_at = %s
                            WHERE id_invoice = %s
                        """, (current_time, record_id))
                        conn.commit()
                        logging.debug(f"Обновлено время для {nom_nak} (ID: {record_id})")
                    return

                # 3. Если такой записи нет — ищем ПОСЛЕДНЮЮ запись (любую) для этой накладной (она будет родителем)
                cursor.execute("""
                    SELECT id_invoice
                    FROM vector_dict.sp_invoice
                    WHERE invoice_name = %s 
                    ORDER BY update_at DESC
                    LIMIT 1
                """, (nom_nak,))
                last_record = cursor.fetchone()

                parent_id = last_record[0] if last_record else None

                # 4. Если вообще нет записей — создаем базовую (родительскую) с parent_id=NULL
                if not parent_id:
                    logging.info(f"Создаем базовую запись для накладной {nom_nak}")
                    base_id = create_new_invoice_record(None, None, 0, nom_nak)
                    if not base_id:
                        logging.error(f"Не удалось создать базовую запись для накладной {nom_nak}")
                        return
                    parent_id = base_id

                # 5. Создаем новую запись (только если изменился индекс или количество вагонов)
                new_id = create_new_invoice_record(parent_id, id_index_poezd, wag_count, nom_nak, id_stan)
                if new_id:
                    logging.info(f"Создана новая запись для {nom_nak} (ID: {new_id}, родитель: {parent_id}, индекс: {index_poezd}, вагонов: {wag_count})")

            except psycopg2.Error as e:
                conn.rollback()
                logging.error(f"Ошибка базы данных при обработке накладной {nom_nak}: {e}")
            except Exception as e:
                logging.error(f"Неожиданная ошибка при обработке накладной {nom_nak}: {e}")

        # Основная логика обработки файлов
        last_file = ""
        if os.path.exists(last_processed_file):
            with open(last_processed_file, 'r') as f:
                last_file = f.read().strip()

        json_files = [f for f in os.listdir(json_dir) if f.startswith("at_dis_") and f.endswith(".json")]
        if json_files:
            current_file = max(json_files, key=lambda x: os.path.getctime(os.path.join(json_dir, x)))
            if current_file != last_file:
                logging.info(f"Начата обработка файла: {current_file}")
                try:
                    with open(os.path.join(json_dir, current_file), 'r') as f:
                        data = json.load(f)
                        
                        # Проверка структуры JSON
                        if not isinstance(data, dict) or "data" not in data:
                            logging.error(f"Неверная структура JSON: отсутствует ключ 'data' в файле {current_file}")
                            raise ValueError("Отсутствует ключ 'data' в JSON")
                        
                        if "getReferenceSPV4664Response" not in data["data"]:
                            logging.error(f"Неверная структура JSON: отсутствует ключ 'getReferenceSPV4664Response' в файле {current_file}")
                            raise ValueError("Отсутствует ключ 'getReferenceSPV4664Response' в JSON")
                        
                        wagons = data["data"]["getReferenceSPV4664Response"].get("vagons")
                        if wagons is None or not isinstance(wagons, list):
                            logging.error(f"Неверная структура JSON: 'vagons' отсутствует или не является списком в файле {current_file}")
                            raise ValueError("'vagons' отсутствует или не является списком")
                        
                        #logging.debug(f"Количество вагонов в файле {current_file}: {len(wagons)}")
                        
                        wag_counts = calculate_wag_counts(wagons)
                        
                        if not wag_counts:
                            logging.warning("Нет данных для обработки после группировки вагонов")
                            return
                        
                        for nom_nak, index_data in wag_counts.items():
                            if not index_data:
                                logging.warning(f"Нет данных по индексам для накладной {nom_nak}")
                                continue
                                
                            for index_poezd, stan_data in index_data.items():
                                if not stan_data:
                                    logging.warning(f"Нет данных по станциям для накладной {nom_nak} и индекса {index_poezd}")
                                    continue
                                    
                                for stan_op, count in stan_data.items():
                                    try:
                                        process_invoice_group(nom_nak, index_poezd, stan_op, count)
                                    except Exception as e:
                                        logging.error(f"Ошибка при обработке группы {nom_nak}/{index_poezd}/{stan_op}: {e}")
                                        continue
                        
                        # Обновляем файл с последним обработанным файлом
                        with open(last_processed_file, 'w') as f:
                            f.write(current_file)
                        
                        logging.info(f"Обработка завершена. Обработано {len(wag_counts)} накладных.")
                except json.JSONDecodeError as e:
                    logging.error(f"Ошибка декодирования JSON в файле {current_file}: {e}")
                except ValueError as e:
                    logging.error(f"Ошибка валидации JSON в файле {current_file}: {e}")
                except Exception as e:
                    logging.error(f"Ошибка при обработке файла {current_file}: {e}")
            else:
                logging.info("Нет новых файлов для обработки.")
        else:
            logging.info("В директории нет JSON-файлов.")

    except psycopg2.Error as e:
        logging.error(f"Ошибка базы данных: {e}")
    except Exception as e:
        logging.error(f"Критическая ошибка: {e}")
    finally:
        if conn:
            conn.close()

if __name__ == "__main__":
    main()