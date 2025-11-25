import psycopg2
import psycopg2.extras
import json
import pandas as pd
import os
import datetime
from config import DB_CONFIG_2
from openpyxl import load_workbook
from openpyxl.styles import PatternFill, Font, Alignment, Border, Side
from openpyxl.utils import get_column_letter

# --- 1. КОНФИГУРАЦИЯ ---

# SQL-запрос
SQL_QUERY = "SELECT * FROM client2.report1;"

# Директория для сохранения отчетов
REPORTS_DIR = "/opt/myserver/services/reports"
FILENAME_BASE = "daily_report"

# Плейсхолдеры для переименования столбцов
COLUMN_MAPPING = {
    'vag_timestamp': 'Время появления вагона в ЭКС',
    'vag_n': 'Номер вагона',
    'arrive_by_ks': 'Время прибытия по ЭКС',
    'current_front': 'Текущий фронт',
    'vag_poz': 'НПП на фронте',
    'poz_timestamp': 'Время попадания на фронт',
    'full': 'Выгрузка',
    'empty_clean': 'Зачистка',
    'empty_vagonnik': 'Осмотр вагонником',
    'empty_priem': 'Приемка порожнего',
    'empty_exit': 'Уборка порожнего',
    'load': 'Погрузка',
    'loaded_priem': 'Приемка груженого',
    'loaded_exit': 'Уборка груженого',
    'repair_soft': 'Мелкий ремонт',
    'repair_exit': 'Ремонт (уборка)',
    'misrouted_empty': 'Чужой порожний',
    'misrouted_full': 'Чужой груженый',
    'filed_car_date': 'Время выгрузки по документам РЖД',
    'doc_clean': 'Время уборки с порта по документам РЖД'
}

# --- 2. ЛОГИКА СКРИПТА ---

def fetch_data_from_db():
    # Эта функция остается без изменений
    data = []
    try:
        print("Подключение к базе данных...")
        conn = psycopg2.connect(**DB_CONFIG_2)
        cursor = conn.cursor(cursor_factory=psycopg2.extras.DictCursor)
        print("Выполнение SQL-запроса...")
        cursor.execute(SQL_QUERY)
        results = cursor.fetchall()
        data = [dict(row) for row in results]
        print(f"Успешно загружено {len(data)} строк.")
    except psycopg2.Error as e:
        print(f"Ошибка при работе с базой данных: {e}")
        return None
    finally:
        if 'cursor' in locals() and cursor: cursor.close()
        if 'conn' in locals() and conn: conn.close()
        print("Соединение с базой данных закрыто.")
    return data

def save_to_json(data, filepath):
    # Эта функция остается без изменений
    try:
        print(f"Сохранение данных в JSON: {filepath}")
        with open(filepath, 'w', encoding='utf-8') as f:
            json.dump(data, f, indent=4, ensure_ascii=False, default=str)
        print("JSON-файл успешно сохранен.")
    except IOError as e:
        print(f"Ошибка при записи в JSON-файл: {e}")

