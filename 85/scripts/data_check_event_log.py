import json
import os # <-- ВОТ ЭТО ИСПРАВЛЕНИЕ
from datetime import datetime

# --- УКАЖИТЕ ПУТИ К ВАШИМ ФАЙЛАМ ---
# Основной файл со списком вагонов, с которым сравниваем
WAGONS_NEW_PATH = '/opt/myserver/services/wagons_new.json'

# Файл с логом событий для сравнения
EVENT_LOG_PATH = '/opt/myserver/services/reports/events_log.json' # Укажите правильный путь, если он другой

def load_json_file(file_path):
    """
    Безопасно загружает данные из стандартного JSON-файла.
    Предполагается, что это массив объектов.
    """
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            content = f.read().strip()
            if not content:
                print(f"ПРЕДУПРЕЖДЕНИЕ: Файл {file_path} пуст.")
                return []
            return json.loads(content)
    except FileNotFoundError:
        print(f"ОШИБКА: Файл не найден: {file_path}")
        return None
    except json.JSONDecodeError:
        print(f"ОШИБКА: Не удалось прочитать JSON-файл: {file_path}. Возможно, он поврежден.")
        return None
    except Exception as e:
        print(f"КРИТИЧЕСКАЯ ОШИБКА при чтении файла {file_path}: {e}")
        return None

print("--- ЗАПУСК ДИАГНОСТИКИ: Сравнение wagons_new.json и events_log.json ---")

# 1. Загружаем основной список вагонов из wagons_new.json
wagons_new_list = load_json_file(WAGONS_NEW_PATH)
if wagons_new_list is None:
    base_wagon_numbers = set()
else:
    # Извлекаем ID вагонов
    base_wagon_numbers = {str(w.get('id')) for w in wagons_new_list if w.get('id')}
    print(f"\n[1] Из {os.path.basename(WAGONS_NEW_PATH)} загружено {len(base_wagon_numbers)} уникальных номеров вагонов.")
    if base_wagon_numbers:
        print(f"    Примеры: {list(base_wagon_numbers)[:3]}")

# 2. Загружаем данные из лога событий event_log.json
event_log_list = load_json_file(EVENT_LOG_PATH)
if event_log_list is None:
    event_wagon_numbers = set()
    event_data_map = {}
else:
    # --- Адаптация под структуру event_log ---
    # Мы теперь точно знаем, что ключ - 'wagon_number'
    
    event_data_map = {} # Словарь для хранения всех событий по каждому вагону
    for entry in event_log_list:
        wagon_num = str(entry.get('wagon_number'))
        
        if wagon_num:
            if wagon_num not in event_data_map:
                event_data_map[wagon_num] = []
            event_data_map[wagon_num].append(entry)

    event_wagon_numbers = set(event_data_map.keys())
    print(f"\n[2] Из {os.path.basename(EVENT_LOG_PATH)} загружено {len(event_wagon_numbers)} уникальных номеров вагонов.")
    if event_wagon_numbers:
        print(f"    Примеры: {list(event_wagon_numbers)[:3]}")

# 3. Ищем пересечения
print("\n--- АНАЛИЗ ПЕРЕСЕЧЕНИЙ ---")
if base_wagon_numbers and event_wagon_numbers:
    matching_wagons = base_wagon_numbers.intersection(event_wagon_numbers)
    print(f"[!] Найдено совпадений между {os.path.basename(WAGONS_NEW_PATH)} и {os.path.basename(EVENT_LOG_PATH)}: {len(matching_wagons)} шт.")
    if matching_wagons:
        print(f"    Примеры совпадающих вагонов: {list(matching_wagons)[:3]}")
else:
    print("[!] Не удалось найти совпадения (один из источников пуст или не удалось прочитать).")

# 4. Проверяем события у совпадающих вагонов
print("\n--- АНАЛИЗ СОБЫТИЙ У СОВПАДАЮЩИХ ВАГОНОВ ---")
if 'matching_wagons' in locals() and matching_wagons:
    checked_count = 0
    # Пройдемся по первым 5 совпавшим вагонам для примера
    for wagon_num in list(matching_wagons)[:5]:
        events = event_data_map.get(wagon_num, [])
        # Теперь мы точно знаем, что поле называется 'event_type'
        event_names = [event.get('event_type', 'event_type_не_найдено') for event in events]
        print(f"  - Вагон {wagon_num}: Найдено событий: {len(events)}. Типы событий: {', '.join(event_names) if event_names else 'нет событий'}")
        checked_count += 1
    
    if len(matching_wagons) > checked_count:
        print(f"    ... и еще {len(matching_wagons) - checked_count} совпавших вагонов.")
else:
    print("Нет совпадающих вагонов для анализа событий.")

print("\n--- ДИАГНОСТИКА ЗАВЕРШЕНА ---")