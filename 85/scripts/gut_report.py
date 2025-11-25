import psycopg2
import pandas as pd
from openpyxl import Workbook
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill
from datetime import datetime, timedelta
import logging
from logging.handlers import TimedRotatingFileHandler
import os
from config import DB_CONFIG_2

# Настройка путей
LOG_DIR = "/opt/myserver/scripts/logs"
OUTPUT_DIR = "/opt/myserver/scripts/output"
LOG_FILE_PATH = os.path.join(LOG_DIR, "gut_report.log")
LOG_BACKUP_COUNT = 3  # Хранить логи за 7 дней

# Создаем директории, если они не существуют
os.makedirs(LOG_DIR, exist_ok=True)
os.makedirs(OUTPUT_DIR, exist_ok=True)

# Настройка логирования
def setup_logging():
    """Настройка системы логирования"""
    global logger  # Делаем logger глобальной переменной
    
    logger = logging.getLogger(__name__)
    logger.setLevel(logging.INFO)
    
    # Удаляем все существующие обработчики
    for handler in logger.handlers[:]:
        logger.removeHandler(handler)
        handler.close()
    
    # Создаем обработчик для ротации логов
    file_handler = TimedRotatingFileHandler(
        filename=LOG_FILE_PATH,
        when='midnight',
        backupCount=LOG_BACKUP_COUNT,
        encoding='utf-8'
    )
    file_handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))
    
    # Консольный обработчик
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))
    
    logger.addHandler(file_handler)
    logger.addHandler(console_handler)
    
    cleanup_old_logs()

def cleanup_old_logs():
    """Удаление старых лог-файлов"""
    try:
        log_dir = os.path.dirname(LOG_FILE_PATH)
        log_base = os.path.basename(LOG_FILE_PATH)
        cutoff_time = datetime.now() - timedelta(days=LOG_BACKUP_COUNT)
        
        for filename in os.listdir(log_dir):
            if filename.startswith(log_base):
                filepath = os.path.join(log_dir, filename)
                try:
                    file_time = datetime.fromtimestamp(os.path.getmtime(filepath))
                    if file_time < cutoff_time:
                        os.remove(filepath)
                        logger.info(f"Удален старый лог: {filename}")
                except Exception as e:
                    logger.error(f"Ошибка обработки файла {filename}: {e}")
    except Exception as e:
        logger.error(f"Ошибка при очистке старых логов: {e}")

# SQL запросы остаются без изменений
SQL_QUERY = """
WITH latest_vagons AS (
    -- Этот блок остается без изменений: находим вагоны в последнем срезе данных
    SELECT DISTINCT vag_n
    FROM client2.d_data_rinfo
    WHERE id_data = (SELECT MAX(id_data) FROM client2.d_data_rinfo)
    AND front_id != 101
),
last_arrivals AS (
    -- НОВЫЙ БЛОК: Находим время последнего прибытия для каждого вагона
    -- Мы предполагаем, что "Прибытие" - это front_name в таблице sp_front
    SELECT
        r.vag_n,
        MAX(r.vag_timestamp) AS last_arrival_ts
    FROM
        client2.d_data_rinfo AS r
    JOIN
        client2.sp_front AS sf ON r.front_id = sf.front_index
    WHERE
        sf.front_name = 'Прибытие' -- Убедитесь, что имя маневра точно такое
    GROUP BY
        r.vag_n
),
current_cycle_data AS (
    -- НОВЫЙ БЛОК: Фильтруем все записи, оставляя только те, что были после последнего прибытия
    SELECT r.*
    FROM client2.d_data_rinfo r
    JOIN last_arrivals la ON r.vag_n = la.vag_n AND r.vag_timestamp >= la.last_arrival_ts
    JOIN latest_vagons lv ON r.vag_n = lv.vag_n -- Убеждаемся, что вагон все еще на станции
)
-- ОСНОВНОЙ ЗАПРОС: Теперь работаем с отфильтрованными данными из current_cycle_data
SELECT
    lv.vag_n AS "Номер вагона",
    MAX(CASE WHEN ccd.vag_state_id = 4 THEN ccd.vag_state_timestamp END) AS "Выгрузка",
    MAX(CASE WHEN ccd.vag_state_id = 5 THEN ccd.vag_state_timestamp END) AS "Зачистка",
    MAX(CASE WHEN ccd.vag_state_id = 13 THEN ccd.vag_state_timestamp END) AS "Осмотр вагонником",
    MAX(CASE WHEN ccd.vag_state_id = 6 THEN ccd.vag_state_timestamp END) AS "Приемка порожнего",
    MAX(CASE WHEN ccd.vag_state_id = 7 THEN ccd.vag_state_timestamp END) AS "Уборка порожнего",
    MAX(CASE WHEN ccd.vag_state_id = 8 THEN ccd.vag_state_timestamp END) AS "Погрузка",
    MAX(CASE WHEN ccd.vag_state_id = 9 THEN ccd.vag_state_timestamp END) AS "Приемка груженого",
    MAX(CASE WHEN ccd.vag_state_id = 10 THEN ccd.vag_state_timestamp END) AS "Уборка груженого",
    MAX(CASE WHEN ccd.vag_state_id = 12 THEN ccd.vag_state_timestamp END) AS "Уборка ремонт"
FROM
    latest_vagons AS lv
LEFT JOIN
    current_cycle_data AS ccd ON lv.vag_n = ccd.vag_n
GROUP BY
    lv.vag_n
ORDER BY
    lv.vag_n;
"""