def format_excel_file(filepath, final_columns_map):
    """Применяет стили, ширину колонок, фильтры и закрепление."""
    try:
        print("Применение стилей к Excel файлу...")
        workbook = load_workbook(filepath)
        sheet = workbook.active

        # --- НАСТРОЙКА СТИЛЕЙ И ШИРИНЫ ---
        TIMESTAMP_WIDTH = 21
        NARROW_WIDTH = 18
        
        AUTOFIT_HEADERS = [
            final_columns_map.get('vag_n'),
            final_columns_map.get('current_front'),
            final_columns_map.get('vag_poz')
        ]

        # Стили
        dusty_colors = [
            PatternFill(start_color="E6E6FA", end_color="E6E6FA", fill_type="solid"), PatternFill(start_color="FFF0F5", end_color="FFF0F5", fill_type="solid"),
            PatternFill(start_color="F0FFF0", end_color="F0FFF0", fill_type="solid"), PatternFill(start_color="F5FFFA", end_color="F5FFFA", fill_type="solid"),
            PatternFill(start_color="FAF0E6", end_color="FAF0E6", fill_type="solid"),
        ]
        thin_border = Border(left=Side(style='thin'), right=Side(style='thin'), top=Side(style='thin'), bottom=Side(style='thin'))
        header_font = Font(bold=True, color="FFFFFF")
        header_fill = PatternFill(start_color="4F81BD", end_color="4F81BD", fill_type="solid")
        green_fill = PatternFill(start_color="E2EFDA", end_color="E2EFDA", fill_type="solid")
        blue_fill = PatternFill(start_color="DDEBF7", end_color="DDEBF7", fill_type="solid")
        pale_red_fill = PatternFill(start_color="FFC7CE", end_color="FFC7CE", fill_type="solid")

        header = [cell.value for cell in sheet[1]]
        vagn_col_idx = header.index(final_columns_map['vag_n']) + 1
        vag_timestamp_col_idx = header.index(final_columns_map['vag_timestamp']) + 1
        
        for col_idx, cell in enumerate(sheet[1], 1):
            cell.font = header_font
            cell.fill = header_fill
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            cell.border = thin_border
            
            column_letter = get_column_letter(col_idx)
            header_name = cell.value
            
            if header_name in ["Свойство вагона", "Памятка на подачу", "Время по памятке на подачу"]:
                sheet.column_dimensions[column_letter].width = NARROW_WIDTH
            elif header_name in AUTOFIT_HEADERS:
                max_length = max((len(str(c.value)) for c in sheet[column_letter] if c.value), default=0)
                sheet.column_dimensions[column_letter].width = (max_length + 2)
            else:
                sheet.column_dimensions[column_letter].width = TIMESTAMP_WIDTH

        # Раскраска
        current_color_idx, previous_timestamp = 0, None
        for row_idx in range(2, sheet.max_row + 1):
            current_timestamp = sheet.cell(row=row_idx, column=vag_timestamp_col_idx).value
            if current_timestamp != previous_timestamp:
                current_color_idx = (current_color_idx + 1) % len(dusty_colors)
                previous_timestamp = current_timestamp
            group_color = dusty_colors[current_color_idx]
            for col_idx in range(1, sheet.max_column + 1):
                cell = sheet.cell(row=row_idx, column=col_idx)
                cell.border = thin_border
                
                if col_idx in [vagn_col_idx, vag_timestamp_col_idx]: cell.fill = group_color
                # ИЗМЕНЕНО: теперь последние 4 колонки будут синими
                elif col_idx <= sheet.max_column - 4: cell.fill = green_fill
                else: cell.fill = blue_fill
        
        # Условное форматирование для "Выгружено по документам РЖД"
        try:
            col_name_1 = 'Выгружено по документам РЖД'
            if col_name_1 in header:
                col_idx_1 = header.index(col_name_1) + 1
                for row in range(2, sheet.max_row + 1):
                    cell = sheet.cell(row=row, column=col_idx_1)
                    if cell.value and str(cell.value).startswith('-'):
                        cell.fill = pale_red_fill
        except Exception as e:
            print(f"Не удалось применить условное форматирование для '{col_name_1}': {e}")
            
        # --- НОВЫЙ БЛОК: Условное форматирование для "Уборка по документам РЖД" ---
        try:
            col_name_2 = 'Уборка по документам РЖД'
            if col_name_2 in header:
                col_idx_2 = header.index(col_name_2) + 1
                for row in range(2, sheet.max_row + 1):
                    cell = sheet.cell(row=row, column=col_idx_2)
                    if cell.value and str(cell.value).startswith('-'):
                        cell.fill = pale_red_fill
        except Exception as e:
            print(f"Не удалось применить условное форматирование для '{col_name_2}': {e}")
        # --- КОНЕЦ НОВОГО БЛОКА ---

        sheet.freeze_panes = 'A2'
        sheet.auto_filter.ref = sheet.dimensions
        
        workbook.save(filepath)
        print("Стили, фильтры и закрепление успешно применены.")

    except Exception as e:
        print(f"Ошибка при форматировании Excel файла: {e}")

def format_timedelta(td):
    """Форматирует timedelta в строку ЧЧ:ММ:СС с учетом знака."""
    if pd.isna(td):
        return ""
    
    is_negative = td.total_seconds() < 0
    if is_negative:
        td = -td
        
    total_seconds = int(td.total_seconds())
    hours, remainder = divmod(total_seconds, 3600)
    minutes, seconds = divmod(remainder, 60)
    
    formatted_time = f'{hours:02}:{minutes:02}:{seconds:02}'
    return f'-{formatted_time}' if is_negative else formatted_time

