import json
from datetime import datetime

# --- НАСТРОЙКИ ---
STATE_FILE_PATH = '/opt/myserver/services/wagons_state.json'
NEW_FILE_PATH = '/opt/myserver/services/wagons_new.json'
FILED_DATA_PATH = '/opt/myserver/services/reports/filed_data.json'
CLEAN_DATA_PATH = '/opt/myserver/services/reports/clean_data.json'
OUTPUT_FILE_PATH = '/opt/myserver/services/wagons_state_up.json'

def load_standard_json(file_path):
    """Безопасно загружает данные из стандартного JSON-файла."""
    try:
        with open(file_path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        print(f"Предупреждение: Файл {file_path} не найден или поврежден.")
    except Exception as e:
        print(f"Ошибка при чтении файла {file_path}: {e}")
    return None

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
                    print(f"Предупреждение: Пропущена поврежденная строка в файле {file_path}.")
        return all_items
    except FileNotFoundError:
        print(f"Предупреждение: Файл отчета не найден: {file_path}.")
    return []

def create_latest_report_map(report_items, date_key='pps_create'):
    """
    Создает словарь {номер_вагона: последняя_запись}.
    Оставляет только самую свежую запись для каждого вагона на основе даты.
    """
    report_map = {}
    for item in report_items:
        wagon_number = str(item.get('nom_vag'))
        item_date_str = item.get(date_key)
        if not wagon_number or not item_date_str:
            continue

        try:
            # Отбрасываем информацию о таймзоне для корректного сравнения
            item_date = datetime.fromisoformat(item_date_str.split('+')[0])
        except (ValueError, TypeError):
            continue # Пропускаем записи с некорректной датой

        # Если вагон уже есть в словаре, сравниваем даты
        if wagon_number in report_map:
            existing_date_str = report_map[wagon_number].get(date_key)
            existing_date = datetime.fromisoformat(existing_date_str.split('+')[0])
            # Обновляем, только если новая запись более свежая
            if item_date > existing_date:
                report_map[wagon_number] = item
        else:
            # Если вагона еще нет, просто добавляем его
            report_map[wagon_number] = item
            
    return report_map

def process_wagon_data():
    """Основная функция для слияния и обогащения данных о вагонах."""
    print("--- Начало обработки данных о вагонах ---")

    # 1. Загрузка основных данных
    wagons_state_data = load_standard_json(STATE_FILE_PATH) or {}
    wagons_new_list = load_standard_json(NEW_FILE_PATH) or []
    if not wagons_new_list:
        print("Ошибка: Основной файл wagons_new.json пуст. Обработка прекращена.")
        return

    # 2. Формирование базового списка вагонов
    wagons_state_map = {str(w['wag_number']): w for w in wagons_state_data.get('wagons', []) if 'wag_number' in w}
    updated_wagons_list = []
    for new_wagon in wagons_new_list:
        wagon_id = str(new_wagon.get('id'))
        if not wagon_id: continue
        
        if wagon_id in wagons_state_map:
            updated_wagons_list.append(wagons_state_map[wagon_id])
        else:
            updated_wagons_list.append({"wag_number": wagon_id})
    print(f"Шаг 1: Базовый список из {len(updated_wagons_list)} вагонов сформирован.")

    # 3. Загрузка данных из отчетов и создание карт для поиска
    print("Загрузка и подготовка данных из файлов отчетов...")
    filed_items = load_json_lines_of_arrays(FILED_DATA_PATH)
    clean_items = load_json_lines_of_arrays(CLEAN_DATA_PATH)
    
    # Создаем словари, содержащие только самые последние записи для каждого вагона
    filed_map = create_latest_report_map(filed_items, date_key='pps_create')
    clean_map = create_latest_report_map(clean_items, date_key='pps_create')
    
    print(f"Подготовлено {len(filed_map)} уникальных вагонов из filed_data и {len(clean_map)} из clean_data.")

    # 4. Обогащение данных с использованием быстрых словарей
    print("Шаг 2: Обогащение данных...")
    for wagon in updated_wagons_list:
        wagon_number_str = str(wagon.get('wag_number'))
        
        # Сначала устанавливаем все поля в None
        wagon.update({
            'pps_filed': None, 'pps_filed_date': None, 'wag_owner': None, 'wag_tenant': None, 'grz': None, 'pps_in_date': None,
            'pps_clean': None, 'pps_clean_date': None, 'pps_out_date': None
        })

        # Поиск в filed_data по словарю
        filed_report_item = filed_map.get(wagon_number_str)
        if filed_report_item:
            wagon['pps_filed'] = filed_report_item.get('pps')
            wagon['pps_filed_date'] = filed_report_item.get('pps_create')
            wagon['wag_owner'] = filed_report_item.get('ownerr')
            wagon['wag_tenant'] = filed_report_item.get('tenant')
            wagon['grz'] = filed_report_item.get('kod_grz')
            wagon['pps_in_date'] = filed_report_item.get('pps_in_date')
        
        # Поиск в clean_data по словарю
        clean_report_item = clean_map.get(wagon_number_str)
        if clean_report_item:
            try:
                add_clean_data = False
                # Если есть дата подачи, то сравниваем
                if wagon['pps_filed_date']:
                    filed_dt = datetime.fromisoformat(wagon['pps_filed_date'].split('+')[0])
                    # Убедимся, что pps_create существует в clean_report_item
                    if clean_report_item.get('pps_create'):
                        clean_dt = datetime.fromisoformat(clean_report_item.get('pps_create').split('+')[0])
                        if clean_dt > filed_dt:
                            add_clean_data = True
                # Если даты подачи нет, всегда добавляем данные об уборке
                else:
                    add_clean_data = True
                
                if add_clean_data:
                    wagon['pps_clean'] = clean_report_item.get('pps')
                    wagon['pps_clean_date'] = clean_report_item.get('pps_create')
                    wagon['pps_out_date'] = clean_report_item.get('pps_out_date')
                    
                    # --- КЛЮЧЕВОЕ ИЗМЕНЕНИЕ: Обогащаем данными о грузе, если их еще нет ---
                    if not wagon.get('grz'):
                        wagon['grz'] = clean_report_item.get('kod_grz')
                    if not wagon.get('ves_grz'):
                         wagon['ves_grz'] = clean_report_item.get('ves_grz')
                    if not wagon.get('wag_owner'):
                        wagon['wag_owner'] = clean_report_item.get('ownerr')
                    if not wagon.get('wag_tenant'):
                        wagon['wag_tenant'] = clean_report_item.get('tenant')
                        
            except (ValueError, TypeError, AttributeError):
                # Игнорируем ошибки, если даты некорректны
                pass

    # 5. Сохранение результата
    output_data = {
        "update_token": wagons_state_data.get('update_token'),
        "wagons": updated_wagons_list
    }

    try:
        with open(OUTPUT_FILE_PATH, 'w', encoding='utf-8') as f:
            json.dump(output_data, f, ensure_ascii=False, indent=4)
        print(f"--- Обработка успешно завершена. Результат сохранен в файл: {OUTPUT_FILE_PATH} ---")
    except Exception as e:
        print(f"Критическая ошибка при записи итогового файла: {e}")

if __name__ == "__main__":
    process_wagon_data()