FRONT_QUERY = """
WITH latest_vagons AS (
    SELECT DISTINCT vag_n
    FROM client2.d_data_rinfo
    WHERE id_data = (SELECT MAX(id_data) FROM client2.d_data_rinfo)
),
last_arrivals AS (
    -- Тот же самый блок для определения времени последнего прибытия
    SELECT
        r.vag_n,
        MAX(r.vag_timestamp) AS last_arrival_ts
    FROM
        client2.d_data_rinfo AS r
    JOIN
        client2.sp_front AS sf ON r.front_id = sf.front_index
    WHERE
        sf.front_name = 'Прибытие'
    GROUP BY
        r.vag_n
)
-- ОСНОВНОЙ ЗАПРОС: Выбираем маневры только из текущего цикла
SELECT
    r.vag_n,
    sf.front_name AS front_description,
    MAX(r.vag_timestamp) AS max_vag_timestamp,
    -- Нумерация теперь будет корректной, т.к. мы смотрим на отфильтрованный набор данных
    ROW_NUMBER() OVER (PARTITION BY r.vag_n ORDER BY MAX(r.vag_timestamp)) AS front_num
FROM
    client2.d_data_rinfo AS r
JOIN
    latest_vagons AS lv ON r.vag_n = lv.vag_n
JOIN
    last_arrivals AS la ON r.vag_n = la.vag_n
JOIN
    client2.sp_front AS sf ON r.front_id = sf.front_index
WHERE
    r.front_id IS NOT NULL
    -- ГЛАВНОЕ ИЗМЕНЕНИЕ: Фильтруем маневры, оставляя только те, что были после последнего прибытия
    AND r.vag_timestamp >= la.last_arrival_ts
GROUP BY
    r.vag_n, sf.front_name
ORDER BY
    r.vag_n, max_vag_timestamp;
"""