def save_to_excel(data, filepath, columns_map):
    """Преобразует данные, добавляет колонки, сортирует, и сохраняет в Excel."""
    if not data:
        print("Нет данных для сохранения в Excel.")
        return
        
    try:
        print(f"Подготовка данных для Excel: {filepath}")
        df = pd.DataFrame(data)

        # Блок 1: Расчет колонки "Выгружено по документам РЖД"
        print("Расчет колонки 'Выгружено по документам РЖД'...")
        clean_time_col = 'empty_clean'
        rzd_time_col = 'filed_car_date'
        unload_diff_col = 'rzd_unload_time_diff'
        df[clean_time_col] = pd.to_datetime(df[clean_time_col], errors='coerce').dt.tz_localize(None)
        df[rzd_time_col] = pd.to_datetime(df[rzd_time_col], errors='coerce').dt.tz_localize(None)
        
        now = datetime.datetime.now()

        def calculate_unload_diff(row):
            if pd.notna(row[rzd_time_col]):
                if pd.notna(row[clean_time_col]):
                    return row[rzd_time_col] - row[clean_time_col]
                else:
                    return row[rzd_time_col] - now
            return pd.NaT

        df[unload_diff_col] = df.apply(calculate_unload_diff, axis=1).apply(format_timedelta)
        
        # --- НОВЫЙ БЛОК: Расчет колонки "Уборка по документам РЖД" ---
        print("Расчет колонки 'Уборка по документам РЖД'...")
        doc_clean_col = 'doc_clean'
        poz_timestamp_col = 'poz_timestamp'
        current_front_col = 'current_front'
        clean_diff_col = 'rzd_clean_time_diff'

        df[doc_clean_col] = pd.to_datetime(df[doc_clean_col], errors='coerce').dt.tz_localize(None)
        df[poz_timestamp_col] = pd.to_datetime(df[poz_timestamp_col], errors='coerce').dt.tz_localize(None)
        
        def calculate_clean_diff(row):
            if pd.notna(row[doc_clean_col]):
                if row[current_front_col] == 'выбывшие' and pd.notna(row[poz_timestamp_col]):
                    return row[doc_clean_col] - row[poz_timestamp_col]
                elif row[current_front_col] != 'выбывшие':
                    return row[doc_clean_col] - now
            return pd.NaT

        df[clean_diff_col] = df.apply(calculate_clean_diff, axis=1).apply(format_timedelta)
        # --- КОНЕЦ НОВОГО БЛОКА ---

        # Сортировка данных
        print("Сортировка данных по 'vag_timestamp', 'current_front', 'vag_poz'...")
        df = df.sort_values(by=['vag_timestamp', 'current_front', 'vag_poz'], ascending=[True, True, True])

        # Добавление и переупорядочивание столбцов
        print("Добавление и переупорядочивание столбцов...")
        
        df['new_col_1'] = ''
        df['new_col_2'] = ''
        df['new_col_3'] = ''
        
        desired_order = ['new_col_1', 'new_col_2', 'new_col_3', 'vag_timestamp', 'vag_n']
        # Исключаем все расчетные и новые колонки, чтобы добавить их в конце в нужном порядке
        remaining_cols = [col for col in df.columns if col not in desired_order and col not in [unload_diff_col, clean_diff_col]]
        # Новые колонки добавляются в самый конец
        final_col_order = desired_order + remaining_cols + [unload_diff_col, clean_diff_col]
        df = df[final_col_order]

        final_columns_map = {
            'new_col_1': 'Свойство вагона',
            'new_col_2': 'Памятка на подачу',
            'new_col_3': 'Время по памятке на подачу',
            **columns_map,
            unload_diff_col: 'Выгружено по документам РЖД',
            clean_diff_col: 'Уборка по документам РЖД' # Добавляем имя новой колонки
        }
        
        # Исправление таймзон (на всякий случай для остальных колонок)
        for col in df.columns:
            if pd.api.types.is_datetime64_any_dtype(df[col]):
                if df[col].dt.tz is not None:
                    df[col] = df[col].dt.tz_localize(None)
        
        df.rename(columns=final_columns_map, inplace=True)
        
        print("Сохранение данных в Excel...")
        df.to_excel(filepath, index=False, engine='openpyxl')
        print("Excel-файл успешно сохранен.")

        format_excel_file(filepath, final_columns_map)
        
    except Exception as e:
        print(f"Ошибка при сохранении в Excel-файл: {e}")

def main():
    # Эта функция остается без изменений
    report_data = fetch_data_from_db()
    if report_data is None: return
    os.makedirs(REPORTS_DIR, exist_ok=True)
    today_str = datetime.date.today().strftime('%Y-%m-%d')
    json_filepath = os.path.join(REPORTS_DIR, f"{FILENAME_BASE}_{today_str}.json")
    excel_filepath = os.path.join(REPORTS_DIR, f"{FILENAME_BASE}_{today_str}.xlsx")
    save_to_json(report_data, json_filepath)
    save_to_excel(report_data, excel_filepath, COLUMN_MAPPING)
    print("\nРабота скрипта успешно завершена!")

if __name__ == "__main__":
    main()