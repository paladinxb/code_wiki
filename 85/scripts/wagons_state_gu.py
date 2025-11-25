import os
import json
import sys
import logging
from datetime import datetime
from logging.handlers import TimedRotatingFileHandler

# --- КОНФИГУРАЦИЯ ---
BASE_DIR = "/opt/myserver/services"
SCRIPTS_DIR = "/opt/myserver/scripts"

# Входные файлы
STATE_UP_PATH = os.path.join(BASE_DIR, "wagons_state_up.json")
GU2_DATA_PATH = os.path.join(BASE_DIR, "wagons_gu2.json")

# Ключевой файл: и входной (для старых данных), и выходной
FINAL_STATE_PATH = os.path.join(BASE_DIR, "wagons_state_full.json")

# Логирование
LOG_FILE = os.path.join(SCRIPTS_DIR, "logs/wagons_state_gu.log")

def setup_logging():
    """Настройка логирования для скрипта."""
    logger = logging.getLogger(__name__)
    logger.setLevel(logging.INFO)
    if logger.hasHandlers():
        logger.handlers.clear()
        
    handler = TimedRotatingFileHandler(LOG_FILE, when="midnight", backupCount=3, encoding='utf-8')
    formatter = logging.Formatter('%(asctime)s - %(levelname)s - [%(funcName)s] - %(message)s')
    handler.setFormatter(formatter)
    
    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setFormatter(formatter)
    
    logger.addHandler(handler)
    logger.addHandler(console_handler)
    return logger

logger = setup_logging()

def load_json_file(file_path, default_value=None):
    """Безопасная загрузка JSON файла."""
    if not os.path.exists(file_path):
        logger.warning(f"Файл не найден: {file_path}. Используется значение по умолчанию.")
        return default_value
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except (json.JSONDecodeError, IOError) as e:
        logger.error(f"Не удалось прочитать или декодировать JSON из {file_path}: {e}")
        return default_value

def merge_final_state():
    """
    Основная функция: обновляет wagons_state_full.json с проверкой дат и сохранением структуры.
    """
    logger.info("--- Запуск stateful-обновления с проверкой дат ---")

    # 1. Загрузка данных
    state_up_data = load_json_file(STATE_UP_PATH, {"wagons": []})
    if not state_up_data or "wagons" not in state_up_data:
        logger.error("Основной файл wagons_state_up.json не найден или поврежден. Обработка прекращена.")
        sys.exit(1)

    previous_full_state = load_json_file(FINAL_STATE_PATH, {"wagons": []})
    new_gu2_list = load_json_file(GU2_DATA_PATH, [])
    
    # 2. Подготовка данных для слияния
    previous_full_map = {str(w.get('wag_number')): w for w in previous_full_state.get('wagons', [])}
    new_gu_map = {str(w.get('carNumber')): w for w in new_gu2_list if w.get('carNumber')}

    # 2.1. СОЗДАНИЕ ШАБЛОНА: Собираем все возможные ключи из файла ГУ-2
    master_gu2_keys = set()
    for item in new_gu2_list:
        master_gu2_keys.update(item.keys())
    master_gu2_keys.discard('carNumber') # Удаляем дублирующийся ключ

    logger.info(f"Актуальный список: {len(state_up_data['wagons'])} вагонов.")
    logger.info(f"Загружено {len(previous_full_map)} записей из предыдущего состояния.")
    logger.info(f"Загружено {len(new_gu_map)} новых записей из ГУ-2.")
    logger.info(f"Шаблон полей ГУ-2 содержит ключи: {master_gu2_keys or 'пусто'}")

    final_wagons_list = []
    update_count = 0
    skip_count = 0
    
    # 3. Основной цикл слияния с логикой
    for wagon_base_info in state_up_data["wagons"]:
        wagon_number = str(wagon_base_info.get("wag_number"))
        if not wagon_number: continue

        previous_data = previous_full_map.get(wagon_number, {})
        new_gu_data = new_gu_map.get(wagon_number)

        # Сначала объединяем старые данные с новыми базовыми
        merged_wagon = {**previous_data, **wagon_base_info}
        
        # --- КЛЮЧЕВАЯ ЛОГИКА ПРОВЕРКИ ДАТ ---
        should_apply_new_gu = False
        if new_gu_data:
            try:
                # Извлекаем и парсим даты
                filed_date_str = merged_wagon.get("pps_filed_date")
                gu_date_str = new_gu_data.get("crgDateCreate")

                if filed_date_str and gu_date_str:
                    # Дата подачи в ISO формате, отбрасываем таймзону для сравнения
                    filed_date = datetime.fromisoformat(filed_date_str.split('+')[0])
                    # Дата из ГУ-2 в кастомном формате
                    gu_date = datetime.strptime(gu_date_str, '%d.%m.%Y %H:%M:%S')

                    if gu_date > filed_date:
                        should_apply_new_gu = True
                    else:
                        logger.warning(f"Вагон {wagon_number}: Данные ГУ-2 ({gu_date}) не новее даты подачи ({filed_date}). Обновление пропущено.")
                        skip_count += 1
                else:
                    # Если одной из дат нет, применяем обновление по умолчанию
                    should_apply_new_gu = True

            except (ValueError, TypeError) as e:
                logger.error(f"Вагон {wagon_number}: Ошибка сравнения дат ('{filed_date_str}', '{gu_date_str}'). Ошибка: {e}. Применяем обновление по умолчанию.")
                should_apply_new_gu = True # В случае ошибки парсинга, лучше применить, чем потерять данные

        if should_apply_new_gu:
            merged_wagon.update(new_gu_data)
            if new_gu_data: # Считаем только реальные обновления
              update_count += 1
        
        # --- ГАРАНТИРУЕМ НАЛИЧИЕ ВСЕХ ПОЛЕЙ ---
        # Для каждого вагона проверяем, есть ли у него все поля из шаблона ГУ-2
        for key in master_gu2_keys:
            merged_wagon.setdefault(key, None) # Устанавливает ключ в None, только если его нет

        final_wagons_list.append(merged_wagon)

    logger.info(f"Обновлена информация по ГУ-2 для {update_count} вагонов.")
    if skip_count > 0:
      logger.info(f"Пропущено {skip_count} обновлений ГУ-2 из-за устаревшей даты.")

    # 4. Безопасная "атомарная" запись результата
    output_data = {
        "update_token": state_up_data.get("update_token"),
        "wagons": final_wagons_list
    }
    
    temp_file_path = FINAL_STATE_PATH + '.tmp'
    try:
        with open(temp_file_path, 'w', encoding='utf-8') as f:
            json.dump(output_data, f, ensure_ascii=False, indent=4)
        os.rename(temp_file_path, FINAL_STATE_PATH)
        logger.info(f"Файл {FINAL_STATE_PATH} успешно обновлен. Итого записей: {len(final_wagons_list)}.")
    except Exception as e:
        logger.critical(f"Критическая ошибка при записи итогового файла: {e}")
        if os.path.exists(temp_file_path):
            os.remove(temp_file_path)
        sys.exit(1)

if __name__ == "__main__":
    merge_final_state()