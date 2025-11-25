import os
import requests
import json
from logger import setup_logger 

# --- Конфигурация ---
logger = setup_logger('invoice_db_watcher')

# Файл со списком накладных, за которым следим
TEXT_FILE_TO_MONITOR = '/home/esat/services/invoice/actual_invoice_list.txt'

# Папка, где хранятся уже полученные "богатые" накладные
STORAGE_DIRECTORY = '/home/esat/services/invoice_storage'

# Словарь для сопоставления источника и URL API
API_ENDPOINTS = {
    'at_disloc': 'http://localhost:50070/soap/invoice/idsearch',
    'nmtp_disloc': 'http://localhost:50070/soap/invoice/idsearch-nmtp'
}

# Шаблон имени файла в папке storage. ДОЛЖЕН СООТВЕТСТВОВАТЬ API!
FILENAME_TEMPLATE = "{invoice_id}.json" 

# --- ОСНОВНАЯ ЛОГИКА ---

def send_request_for_id(invoice_id, endpoint_url):
    """Отправляет POST-запрос на API для получения данных по ID."""
    payload = {'invoice_id': invoice_id}
    try:
        logger.info(f"Отправка запроса для ID: {invoice_id} на эндпоинт: {endpoint_url}")
        response = requests.post(endpoint_url, json=payload, timeout=20)
        
        if 200 <= response.status_code < 300:
            logger.info(f"Успешный запрос для ID: {invoice_id}. Статус: {response.status_code}")
            return True
        else:
            logger.error(f"Ошибка запроса для ID: {invoice_id}. Статус: {response.status_code}, Ответ: {response.text[:200]}")
            return False
            
    except requests.RequestException as e:
        logger.error(f"Критическая ошибка сети при запросе для ID {invoice_id}: {e}")
        return False

def main():
    """
    Выполняет один цикл проверки: 
    1. Читает актуальный список накладных.
    2. Проверяет наличие соответствующих файлов в хранилище.
    3. Запрашивает недостающие.
    """
    logger.info("================== Запуск CRON-сессии проверки недостающих накладных ==================")
    
    if not os.path.exists(STORAGE_DIRECTORY):
        logger.warning(f"Директория {STORAGE_DIRECTORY} не найдена. Создаем...")
        os.makedirs(STORAGE_DIRECTORY)

    try:
        with open(TEXT_FILE_TO_MONITOR, 'r', encoding='utf-8') as f:
            lines = f.readlines()
    except FileNotFoundError:
        logger.error(f"Файл {TEXT_FILE_TO_MONITOR} не найден. Сессия завершена.")
        return

    requests_made_this_session = 0

    # Обрабатываем каждую строку из файла
    for line in lines:
        line = line.strip()
        if not line:
            continue
            
        try:
            # ИСПРАВЛЕННАЯ ЛОГИКА ПАРСИНГА
            parts = [p.strip() for p in line.split(',')]
            
            # Минимально в строке должно быть 3 части (имя, дата, источник)
            if len(parts) < 3:
                continue

            # ID - это всегда последний элемент. Источник - третий.
            invoice_name = parts[0]
            source = parts[2]
            invoice_id = parts[-1] # Берем последний элемент списка

            # Проверяем, что извлекли валидные данные
            if not (invoice_name and source and invoice_id.isdigit()):
                continue # Если имя, источник или ID некорректны - пропускаем строку

            # Формируем ожидаемое имя файла на основе ID
            expected_filename = FILENAME_TEMPLATE.format(invoice_id=invoice_id)
            expected_filepath = os.path.join(STORAGE_DIRECTORY, expected_filename)
            
            # ГЛАВНАЯ ПРОВЕРКА: Если файла нет, нужно его запросить
            if not os.path.exists(expected_filepath):
                endpoint_to_use = API_ENDPOINTS.get(source)
                
                if not endpoint_to_use:
                    logger.warning(f"Неизвестный источник '{source}' для накладной {invoice_name} (ID: {invoice_id}). Строка пропущена.")
                    continue

                logger.info(f"Накладная '{invoice_name}' (ID: {invoice_id}) отсутствует в хранилище. Инициируем запрос.")
                
                if send_request_for_id(invoice_id, endpoint_to_use):
                    requests_made_this_session += 1
            
        except Exception as e:
            logger.error(f"Не удалось обработать строку '{line}': {e}", exc_info=True)
            
    logger.info(f"--- Сессия проверки завершена. Новых запросов отправлено: {requests_made_this_session} ---")


# --- ТОЧКА ВХОДА ---
if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        logger.critical(f"================== КРИТИЧЕСКАЯ НЕПЕРЕХВАЧЕННАЯ ОШИБКА В СКРИПТЕ: {e} ==================", exc_info=True)