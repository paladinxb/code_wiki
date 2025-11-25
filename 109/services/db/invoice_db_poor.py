import json
import psycopg2
import logging
from datetime import datetime, timezone

from config_t import CONFIG
from logger import setup_logger

# Настройка логирования
logger = setup_logger('invoice_db_poor')

# Список исходных JSON-файлов для обработки
SOURCE_FILE_PATHS = [
    '/home/esat/services/invoice/new_invoice_results_at.json',
    '/home/esat/services/invoice/new_invoice_results_nmtp.json'
]

# Целевой текстовый файл для обогащения
ACTUAL_INVOICE_LIST_PATH = '/home/esat/services/invoice/actual_invoice_list.txt'

# --- Вспомогательные функции ---

def parse_date(date_str):
    """Преобразование даты из формата DD.MM.YYYY HH:MM:SS в YYYY-MM-DD HH:MM:SS."""
    if not date_str:
        return None
    try:
        day, month, year_time = date_str.replace('-', '.').split('.')
        year, time = year_time.split(' ')
        return f"{year}-{month.zfill(2)}-{day.zfill(2)} {time}"
    except Exception as e:
        logging.error(f"Ошибка при парсинге даты '{date_str}': {e}")
        return None

# --- ИСПРАВЛЕННАЯ ФУНКЦИЯ ДЛЯ РАБОТЫ С ТЕКСТОВЫМ ФАЙЛОМ ---
def update_invoice_list_file(text_file_path, all_invoices):
    """
    Находит совпадения по invoice_name в текстовом файле и добавляет/обновляет invoice_id.
    """
    logging.info(f"Начинаем обновление текстового файла: {text_file_path}")
    
    try:
        invoice_id_map = {
            inv.get('invNumber'): inv.get('invoiceID')
            for inv in all_invoices if inv.get('invNumber') and inv.get('invoiceID')
        }
        
        if not invoice_id_map:
            logging.warning("В исходных JSON-данных нет накладных с именами и ID. Обновление текстового файла пропущено.")
            return

        with open(text_file_path, 'r', encoding='utf-8') as f:
            lines = f.readlines()

        new_lines = []
        updated_count = 0
        update_details = []

        for line in lines:
            stripped_line = line.strip()
            if not stripped_line:
                continue

            parts = stripped_line.split(',')
            invoice_name_from_file = parts[0].strip()
            
            invoice_id_to_add = invoice_id_map.get(invoice_name_from_file)

            if invoice_id_to_add:
                # Если ID найден, приводим строку к 4 столбцам и обновляем/вставляем ID
                
                # Гарантируем, что у нас есть как минимум 4 столбца для работы
                while len(parts) < 4:
                    parts.append('')
                
                # Обрезаем до 4 столбцов на случай, если их было больше из-за старых ошибок
                final_parts = parts[:4]
                
                # Обновляем, только если ID отсутствует или отличается
                if final_parts[3].strip() != invoice_id_to_add:
                    final_parts[3] = invoice_id_to_add
                    updated_count += 1
                    update_details.append(f"{invoice_name_from_file} -> ID {invoice_id_to_add}")
                
                new_lines.append(','.join(final_parts))
            else:
                # Если ID для этой накладной в JSON не найден, оставляем строку как есть
                new_lines.append(stripped_line)
        
        with open(text_file_path, 'w', encoding='utf-8') as f:
            f.write('\n'.join(new_lines))
        
        logging.info(f"Файл {text_file_path} успешно обновлен. Всего модифицировано строк: {updated_count}")
        
        if update_details:
            details_string = "; ".join(update_details)
            logging.info(f"Детали обновления: {details_string}")

    except FileNotFoundError:
        logging.error(f"Целевой текстовый файл {text_file_path} не найден. Обновление невозможно.")
    except Exception as e:
        logging.error(f"Ошибка при обновлении текстового файла {text_file_path}: {e}")


