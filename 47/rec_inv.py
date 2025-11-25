import psycopg2
import psycopg2.extras
import pandas as pd
import json
import logging
import os
import time

# Настройка логирования
log_folder = os.path.join(os.path.dirname(__file__), 'logs')
os.makedirs(log_folder, exist_ok=True)
logging.basicConfig(
    filename=os.path.join(log_folder, 'rec_inv.log'),
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    encoding='utf-8'
)

def connect_to_db():
    try:
        connection = psycopg2.connect(
            host="192.168.31.59",
            port="5486",
            database="esat",
            user="migrel",
            password="gasq1pbw",
            connect_timeout=30
        )
        logging.info("Успешное подключение к базе данных.")
        return connection
    except Exception as e:
        logging.error("Ошибка подключения к базе данных: %s", e)
        return None

#Определение и загрузка правил, действующих при записи паспорта вагона. В правилах может быть указан запрет на перезапись ячеек, правила по изменению сегмента в связи с изменением другого сегмента и т.д.
def load_rules_from_file(file_path="rules_rec.json"):
    try:
        with open(file_path, "r", encoding="utf-8") as file:
            rules = json.load(file)
        logging.info("Правила успешно загружены из файла %s.", file_path)
        return rules
    except Exception as e:
        logging.error("Ошибка при загрузке правил: %s", e)
        return None

#Применение правил при записи. Необходимо сверяться с правилами на 59 для поддержания их в актаульном состоянии.
def apply_rules(rules, current_value, new_value):
    segments = list(str(current_value).zfill(150))
    new_segments = list(str(new_value).zfill(150))

    for rule in rules.get("segment_restrictions", []):
        segment_index = rule["segment"] - 1
        if rule["action"] == "no_overwrite":
            if segments[segment_index] != "0" and new_segments[segment_index] != segments[segment_index]:
                raise ValueError(
                    f"Запрещено перезаписывать сегмент {rule['segment']}. "
                    f"Текущее значение: {segments[segment_index]}, "
                    f"Новое значение: {new_segments[segment_index]}."
                )
    return int("".join(new_segments))

#Создаем в сегменты 40-42 собственника, в сегменты 43-45 арендатора. Записывается с последнего сегмента влево.
def generate_segmented_number(owner, tenant, current_value, rules):
    # Преобразуем текущее значение в список символов
    segments = list(str(current_value))
    # Гарантируем минимальную длину 47 символов
    while len(segments) < 47:
        segments.append('0')

    def write_segment(value, start_position, length):
        if value is not None:
            # Проверяем текущее значение сегментов
            current_segment = ''.join(segments[start_position - 1:start_position - 1 + length])
            # Если value = 0 и в сегментах уже есть ненулевые значения, пропускаем перезапись
            if int(value) == 0 and any(char != '0' for char in current_segment):
                return  # Не перезаписываем
            # Перезаписываем сегменты, если value не None
            value_str = str(value).zfill(length)
            for i in range(length):
                segments[start_position - 1 + i] = value_str[i]

    if owner is not None:
        write_segment(owner, 42, 3)
        logging.debug("Записано значение owner=%s в сегменты 42-44", owner)
    
    if tenant is not None:
        write_segment(tenant, 45, 3)
        logging.debug("Записано значение tenant=%s в сегменты 45-47", tenant)

    segments[0] = '1'
    segments[-1] = '1'
    
    # Преобразуем список обратно в число и передаем в apply_rules
    return apply_rules(rules, current_value, int("".join(segments)))

#Загружаем информацию из d_data, куда будут вставляться новые значения в 40-42,, 43-45
def fetch_existing_values(cursor, vag_ids, table_index):
    """Загружаем существующие numeric_value для списка vag_id."""
    table_name = f"vector.d_data_{table_index}"
    query = f"""
        SELECT vag_id, numeric_value 
        FROM {table_name}
        WHERE vag_id = ANY(%s);
    """
    cursor.execute(query, (vag_ids,))
    return {row[0]: int(row[1]) for row in cursor.fetchall()}

