import json
from datetime import datetime

# --- УКАЖИТЕ ПУТИ К ВАШИМ ФАЙЛАМ ---
NEW_FILE_PATH = '/opt/myserver/services/wagons_new.json'
FILED_DATA_PATH = '/opt/myserver/services/reports/filed_data.json'
CLEAN_DATA_PATH = '/opt/myserver/services/reports/clean_data.json'

def load_json_lines_of_arrays(file_path):
    """Надежно загружает данные из файла, где каждая строка - это JSON-массив."""
    all_items = []
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line: continue
                try:
                    parsed_array = json.loads(line)
                    if isinstance(parsed_array, list):
                        all_items.extend(parsed_array)
                except json.JSONDecodeError:
                    print(f"ПРЕДУПРЕЖДЕНИЕ: Пропущена битая строка в {file_path}")
    except FileNotFoundError:
        print(f"ОШИБКА: Файл не найден: {file_path}")
    return all_items

print("--- ЗАПУСК ДИАГНОСТИКИ ДАННЫХ ---")

# 1. Загружаем основной список вагонов, которые нужно обогатить
try:
    with open(NEW_FILE_PATH, 'r', encoding='utf-8') as f:
        wagons_new_list = json.load(f)
    base_wagon_numbers = {str(w.get('id')) for w in wagons_new_list if w.get('id')}
    print(f"\n[1] Из wagons_new.json загружено {len(base_wagon_numbers)} уникальных номеров вагонов.")
    # Выведем 3 примера для сверки
    print(f"    Примеры: {list(base_wagon_numbers)[:3]}")
except Exception as e:
    print(f"КРИТИЧЕСКАЯ ОШИБКА при чтении {NEW_FILE_PATH}: {e}")
    base_wagon_numbers = set()

# 2. Загружаем данные из отчета FILED_DATA
filed_items = load_json_lines_of_arrays(FILED_DATA_PATH)
filed_wagon_numbers = {str(item.get('nom_vag')) for item in filed_items if item.get('nom_vag')}
print(f"\n[2] Из filed_data.json загружено {len(filed_wagon_numbers)} уникальных номеров вагонов.")
if filed_wagon_numbers:
    print(f"    Примеры: {list(filed_wagon_numbers)[:3]}")


# 3. Загружаем данные из отчета CLEAN_DATA
clean_items = load_json_lines_of_arrays(CLEAN_DATA_PATH)
clean_wagon_numbers = {str(item.get('nom_vag')) for item in clean_items if item.get('nom_vag')}
print(f"\n[3] Из clean_data.json загружено {len(clean_wagon_numbers)} уникальных номеров вагонов.")
if clean_wagon_numbers:
    print(f"    Примеры: {list(clean_wagon_numbers)[:3]}")

# 4. Ищем пересечения
print("\n--- АНАЛИЗ ПЕРЕСЕЧЕНИЙ ---")
if base_wagon_numbers and filed_wagon_numbers:
    matching_filed = base_wagon_numbers.intersection(filed_wagon_numbers)
    print(f"[!] Найдено совпадений между wagons_new и filed_data: {len(matching_filed)} шт.")
    if matching_filed:
        print(f"    Пример совпадающего вагона: {list(matching_filed)[0]}")
else:
    print("[!] Не удалось найти совпадения с filed_data (один из источников пуст).")

if base_wagon_numbers and clean_wagon_numbers:
    matching_clean = base_wagon_numbers.intersection(clean_wagon_numbers)
    print(f"[!] Найдено совпадений между wagons_new и clean_data: {len(matching_clean)} шт.")
    if matching_clean:
        print(f"    Пример совпадающего вагона: {list(matching_clean)[0]}")
else:
    print("[!] Не удалось найти совпадения с clean_data (один из источников пуст).")

# 5. Проверяем наличие и формат даты у совпадающих вагонов
print("\n--- ПРОВЕРКА ПОЛЯ ДАТЫ 'pps_create' У СОВПАДАЮЩИХ ВАГОНОВ ---")
wagons_to_check = (matching_filed if 'matching_filed' in locals() else set()) or \
                  (matching_clean if 'matching_clean' in locals() else set())
                  
if not wagons_to_check:
    print("Нет совпадающих вагонов для проверки дат.")
else:
    checked_count = 0
    valid_date_count = 0
    all_report_items = filed_items + clean_items
    
    for item in all_report_items:
        wagon_num = str(item.get('nom_vag'))
        if wagon_num in wagons_to_check:
            date_str = item.get('pps_create')
            if checked_count < 5: # Выведем первые 5 для анализа
                 print(f"  - Вагон {wagon_num}: найдено поле 'pps_create' со значением: '{date_str}'")
                 checked_count += 1
            
            if date_str:
                try:
                    # Попытка распарсить дату, как это делает основной скрипт
                    datetime.fromisoformat(date_str.split('+')[0])
                    valid_date_count += 1
                except (ValueError, TypeError):
                    pass # Дата есть, но формат неверный
    
    print(f"\nИз {len(wagons_to_check)} совпадающих вагонов, записи с валидной датой найдены для ~{valid_date_count} случаев.")

print("\n--- ДИАГНОСТИКА ЗАВЕРШЕНА ---")