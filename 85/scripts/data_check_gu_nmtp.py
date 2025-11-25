import json
import os
from datetime import datetime

# --- УКАЖИТЕ ПУТИ К ВАШИМ ФАЙЛАМ ---
# Основной файл со списком вагонов, с которым сравниваем
WAGONS_NEW_PATH = '/opt/myserver/services/wagons_new.json'

# Файл с данными ГУ-2 для сравнения
GU_DATA_PATH = '/opt/myserver/services/reports/gu_nmpt_data.json' 

def load_json_file(file_path):
    """
    Безопасно загружает данные из JSON-файла. 
    Поддерживает как стандартный JSON, так и JSON Lines (одна запись на строку).
    """
    all_records = []
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    data = json.loads(line)
                    if isinstance(data, list):
                        all_records.extend(data)
                    elif isinstance(data, dict):
                        all_records.append(data)
                except json.JSONDecodeError:
                    print(f"ПРЕДУПРЕЖДЕНИЕ: Пропущена битая строка в {file_path}")
            
            if not all_records and os.path.getsize(file_path) > 2:
                f.seek(0)
                full_content = f.read().strip()
                if full_content:
                    all_records = json.loads(full_content)

        return all_records
    except FileNotFoundError:
        print(f"ОШИБКА: Файл не найден: {file_path}")
        return None
    except json.JSONDecodeError:
        print(f"ОШИБКА: Не удалось прочитать JSON-файл: {file_path}. Возможно, он поврежден.")
        return None
    except Exception as e:
        print(f"КРИТИЧЕСКАЯ ОШИБКА при чтении файла {file_path}: {e}")
        return None


print(f"--- ЗАПУСК ДИАГНОСТИКИ: Сравнение {os.path.basename(WAGONS_NEW_PATH)} и {os.path.basename(GU_DATA_PATH)} ---")

# 1. Загружаем основной список вагонов из wagons_new.json
wagons_new_list = load_json_file(WAGONS_NEW_PATH)
if wagons_new_list is None:
    base_wagon_numbers = set()
else:
    base_wagon_numbers = {str(w.get('id')) for w in wagons_new_list if w.get('id')}
    print(f"\n[1] Из {os.path.basename(WAGONS_NEW_PATH)} загружено {len(base_wagon_numbers)} уникальных номеров вагонов.")
    if base_wagon_numbers:
        print(f"    Примеры: {list(base_wagon_numbers)[:3]}")

# 2. Загружаем данные из gu_nmtp_data.json
gu_data_list = load_json_file(GU_DATA_PATH)
if gu_data_list is None:
    gu_data_map = {}
else:
    gu_data_map = {} 
    possible_wagon_id_keys = ['nom_vag', 'carNumber', 'wagon_number']

    for entry in gu_data_list:
        wagon_num = None
        for key in possible_wagon_id_keys:
            if key in entry:
                wagon_num = str(entry[key])
                break
        
        if wagon_num:
            # Сравниваем даты в виде строк, это безопасно для ISO формата
            if wagon_num not in gu_data_map or entry.get('crgDateCreate', '') > gu_data_map[wagon_num].get('crgDateCreate', ''):
                gu_data_map[wagon_num] = entry

    gu_wagon_numbers = set(gu_data_map.keys())
    print(f"\n[2] Из {os.path.basename(GU_DATA_PATH)} загружено {len(gu_wagon_numbers)} уникальных номеров вагонов.")
    if gu_wagon_numbers:
        print(f"    Примеры: {list(gu_wagon_numbers)[:3]}")

# 3. Ищем пересечения
print("\n--- АНАЛИЗ ПЕРЕСЕЧЕНИЙ ---")
if base_wagon_numbers and 'gu_wagon_numbers' in locals() and gu_wagon_numbers:
    matching_wagons = base_wagon_numbers.intersection(gu_wagon_numbers)
    print(f"[!] Найдено совпадений между {os.path.basename(WAGONS_NEW_PATH)} и {os.path.basename(GU_DATA_PATH)}: {len(matching_wagons)} шт.")
    if matching_wagons:
        # Выводим до 10 примеров
        print(f"    Примеры совпадающих вагонов: {list(matching_wagons)[:10]}")
else:
    print("[!] Не удалось найти совпадения (один из источников пуст или не удалось прочитать).")

# 4. Проверяем данные у совпадающих вагонов
print("\n--- АНАЛИЗ ДАННЫХ У СОВПАДАЮЩИХ ВАГОНОВ ---")
if 'matching_wagons' in locals() and matching_wagons:
    # --- ИЗМЕНЕНИЕ: Убрали ограничение, выводим ВСЕ совпадения ---
    for wagon_num in sorted(list(matching_wagons)): # Сортируем для удобства
        
        wagon_data = gu_data_map.get(wagon_num, {})
        cargo_name = wagon_data.get('kod_grz', 'нет данных')
        operation_date = wagon_data.get('crgDateCreate', 'нет данных')
        # --- ИЗМЕНЕНИЕ: Добавили новое поле ---
        operation_name = wagon_data.get('carOperationName', 'нет данных')
        
        print(f"  - Вагон {wagon_num}: Операция = '{operation_name}', Груз = '{cargo_name}', Дата = '{operation_date}'")
else:
    print("Нет совпадающих вагонов для анализа данных.")

print("\n--- ДИАГНОСТИКА ЗАВЕРШЕНА ---")