#Втсавляем значения из t_data в d_data.
def process_and_insert_data(connection, rules_file="rules.json", log_dir="logs", batch_size=1000):
    try:
        cursor = connection.cursor()

        rules = load_rules_from_file(rules_file)
        if rules is None:
            logging.error("Не удалось загрузить правила. Завершение работы.")
            return

        query = """
        SELECT 
            wagon_number, 
            owner, 
            tenant
        FROM vector.t_data;
        """
        cursor.execute(query)
        rows = cursor.fetchall()

        if not rows:
            logging.warning("Таблица vector.t_data пуста.")
            return

        df = pd.DataFrame(
            rows,
            columns=["wagon_number", "owner", "tenant"]
        )
        df["wagon_number"] = pd.to_numeric(df["wagon_number"], errors="coerce")
        df = df.dropna(subset=["wagon_number"])
        df["wagon_number"] = df["wagon_number"].astype(int)

        wagon_count = 0
        insert_count = 0
        update_count = 0
        skipped_count = 0

        df["vag_id"] = df["wagon_number"] - 50000000 + 1
        df["table_index"] = (df["vag_id"] - 1) // 1000000 + 1

        for table_index, group in df.groupby("table_index"):
            table_name = f"vector.d_data_{table_index}"
            logging.info("Обработка таблицы %s", table_name)

            for batch_start in range(0, len(group), batch_size):
                batch = group.iloc[batch_start:batch_start + batch_size]
                vag_ids = []
                insert_values = []
                update_values = []

                start_time = time.time()

                for _, row in batch.iterrows():
                    # Пропускаем строку, если owner и tenant оба NULL
                    if pd.notnull(row["owner"]) or pd.notnull(row["tenant"]):
                        vag_ids.append(row["vag_id"])
                    else:
                        skipped_count += 1
                        logging.debug("Пропущена строка для vag_id=%s: owner и tenant равны NULL", row["vag_id"])
                        continue

                    wagon_count += 1
                    if wagon_count % 1000 == 0:
                        logging.info("Обработано %d вагонов", wagon_count)

                if not vag_ids:
                    logging.info("Пакет из %d строк для таблицы %s пропущен, так как все строки имеют owner и tenant = NULL", len(batch), table_name)
                    continue

                existing_values = fetch_existing_values(cursor, vag_ids, table_index)

                for _, row in batch.iterrows():
                    if not (pd.notnull(row["owner"]) or pd.notnull(row["tenant"])):
                        continue  # Пропущено выше, но для надежности

                    vag_id = row["vag_id"]
                    current_value = existing_values.get(vag_id, int("0" * 150))

                    updated_number = generate_segmented_number(
                        int(row["owner"]) if pd.notnull(row["owner"]) else None,
                        int(row["tenant"]) if pd.notnull(row["tenant"]) else None,
                        current_value,
                        rules
                    )

                    if vag_id not in existing_values:
                        insert_values.append((vag_id, updated_number))
                    else:
                        update_values.append((updated_number, vag_id))

                if insert_values:
                    insert_query = f"""
                        INSERT INTO {table_name} (vag_id, numeric_value)
                        VALUES %s;
                    """
                    psycopg2.extras.execute_values(cursor, insert_query, insert_values)
                    insert_count += len(insert_values)
                    logging.info("Вставлено %d записей в таблицу %s", len(insert_values), table_name)

                if update_values:
                    update_query = f"""
                        UPDATE {table_name}
                        SET numeric_value = data.numeric_value
                        FROM (VALUES %s) AS data (numeric_value, vag_id)
                        WHERE {table_name}.vag_id = data.vag_id;
                    """
                    psycopg2.extras.execute_values(cursor, update_query, update_values)
                    update_count += len(update_values)
                    logging.info("Обновлено %d записей в таблицу %s", len(update_values), table_name)

                elapsed_time = time.time() - start_time
                logging.info("Обработан пакет из %d строк (пропущено %d) для таблицы %s за %.2f секунд", 
                            len(batch), len(batch) - len(vag_ids), table_name, elapsed_time)

        connection.commit()
        logging.info("Обработка завершена. Обработано вагонов: %d, вставлено записей: %d, обновлено записей: %d, пропущено строк: %d",
                    wagon_count, insert_count, update_count, skipped_count)
        print(f"Обработка завершена. Обработано вагонов: {wagon_count}, вставлено записей: {insert_count}, обновлено записей: {update_count}, пропущено строк: {skipped_count}")

    except KeyboardInterrupt:
        logging.warning("Обработка прервана пользователем. Выполняется откат транзакции.")
        if connection:
            connection.rollback()
        logging.info("Обработано вагонов до прерывания: %d, вставлено записей: %d, обновлено записей: %d, пропущено строк: %d",
                    wagon_count, insert_count, update_count, skipped_count)
        print(f"Обработка прервана. Обработано вагонов: {wagon_count}, вставлено записей: {insert_count}, обновлено записей: {update_count}, пропущено строк: {skipped_count}")
    except Exception as e:
        logging.error("Ошибка при обработке и вставке данных: %s", e)
        if connection:
            connection.rollback()
    finally:
        if cursor:
            cursor.close()

if __name__ == "__main__":
    conn = connect_to_db()
    if conn:
        process_and_insert_data(conn, rules_file="rules.json", log_dir="logs", batch_size=1000)
        conn.close()