import pandas as pd
import json
import os
from openpyxl.styles import PatternFill, Font, Alignment
from openpyxl.utils import get_column_letter

# --- Пути к файлам ---
wagons_state_up_path = '/opt/myserver/services/wagons_state_full.json'
wagons_new_path = '/opt/myserver/services/wagons_new.json'
output_dir = '/opt/myserver/services/reports'
excel_filename = os.path.join(output_dir, 'gut_report2.xlsx')

# --- Создание директории для отчета, если она не существует ---
if not os.path.exists(output_dir):
    os.makedirs(output_dir)
    print(f"Создана директория: {output_dir}")

# --- Загрузка данных ---
try:
    with open(wagons_state_up_path, 'r', encoding='utf-8') as f:
        wagons_state_up_data = json.load(f)
    wagons_state_up_df = pd.DataFrame(wagons_state_up_data.get('wagons', []))

    with open(wagons_new_path, 'r', encoding='utf-8') as f:
        wagons_new_data = json.load(f)
    wagons_new_df = pd.DataFrame(wagons_new_data)
except (FileNotFoundError, json.JSONDecodeError) as e:
    print(f"Ошибка при загрузке данных: {e}")
    exit()

# --- Маппинг для столбца "фронт" ---
front_mapping = {
    0: "По направл 73", 1: "По направл 71", 2: "рампа 10п", 3: "рампа 12п",
    4: "71(32)т 2н", 5: "71(32)т 1н", 6: "71(32)п 3н", 7: "71(32)п 2н",
    8: "71(32)п 1н", 9: "косая", 10: "72(31)т 2н", 11: "72(31)т 1н",
    12: "72(31)п 3н", 13: "72(31)п 2н", 14: "72(31)п 1н", 15: "73(30)т 2н",
    16: "73(30)т 1н", 17: "73(30)п 3н", 18: "73(30)п 2н", 19: "73(30)п 1н",
    20: "74(29)т 12п", 21: "74(29)т 20п", 22: "Прибытие", 23: "74(29)п 3н",
    24: "74(29)п 2н", 25: "74(29)п 1н", 26: "75(28).2т 6п", 27: "75(28).2т 8п",
    28: "75(28)п 1н", 29: "до переезда", 30: "по направл тыл", 31: "по направл 21",
    32: "по направл 1н", 33: "76-78(27-25)т 2н", 34: "76-78(27-25)т 1н",
    35: "76-78(27-25) 22н", 36: "76-78(27-25)п 21н", 37: "76-78(27-25)п 2н",
    38: "76-78(27-25)п 1н", 39: "выбывшие", 40: "По напр. 30 тыл"
}

# --- Обработка и объединение данных ---
wagons_new_df['id'] = wagons_new_df['id'].astype(str)
if not wagons_state_up_df.empty:
    wagons_state_up_df['wag_number'] = wagons_state_up_df['wag_number'].astype(str)
    merged_df = pd.merge(wagons_new_df, wagons_state_up_df, left_on='id', right_on='wag_number', how='left')
else:
    merged_df = wagons_new_df.copy()
    for col in ['grz', 'wag_owner', 'wag_tenant', 'DocDescription', 'filed_car_date', 'pps_filed_date', 'DocState', 'StationName']:
        if col not in merged_df.columns:
            merged_df[col] = None

# --- Преобразование и унификация форматов дат ---
merged_df['arrival_timestamp'] = pd.to_datetime(merged_df['arrival_timestamp'], unit='ms', errors='coerce')

# *** ИЗМЕНЕНИЕ: Обрабатываем столбцы, которые могут содержать таймзону ***
date_columns_with_possible_tz = ['pps_filed_date', 'filed_car_date']
for col in date_columns_with_possible_tz:
    # Сначала преобразуем в datetime
    merged_df[col] = pd.to_datetime(merged_df[col], errors='coerce')
    # Затем проверяем, есть ли у столбца таймзона, и если да - удаляем ее
    if pd.api.types.is_datetime64_any_dtype(merged_df[col]) and merged_df[col].dt.tz is not None:
        merged_df[col] = merged_df[col].dt.tz_localize(None)

# --- Формирование данных для результирующей таблицы ---
merged_df['фронт'] = merged_df['put'].map(front_mapping).fillna('Не определен')
merged_df['grz'] = merged_df['grz'].fillna('Нет данных')
merged_df['poz_act'] = pd.to_numeric(merged_df['poz_act'], errors='coerce')

# --- СОРТИРОВКА ДАННЫХ ---
merged_df = merged_df.sort_values(by=['фронт', 'poz_act'], ascending=[True, True])

# --- Финальный выбор и переименование столбцов ---
output_df = pd.DataFrame({
    'Номер вагона': merged_df.get('id'),
    'Фронт': merged_df.get('фронт'),
    'Позиция на фронте': merged_df.get('poz_act'),
    'Груз': merged_df.get('grz'),
    'Собственник': merged_df.get('wag_owner'),
    'Арендатор': merged_df.get('wag_tenant'),
    'Документ': merged_df.get('DocDescription'),
    'Дата подачи по данным заготовок': merged_df.get('filed_car_date'),
    'Дата подачи по данным ГУ-45': merged_df.get('pps_filed_date'),
    'Дата подачи по ЭКС': merged_df.get('arrival_timestamp'),
    'Статус документа': merged_df.get('DocState'),
    'Станция назначения': merged_df.get('StationName')
})

# --- Сохранение в Excel с расширенным форматированием ---
try:
    with pd.ExcelWriter(excel_filename, engine='openpyxl', datetime_format='DD.MM.YYYY HH:MM:SS') as writer:
        output_df.to_excel(writer, index=False, sheet_name='Отчет по вагонам')

        worksheet = writer.sheets['Отчет по вагонам']

        blue_fill = PatternFill(start_color="DDEBF7", end_color="DDEBF7", fill_type="solid")
        header_font = Font(bold=True, color="000000")
        header_alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)

        for cell in worksheet[1]:
            cell.fill = blue_fill
            cell.font = header_font
            cell.alignment = header_alignment

        for column_cells in worksheet.columns:
            max_length = 0
            column_letter = get_column_letter(column_cells[0].column)
            for cell in column_cells:
                try:
                    if len(str(cell.value)) > max_length:
                        max_length = len(str(cell.value))
                except:
                    pass
            adjusted_width = (max_length + 2)
            worksheet.column_dimensions[column_letter].width = adjusted_width

        worksheet.auto_filter.ref = worksheet.dimensions
        worksheet.freeze_panes = 'A2'

    print(f"Excel файл '{excel_filename}' успешно создан и отформатирован.")
except Exception as e:
    print(f"Произошла ошибка при сохранении и форматировании файла: {e}")