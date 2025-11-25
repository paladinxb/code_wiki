import json
import psycopg2
import logging
import os
import time
from datetime import datetime, timedelta
from pathlib import Path

# Путь к папке с JSON файлами
folder_path = "D:/49/processed"

# Настройка логирования
log_folder = os.path.join(os.path.dirname(__file__), 'logs')
os.makedirs(log_folder, exist_ok=True)
logging.basicConfig(
    filename=os.path.join(log_folder, 'vect_inv.log'),
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    encoding='utf-8'
)

def connect_to_db(retries=3, delay=5):
    attempt = 0
    while attempt < retries:
        try:
            connection = psycopg2.connect(
                host="192.168.31.59",
                port="5486",
                database="esat",
                user="migrel",
                password="gasq1pbw",
                connect_timeout=10
            )
            connection.autocommit = False
            logging.info("Successful connection")
            print("Успешное подключение к базе данных для обновления t_data")
            return connection
        except Exception as error:
            logging.error("Can't connect: %s", error)
            print("Не удалось подключиться к базе данных для обновления t_data: %s" % error)
            attempt += 1
            if attempt < retries:
                logging.info("Retrying connection in %d sec...", delay)
                print("Повторная попытка подключения через %d секунд..." % delay)
                time.sleep(delay)
            else:
                logging.error("All attempts to connect to the DB have been exhausted.")
                print("Все попытки подключения к БД для обновления t_data исчерпаны.")
                return None

def fetch_existing_wagons(cursor, wagon_numbers):
    """Получение существующих wagon_number из vector.t_data."""
    query = """
        SELECT wagon_number
        FROM vector.t_data
        WHERE wagon_number = ANY(%s);
    """
    cursor.execute(query, (wagon_numbers,))
    return {row[0] for row in cursor.fetchall()}

