import json
import csv
from datetime import datetime, timezone

def parse_iso_datetime(iso_str):
    """
    Преобразует строку в формате ISO 8601 в объект datetime.
    Возвращает None, если строка пустая.
    """
    if not iso_str:
        return None
    try:
        # Убираем двоеточие из смещения временной зоны для совместимости
        if ":" == iso_str[-3]:
             iso_str = iso_str[:-3]+iso_str[-2:]
        return datetime.fromisoformat(iso_str)
    except (ValueError, TypeError):
        return None

def convert_ms_to_datetime(ms):
    """
    Преобразует временную метку Unix в миллисекундах в объект datetime.
    Возвращает None, если значение некорректно.
    """
    if not ms:
        return None
    try:
        # Конвертируем миллисекунды в секунды и создаем datetime в UTC
        return datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    except (ValueError, TypeError):
        return None

def calculate_time_diff(dt_gu45, dt_eks):
    """
    Вычисляет разницу между двумя объектами datetime (ГУ-45 - ЭКС)
    и возвращает ее в виде строки.
    """
    if dt_gu45 and dt_eks:
        # Приводим оба объекта к одному стандарту (с таймзоной) для корректного сравнения
        if dt_gu45.tzinfo is None:
            dt_gu45 = dt_gu45.replace(tzinfo=timezone.utc)
        if dt_eks.tzinfo is None:
            dt_eks = dt_eks.replace(tzinfo=timezone.utc)
            
        time_difference = dt_gu45 - dt_eks
        return str(time_difference)
    return ""

def create_csv_report(wagons_file, positions_file, output_file):
    """
    Основная функция для создания отчета в формате CSV.
    """
    # Загрузка данных из JSON-файлов
    try:
        with open(wagons_file, 'r', encoding='utf-8') as f:
            wagons_data = json.load(f)
        with open(positions_file, 'r', encoding='utf-8') as f:
            positions_data = json.load(f)
    except FileNotFoundError as e:
        print(f"Ошибка: Файл не найден - {e.filename}")
        return
    except json.JSONDecodeError:
        print("Ошибка: Не удалось декодировать JSON. Проверьте правильность формата файлов.")
        return

    # Преобразуем данные о позициях в словарь для быстрого доступа
    positions_dict = {item['id']: item for item in positions_data}

    # Список для хранения строк отчета
    report_rows = []

    # Обработка каждого вагона
    for index, wagon in enumerate(wagons_data.get('wagons', [])):
        wag_number = wagon.get('wag_number')
        position_info = positions_dict.get(wag_number, {})

        # --- Даты и время ---
        podacha_gu45_dt = parse_iso_datetime(wagon.get('pps_clean_date'))
        podacha_eks_dt = convert_ms_to_datetime(position_info.get('arrival_timestamp'))
        uborka_gu45_dt = parse_iso_datetime(wagon.get('pps_clean_date'))
        
        uborka_eks_dt = None
        if position_info.get('put') == 39:
            uborka_eks_dt = convert_ms_to_datetime(position_info.get('poz_act_timestamp'))

        # --- Разница во времени ---
        podacha_diff = calculate_time_diff(podacha_gu45_dt, podacha_eks_dt)
        uborka_diff = calculate_time_diff(uborka_gu45_dt, uborka_eks_dt)

        date_format = "%d.%m.%Y %H:%M:%S"
        
        row = {
            '№ п/п': index + 1,
            '№ вагона': wag_number,
            'Памятка ГУ-45 - № памятки': wagon.get('pps_filed'),
            'Памятка ГУ-45 - Дата': '',
            'Подача - ГУ-45': podacha_gu45_dt.strftime(date_format) if podacha_gu45_dt else '',
            'Подача - ЭКС': podacha_eks_dt.strftime(date_format) if podacha_eks_dt else '',
            'Подача - +/-': podacha_diff,
            'Уведомление о завершении - ГУ-45': '',
            'Уведомление о завершении - ЭКС': '',
            'Уведомление о завершении - +/-': '',
            'Уборка - ГУ-45': uborka_gu45_dt.strftime(date_format) if uborka_gu45_dt else '',
            'Уборка - ЭКС': uborka_eks_dt.strftime(date_format) if uborka_eks_dt else '',
            'Уборка - +/-': uborka_diff,
        }
        report_rows.append(row)

    if not report_rows:
        print("Данные для отчета не найдены.")
        return
        
    # Определяем заголовки для CSV файла
    headers = list(report_rows[0].keys())

    # Сохранение в CSV
    try:
        # newline='' - обязательный параметр для корректной записи csv
        with open(output_file, 'w', newline='', encoding='utf-8') as f:
            # Используем DictWriter для удобной записи словарей
            writer = csv.DictWriter(f, fieldnames=headers)
            writer.writeheader() # Записываем строку заголовков
            writer.writerows(report_rows) # Записываем все данные
        
        print(f"Отчет успешно создан и сохранен в файл: {output_file}")
    except Exception as e:
        print(f"Произошла ошибка при сохранении файла CSV: {e}")

if __name__ == '__main__':
    # Укажите пути к вашим файлам
    WAGONS_JSON_FILE = '/opt/myserver/services/wagons_state_full.json'
    POSITIONS_JSON_FILE = '/opt/myserver/services/wagons_new.json'
    # Изменяем расширение файла на .csv
    OUTPUT_CSV_FILE = '/opt/myserver/services/reports/gut_report4.csv'
    
    create_csv_report(WAGONS_JSON_FILE, POSITIONS_JSON_FILE, OUTPUT_CSV_FILE)