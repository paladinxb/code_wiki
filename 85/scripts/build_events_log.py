import json
import os
from datetime import datetime, timedelta

# --- КОНФИГУРАЦИЯ ---
SOURCE_DIR = '/opt/myserver/services/'
REPORTS_DIR = os.path.join(SOURCE_DIR, 'reports')

# Имена файлов-источников
SUBMITTED_FILE = os.path.join(REPORTS_DIR, 'field_data.json')
REMOVED_FILE = os.path.join(REPORTS_DIR, 'clean_data.json')   
UNLOADED_FILE = os.path.join(REPORTS_DIR, 'gu_nmpt_data.json')
OUTPUT_FILE = os.path.join(REPORTS_DIR, 'events_log.json')

# НОВАЯ НАСТРОЙКА: Сколько дней в прошлом анализировать.
# Это защитит от обработки слишком больших старых файлов.
DAYS_TO_PROCESS = 7 

def determine_terminal(wagon_data):
    destination = (wagon_data.get('stan_nazn') or '').lower()
    if 'мыс астафьева' in destination:
        return 'GUT-2'
    if 'находка' in destination:
        return 'UT-1'
    return 'UNKNOWN'

def parse_multijson_file(filepath):
    # ... (код этой функции не меняется)
    all_wagons = []
    if not os.path.exists(filepath):
        print(f"ВНИМАНИЕ: Файл не найден, пропуск: {filepath}")
        return all_wagons
    with open(filepath, 'r', encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                records = json.loads(line)
                for record in records:
                    if isinstance(record, dict) and 'nom_vag' in record:
                        all_wagons.append(record)
            except json.JSONDecodeError:
                print(f"Ошибка декодирования JSON в строке файла {filepath}: {line[:100]}...")
                continue
    return all_wagons

def process_source_file(filepath, event_type, source_filename, start_date):
    """
    Обрабатывает файл и возвращает список событий ПОСЛЕ указанной даты.
    """
    print(f"Обработка файла {source_filename} для события '{event_type}'...")
    
    wagons_data = parse_multijson_file(filepath)
    events = []

    for wagon in wagons_data:
        timestamp_str = wagon.get('pps_create') or wagon.get('crgDateCreate')
        if not timestamp_str:
            continue

        try:
            # Преобразуем строку времени в объект datetime
            # Формат может отличаться, нужно быть готовым
            # Пример: "2025-09-16T09:28:56+03:00"
            event_time = datetime.fromisoformat(timestamp_str)
        except (ValueError, TypeError):
            print(f"Не удалось распознать формат даты: {timestamp_str}")
            continue

        # --->>> ГЛАВНОЕ ИЗМЕНЕНИЕ: фильтруем по дате <<<---
        if event_time.replace(tzinfo=None) < start_date:
            continue
            
        event = {
            'wagon_number': str(wagon.get('nom_vag') or wagon.get('carNumber')), # Добавили carNumber для ГУ-2
            'event_type': event_type,
            'event_timestamp': timestamp_str,
            'terminal': determine_terminal(wagon),
            'cargo_type': wagon.get('kod_grz', 'Не указан'),
            'cargo_weight': wagon.get('ves_grz', 0),
            'source_file': source_filename
        }
        events.append(event)
        
    print(f"Найдено и обработано {len(events)} свежих событий.")
    return events


def main():
    print("--- Запуск сборки комбинированного журнала событий ---")
    
    # Определяем начальную дату для фильтрации
    cutoff_date = datetime.now() - timedelta(days=DAYS_TO_PROCESS)
    print(f"Будут обработаны события не старше {cutoff_date.strftime('%Y-%m-%d')}")
    
    all_events = []

    # Передаем cutoff_date в каждую функцию
    submitted_events = process_source_file(SUBMITTED_FILE, 'SUBMITTED', 'field_data.json', cutoff_date)
    all_events.extend(submitted_events)

    removed_events = process_source_file(REMOVED_FILE, 'REMOVED', 'clean_data.json', cutoff_date)
    all_events.extend(removed_events)
    
    # Файл gu_nmpt_data.json может содержать данные, которые уже были обработаны,
    # поэтому его тоже нужно фильтровать.
    unloaded_events = process_source_file(UNLOADED_FILE, 'UNLOADED', 'gu_nmpt_data.json', cutoff_date)
    all_events.extend(unloaded_events)
    
    print(f"\nВсего собрано свежих событий: {len(all_events)}")

    all_events.sort(key=lambda x: x['event_timestamp'] or '0', reverse=True)

    try:
        with open(OUTPUT_FILE, 'w', encoding='utf-8') as f:
            json.dump(all_events, f, ensure_ascii=False, indent=2)
        print(f"\nУспешно! Комбинированный файл сохранен в: {OUTPUT_FILE}")
    except IOError as e:
        print(f"ОШИБКА: Не удалось записать итоговый файл. {e}")
        
    print("--- Сборка завершена ---")


if __name__ == "__main__":
    main()