def fetch_data():
    """Получение данных из БД"""
    try:
        logger.info("Подключение к базе данных...")
        conn = psycopg2.connect(**DB_CONFIG_2)
        
        logger.info("Получение основных данных...")
        main_df = pd.read_sql(SQL_QUERY, conn)
        
        logger.info("Получение данных по фронтам...")
        front_df = pd.read_sql(FRONT_QUERY, conn)
        
        conn.close()
        
        logger.info("Обработка данных...")

        front_data = {}
        for vag_n in main_df['Номер вагона']:
            vag_fronts = front_df[front_df['vag_n'] == vag_n]
            for _, row in vag_fronts.iterrows():
                i = row['front_num']
                front_data.setdefault(vag_n, {})
                front_data[vag_n][f'Маневр {i}'] = row['front_description']
                if pd.notna(row['max_vag_timestamp']):
                    # ИЗМЕНЕНИЕ: Конвертируем время маневра в московское
                    front_data[vag_n][f'Время маневра {i}'] = row['max_vag_timestamp'].tz_convert('Europe/Moscow')
                else:
                    front_data[vag_n][f'Время маневра {i}'] = None
        
        front_df_wide = pd.DataFrame.from_dict(front_data, orient='index')
        front_df_wide.index.name = 'Номер вагона'
        front_df_wide.reset_index(inplace=True)
        
        result_df = pd.merge(main_df, front_df_wide, on='Номер вагона', how='left')

        for col in result_df.select_dtypes(include=['datetime64[ns, UTC]']).columns:
            result_df[col] = result_df[col].dt.tz_convert('Europe/Moscow')
        
        # Получаем список всех столбцов с датой и временем для последующего форматирования
        datetime_cols = result_df.select_dtypes(include=['datetime64[ns]', 'datetimetz']).columns
        
        # Сортировка по столбцу "Время маневра 1" (если он существует)
        if 'Время маневра 1' in result_df.columns:
             result_df = result_df.sort_values(by='Время маневра 1', ascending=True)

        # ИЗМЕНЕНИЕ: Форматируем все столбцы с датой и временем для удаления секунд
        for col in datetime_cols:
            result_df[col] = pd.to_datetime(result_df[col]).dt.strftime('%Y-%m-%d %H:%M')

        # Замена NaT и None на пустые строки для чистоты вывода
        for col in result_df.columns:
            if result_df[col].dtype == object:
                result_df[col] = result_df[col].fillna('')
                result_df[col] = result_df[col].replace({'NaT': ''})
        
        logger.info(f"Успешно получено {len(result_df)} записей")
        return result_df
    
    except Exception as e:
        logger.error(f"Ошибка при получении данных: {str(e)}", exc_info=True)
        raise

def format_excel(writer, df):
    """Форматирование Excel файла"""
    try:
        logger.info("Форматирование Excel файла...")
        workbook = writer.book
        worksheet = workbook.active
        
        for col in worksheet.columns:
            max_length = max((
                len(str(cell.value)) for cell in col
                if cell.value is not None
            ), default=10)
            column_letter = col[0].column_letter
            worksheet.column_dimensions[column_letter].width = min(max_length + 2, 50)
        
        header_fill = PatternFill(start_color='4F81BD', end_color='4F81BD', fill_type='solid')
        header_font = Font(color='FFFFFF', bold=True)
        thin_border = Border(
            left=Side(style='thin'), 
            right=Side(style='thin'), 
            top=Side(style='thin'), 
            bottom=Side(style='thin')
        )
        alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        
        for cell in worksheet[1]:
            cell.fill = header_fill
            cell.font = header_font
            cell.border = thin_border
            cell.alignment = alignment
        
        for row in worksheet.iter_rows(min_row=2, max_row=worksheet.max_row):
            for cell in row:
                cell.border = thin_border
                cell.alignment = alignment
        
        worksheet.freeze_panes = 'A2'
        worksheet.auto_filter.ref = worksheet.dimensions
        logger.info("Форматирование завершено")
    
    except Exception as e:
        logger.error(f"Ошибка при форматировании Excel: {str(e)}", exc_info=True)
        raise

def save_to_excel(df, filename):
    """Сохранение DataFrame в Excel с форматированием"""
    try:
        full_path = os.path.join(OUTPUT_DIR, filename)
        logger.info(f"Сохранение отчета в файл: {full_path}")
        
        with pd.ExcelWriter(full_path, engine='openpyxl') as writer:
            df.to_excel(writer, index=False, sheet_name='Отчет по вагонам')
            format_excel(writer, df)
        
        logger.info(f"Отчет успешно сохранен: {full_path}")
        return full_path
    
    except Exception as e:
        logger.error(f"Ошибка при сохранении отчета: {str(e)}", exc_info=True)
        raise

def main():
    setup_logging()
    
    try:
        logger.info("Запуск скрипта формирования отчета ГУТ-2")
        
        df = fetch_data()
        
        today = datetime.now().strftime("%Y-%m-%d")
        filename = f"Отчет_по_ГУТ-2_{today}.xlsx"
        
        report_path = save_to_excel(df, filename)
        logger.info(f"Отчет сформирован и сохранен: {report_path}")
        
    except Exception as e:
        logger.critical(f"Критическая ошибка в работе скрипта: {str(e)}", exc_info=True)
        raise
    finally:
        logger.info("Завершение работы скрипта")

if __name__ == "__main__":
    main()