def main():
    try:
        # Текущее время и начало текущего часа
        current_time = datetime.now()
        start_of_hour = current_time.replace(minute=0, second=0, microsecond=0)
        end_of_hour = start_of_hour + timedelta(hours=1)

        # Получение списка JSON файлов, созданных за последний час
        print(f"Начало фильтрации файлов: {datetime.now()}")
        logging.info(f"Начало фильтрации файлов: {datetime.now()}")
        files = []
        for f in Path(folder_path).glob('*.json'):
            file_creation_time = datetime.fromtimestamp(f.stat().st_ctime)
            logging.debug(f"Проверка файла {f.name}: время создания {file_creation_time}")
            if start_of_hour <= file_creation_time < end_of_hour:
                files.append(f.name)
        print(f"Конец фильтрации файлов: {datetime.now()}, найдено {len(files)} файлов")
        logging.info(f"Конец фильтрации файлов: {datetime.now()}, найдено {len(files)} файлов")

        if not files:
            raise FileNotFoundError("В папке нет JSON файлов, созданных за последний час")

        # Подключение к базе данных
        conn = connect_to_db()
        if conn is None:
            raise Exception("Не удалось подключиться к базе данных после нескольких попыток.")

        cursor = conn.cursor()

        # Обработка каждого файла
        recorded_count = 0
        skipped_count = 0
        skipped_wagons = []

        for file in files:
            json_file_path = os.path.join(folder_path, file)
            logging.info(f"Обработка файла {file} начата")
            print(f"Обработка файла {file} начата")

            try:
                with open(json_file_path, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                    cars = data.get('parsed_response', {}).get('getInvoiceReply', {}).get('invCar', [])
                    logging.debug(f"Извлечено {len(cars)} вагонов из файла {file}")
            except Exception as e:
                logging.error(f"Ошибка при чтении или парсинге JSON файла {file}: {e}")
                print(f"Ошибка при чтении JSON: {e}")
                continue

            print(f"Количество найденных invCar: {len(cars)}")
            logging.info(f"Количество найденных invCar: {len(cars)}")
            if cars:
                print(f"Пример первого invCar: {cars[0]}")
                logging.info(f"Пример первого invCar: {cars[0]}")

            # Получение соответствий из справочников
            owner_okpos = [str(int(car.get('carOwnerOKPO'))) for car in cars if car.get('carOwnerOKPO')]
            if owner_okpos:
                try:
                    logging.debug(f"owner_okpos перед запросом: {owner_okpos}")
                    cursor.execute("SELECT id_owner, CAST(okpo_owner AS text) AS okpo_owner FROM vector.sp_owner WHERE CAST(okpo_owner AS text) = ANY(%s::text[])", (owner_okpos,))
                    owner_mapping = {row[1]: row[0] for row in cursor.fetchall()}
                    logging.debug(f"owner_mapping: {owner_mapping}")
                except Exception as e:
                    logging.error(f"Ошибка при выполнении запроса к vector.sp_owner: {e}")
                    owner_mapping = {}
            else:
                owner_mapping = {}
                print("owner_okpos пустой")
                logging.info("owner_okpos пустой")

            tenant_okpos = []
            for car in cars:
                okpo = car.get('carTenantOKPO')
                if okpo:
                    try:
                        normalized_okpo = str(int(okpo))
                        tenant_okpos.append(normalized_okpo)
                        logging.debug(f"Извлеченный carTenantOKPO: {okpo}, нормализованный: {normalized_okpo}")
                    except ValueError:
                        logging.warning(f"Некорректное значение OKPO в JSON для tenant: {okpo}")
                        continue
            if tenant_okpos:
                try:
                    logging.debug(f"tenant_okpos перед запросом: {tenant_okpos}")
                    cursor.execute("SELECT id_tenant, CAST(okpo_tenant AS text) AS okpo_tenant FROM vector.sp_tenant WHERE CAST(okpo_tenant AS text) = ANY(%s::text[])", (tenant_okpos,))
                    tenant_mapping = {row[1]: row[0] for row in cursor.fetchall()}
                    logging.debug(f"tenant_mapping: {tenant_mapping}")
                except Exception as e:
                    logging.error(f"Ошибка при выполнении запроса к vector.sp_tenant: {e}")
                    tenant_mapping = {}
            else:
                tenant_mapping = {}
                print("tenant_okpos пустой")
                logging.info("tenant_okpos пустой")

            # Формирование данных для записи
            values = []
            missing_data = []
            wagon_numbers = [car.get('carNumber') for car in cars if car.get('carNumber')]

            # Проверка существующих вагонов в vector.t_data
            existing_wagons = fetch_existing_wagons(cursor, wagon_numbers) if wagon_numbers else set()

            for car in cars:
                wagon_number = car.get('carNumber')
                car_owner_okpo = car.get('carOwnerOKPO')
                car_tenant_okpo = car.get('carTenantOKPO')

                # Пропускаем, если wagon_number отсутствует или его нет в vector.t_data
                if not wagon_number:
                    logging.warning(f"Пропущена запись с wagon_number=None: carOwnerOKPO={car_owner_okpo}, carTenantOKPO={car_tenant_okpo}")
                    skipped_count += 1
                    skipped_wagons.append(f"None (carOwnerOKPO={car_owner_okpo}, carTenantOKPO={car_tenant_okpo})")
                    continue
                if wagon_number not in existing_wagons:
                    logging.warning(f"Пропущен вагон с wagon_number={wagon_number}: отсутствует в vector.t_data")
                    skipped_count += 1
                    skipped_wagons.append(wagon_number)
                    continue

                normalized_owner_okpo = str(int(car_owner_okpo)) if car_owner_okpo else None
                normalized_tenant_okpo = str(int(car_tenant_okpo)) if car_tenant_okpo else None

                owner_id = owner_mapping.get(normalized_owner_okpo, 0) if normalized_owner_okpo else 0
                tenant_id = tenant_mapping.get(normalized_tenant_okpo, 0) if normalized_tenant_okpo else 0

                if car_owner_okpo and normalized_owner_okpo not in owner_mapping:
                    missing_data.append(f"Нет в vector.sp_owner: {car_owner_okpo}")
                if car_tenant_okpo and normalized_tenant_okpo not in tenant_mapping:
                    missing_data.append(f"Нет в vector.sp_tenant: {car_tenant_okpo}")

                values.append((wagon_number, str(owner_id), str(tenant_id)))

            if missing_data:
                print("Отсутствующие значения в справочниках:")
                print("\n".join(missing_data))
                logging.warning("Отсутствующие значения в справочниках: %s", ", ".join(missing_data))

            print(f"Сформированные значения для вставки: {values}")
            logging.info(f"Сформированные значения для вставки: {values}")

            # Вставка или обновление записей с помощью ON CONFLICT
            if values:
                try:
                    cursor.executemany(
                        """
                        INSERT INTO vector.t_data (wagon_number, owner, tenant)
                        VALUES (%s, %s, %s)
                        ON CONFLICT (wagon_number)
                        DO UPDATE SET owner = EXCLUDED.owner, tenant = EXCLUDED.tenant
                        """,
                        values
                    )
                    recorded_count += len(values)
                    conn.commit()
                    print(f"Данные успешно обработаны: вставлено или обновлено {len(values)} записей в таблицу vector.t_data.")
                    logging.info(f"Данные успешно обработаны: вставлено или обновлено {len(values)} записей в таблицу vector.t_data.")
                except Exception as e:
                    logging.error(f"Ошибка при вставке/обновлении данных: {e}")
                    conn.rollback()
            else:
                print("Нет данных для обработки.")
                logging.info("Нет данных для обработки.")

            logging.info(f"Обработка файла {file} завершена")
            print(f"Обработка файла {file} завершена")

        # Итоговая статистика
        print(f"Обработка завершена. Записано вагонов: {recorded_count}, пропущено вагонов: {skipped_count}")
        logging.info(f"Обработка завершена. Записано вагонов: {recorded_count}, пропущено вагонов: {skipped_count}")
        if skipped_wagons:
            print(f"Пропущенные вагоны: {', '.join(skipped_wagons)}")
            logging.info(f"Пропущенные вагоны: {', '.join(skipped_wagons)}")

    except Exception as e:
        print("Произошла ошибка:", e)
        logging.error(f"Произошла ошибка: {e}")
        if 'conn' in locals() and conn:
            conn.rollback()
    finally:
        if 'conn' in locals() and conn:
            conn.close()
            print("Соединение с базой данных закрыто.")
            logging.info("Соединение с базой данных закрыто.")

if __name__ == '__main__':
    main()