def update_or_insert_invoice_in_db(cursor, invoice_data):
    """Выполняет интеллектуальное обновление или вставку накладной в БД."""
    
    # Этап 1: Обогащение по имени
    cursor.execute(
        """SELECT invoice_id FROM vector_dict.sp_invoice WHERE invoice_name = %s AND invoice_id IS NULL""",
        (invoice_data['invoice_name'],)
    )
    if cursor.fetchone():
        cursor.execute("""
            UPDATE vector_dict.sp_invoice SET invoice_id = %s, invoice_status_code = %s, invoice_status_name = %s, 
            invoice_need_ecp = %s, invoice_last_oper = %s, update_at = %s
            WHERE invoice_name = %s AND invoice_id IS NULL
        """, (
            invoice_data['invoice_id'], invoice_data['invoice_status_code'], invoice_data['invoice_status_name'],
            invoice_data['invoice_need_ecp'], invoice_data['invoice_last_oper'], invoice_data['update_at'],
            invoice_data['invoice_name']
        ))
        logging.info(f"Обогащена запись в БД для накладной {invoice_data['invoice_name']} (ID {invoice_data['invoice_id']})")
        return

    # Этап 2: Обновление по ID
    cursor.execute("SELECT invoice_status_code FROM vector_dict.sp_invoice WHERE invoice_id = %s", (invoice_data['invoice_id'],))
    existing_invoice = cursor.fetchone()
    
    if existing_invoice:
        if existing_invoice[0] != invoice_data['invoice_status_code']:
            cursor.execute("""
                UPDATE vector_dict.sp_invoice SET invoice_name = %s, invoice_status_code = %s, invoice_status_name = %s,
                invoice_need_ecp = %s, invoice_last_oper = %s, update_at = %s
                WHERE invoice_id = %s
            """, (
                invoice_data['invoice_name'], invoice_data['invoice_status_code'], invoice_data['invoice_status_name'],
                invoice_data['invoice_need_ecp'], invoice_data['invoice_last_oper'], invoice_data['update_at'],
                invoice_data['invoice_id']
            ))
            logging.info(f"Обновлен статус в БД для ID {invoice_data['invoice_id']} на {invoice_data['invoice_status_code']}")
        return

    # Этап 3: Вставка
    cursor.execute("""
        INSERT INTO vector_dict.sp_invoice (invoice_id, invoice_name, invoice_status_code, 
        invoice_status_name, invoice_need_ecp, invoice_last_oper, update_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
    """, (
        invoice_data['invoice_id'], invoice_data['invoice_name'], invoice_data['invoice_status_code'],
        invoice_data['invoice_status_name'], invoice_data['invoice_need_ecp'], invoice_data['invoice_last_oper'],
        invoice_data['update_at']
    ))
    logging.info(f"Добавлена новая накладная в БД ID {invoice_data['invoice_id']} ({invoice_data['invoice_name']})")


def process_single_file(file_path):
    """Обрабатывает один JSON-файл: обогащает текстовый файл, пишет в БД, очищает JSON."""
    logging.info(f"--- Начало обработки файла: {file_path} ---")
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            content = f.read()
            if not content.strip():
                logging.info(f"Файл {file_path} пуст. Обработка пропущена.")
                return
            json_data = json.loads(content)
        
    except FileNotFoundError:
        # Это не ошибка, если один из файлов отсутствует, просто пропускаем его
        logging.info(f'Файл {file_path} не найден, пропуск.')
        return
    except json.JSONDecodeError:
        logging.error(f'Ошибка парсинга JSON в файле {file_path}')
        return
    
    all_invoices = []
    
    for record in json_data:
        results = record.get('data', {}).get('results', [])
        for result in results:
            invoices = result.get('invoices', [])
            if invoices:
                all_invoices.extend(invoices)
    
    if not all_invoices:
        logging.warning(f"В файле {file_path} не найдено накладных. Файл будет очищен.")
        try:
            with open(file_path, 'w', encoding='utf-8') as f: f.write("[]")
            logging.info(f"Файл {file_path} успешно очищен.")
        except Exception as e:
            logging.error(f"Ошибка при очистке пустого файла {file_path}: {e}")
        return

    # Шаг 1: Обновить текстовый файл
    update_invoice_list_file(ACTUAL_INVOICE_LIST_PATH, all_invoices)
    
    # Шаг 2: Обработать данные в базе данных
    conn = None
    try:
        conn = psycopg2.connect(**CONFIG["db_params"])
        cursor = conn.cursor()
        
        logging.info(f"Найдено {len(all_invoices)} накладных в файле {file_path}. Начинаем обработку в БД.")
        
        for invoice in all_invoices:
            if not invoice: continue
            
            invoice_data = {
                'invoice_id': int(invoice.get('invoiceID', 0)),
                'invoice_name': invoice.get('invNumber', ''),
                'invoice_status_code': int(invoice.get('invoiceStateID', 0)),
                'invoice_status_name': invoice.get('invoiceState', ''),
                'invoice_need_ecp': int(invoice.get('invNeedForECP', 0)),
                'invoice_last_oper': parse_date(invoice.get('invoiceLastOper')),
                'update_at': datetime.now(timezone.utc)
            }
            if not invoice_data['invoice_id'] or not invoice_data['invoice_name']:
                logging.warning(f"Пропущена неполная запись в БД: {invoice}")
                continue
                
            update_or_insert_invoice_in_db(cursor, invoice_data)
        
        conn.commit()
        logging.info(f"Все накладные из файла {file_path} успешно обработаны в БД.")
        
        # Шаг 3: Очистить исходный JSON-файл
        try:
            with open(file_path, 'w', encoding='utf-8') as f: f.write("[]")
            logging.info(f"Исходный файл {file_path} успешно очищен.")
        except Exception as e:
            logging.error(f"Ошибка при очистке исходного файла {file_path}: {e}")

    except psycopg2.Error as e:
        logging.error(f'Ошибка базы данных при обработке файла {file_path}: {e}')
        if conn: conn.rollback()
    except Exception as e:
        logging.error(f'Непредвиденная ошибка при обработке файла {file_path}: {e}')
        if conn: conn.rollback()
    finally:
        if conn: conn.close()
        logging.info(f"--- Завершение обработки файла: {file_path} ---")

# --- Основная функция ---
def main():
    """Основная функция, запускающая обработку всех файлов по списку."""
    logging.info("================== ЗАПУСК НОВОЙ СЕССИИ ОБРАБОТКИ ==================")
    for file_path in SOURCE_FILE_PATHS:
        process_single_file(file_path)
    logging.info("================== СЕССИЯ ОБРАБОТКИ ЗАВЕРШЕНА ==================")

if __name__ == '__main__':
    main()