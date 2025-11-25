import os
import json
import logging
import asyncio
import httpx
import aiofiles
from datetime import datetime, timedelta
from logging.handlers import TimedRotatingFileHandler


BASE_DIR = "/opt/myserver/services"
SCRIPTS_DIR = "/opt/myserver/scripts"
REPORTS_DIR = os.path.join(BASE_DIR, "reports")
JSON_TEMP_DIR = os.path.join(BASE_DIR, "jsontoesat")

STATE_FILE = os.path.join(SCRIPTS_DIR, "data_pipeline.json")
LOG_FILE = os.path.join(SCRIPTS_DIR, "logs/data_pipeline.log")

# Пути к ключевым файлам данных
PATHS = {
    "sacred_wagons_new": os.path.join(BASE_DIR, "wagons_new.json"),
    "filed_cars_raw": os.path.join(JSON_TEMP_DIR, "filed_cars_nmtp.json"),
    "wagons_state": os.path.join(BASE_DIR, "wagons_state.json"),
    "report_filed": os.path.join(REPORTS_DIR, "filed_data.json"),
    "report_clean": os.path.join(REPORTS_DIR, "clean_data.json"),
    "wagons_state_up": os.path.join(BASE_DIR, "wagons_state_up.json"),
    "gu2_raw": os.path.join(JSON_TEMP_DIR, "gu2_nmtp.json"),
    "wagons_gu2": os.path.join(BASE_DIR, "wagons_gu2.json"),
    "wagons_state_full": os.path.join(BASE_DIR, "wagons_state_full.json")
}

# URL-адреса
API_URLS = {
    "filed_cars": "http://localhost:50050/disloc/filed-cars-nmtp",
    "gu2_status": "http://localhost:50050/disloc/gu2-status-nmtp",
    "update_report_filed": "http://109.71.242.169:50090/api/reports/filed",
    "update_report_clean": "http://109.71.242.169:50090/api/reports/clean",
}
REPORTS_API_KEY = 'tF77ljh35@^&1?$*&' # Ключ именно от 50090

# Логирование
def setup_logging():
    os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
    logger = logging.getLogger("Orchestrator")
    logger.setLevel(logging.INFO)
    if logger.hasHandlers():
        logger.handlers.clear()
        
    handler = TimedRotatingFileHandler(LOG_FILE, when="midnight", backupCount=5, encoding='utf-8')
    formatter = logging.Formatter('%(asctime)s - %(levelname)s - [%(funcName)s] - %(message)s')
    handler.setFormatter(formatter)
    logger.addHandler(handler)
    
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(formatter)
    logger.addHandler(console_handler)
    
    return logger

logger = setup_logging()

# Состояние выполнения процесса обагащения файла
def get_state():
    """Читает состояние из файла. Если файла нет - начинает с нуля."""
    try:
        with open(STATE_FILE, 'r') as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {"last_completed_step": 0, "current_run_start_time": None}

def save_state(state):
    """Сохраняет текущее состояние в файл."""
    with open(STATE_FILE, 'w') as f:
        json.dump(state, f, indent=4)

async def run_script(script_name):
    """Асинхронно запускает внешний Python-скрипт и ждет его завершения."""
    script_path = os.path.join(SCRIPTS_DIR, script_name)
    logger.info(f"Запуск внешнего скрипта: {script_path}")
    
    process = await asyncio.create_subprocess_exec(
        'python3', script_path,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE
    )
    
    stdout, stderr = await process.communicate()
    
    if process.returncode == 0:
        logger.info(f"Скрипт {script_name} успешно выполнен.")
        # if stdout: logger.info(f"STDOUT:\n{stdout.decode()}")
        return True
    else:
        logger.error(f"Ошибка выполнения скрипта {script_name}. Код возврата: {process.returncode}")
        if stderr: logger.error(f"STDERR:\n{stderr.decode()}")
        return False

# Шаги пайплайна
async def step1_fetch_filed_cars(client):
    logger.info("ШАГ 1: Запрос данных filed-cars-nmtp...")
    try:
        response = await client.get(API_URLS["filed_cars"], timeout=60.0)
        response.raise_for_status()
        
        # Используем aiofiles для асинхронной записи
        async with aiofiles.open(PATHS["filed_cars_raw"], mode='w', encoding='utf-8') as f:
            await f.write(response.text)
            
        logger.info(f"Данные успешно сохранены в {PATHS['filed_cars_raw']}")
        return True
    except httpx.RequestError as e:
        logger.error(f"Ошибка сети при запросе filed-cars: {e}")
        return False

async def step2_process_filed_cars():
    logger.info("ШАГ 2: Запуск обработки filed_cars_nmtp.json...")
    return await run_script("zag_nmtp.py")

async def step3_update_reports(client):
    logger.info("ШАГ 3: Запрос и обновление отчетов...")
    try:
        headers = {'X-API-Key': REPORTS_API_KEY, 'Content-Type': 'application/json'}
        
        report_configs = {
            "filed": {"path": PATHS["report_filed"], "url": API_URLS["update_report_filed"]},
            "clean": {"path": PATHS["report_clean"], "url": API_URLS["update_report_clean"]}
        }

        # Самая ранняя дата, которую мы будем запрашивать (3 дня назад)
        earliest_date = datetime.now() - timedelta(days=7)

        for report_name, config in report_configs.items():
            last_known_date = None
            
            # Пытаемся прочитать последнюю валидную дату из файла
            if os.path.exists(config["path"]):
                try:
                    with open(config["path"], 'r', encoding='utf-8') as f:
                        lines = [line for line in f.read().strip().split('\n') if line]
                    if lines:
                        # Идем с конца файла, чтобы найти последнюю валидную запись
                        for i in range(len(lines) - 1, -1, -1):
                            try:
                                last_entry = json.loads(lines[i])
                                last_wagon = last_entry[-1]
                                if 'pps_create' in last_wagon and last_wagon['pps_create']:
                                    last_known_date = datetime.fromisoformat(last_wagon['pps_create'].split('+')[0])
                                    break # Нашли, выходим
                            except (json.JSONDecodeError, IndexError, TypeError):
                                continue # Если строка битая, ищем дальше
                except Exception as e:
                    logger.warning(f"Не удалось прочитать файл {config['path']} ({e}).")
            
            # Выбираем, какую дату использовать для запроса
            final_date_to_request = last_known_date
            if not final_date_to_request or final_date_to_request < earliest_date:
                final_date_to_request = earliest_date
                logger.info(f"Дата в файле '{report_name}' отсутствует или слишком старая. Используем дату по умолчанию.")
            
            start_date_str = final_date_to_request.strftime('%Y-%m-%dT%H:%M:%S')
            
            logger.info(f"Отправка запроса на {config['url']} за данными отчета '{report_name}' после {start_date_str}")
            
            payload = {"last_interval_end": start_date_str}
            response = await client.post(config['url'], headers=headers, json=payload, timeout=60.0)
            response.raise_for_status()

            # Обрабатываем ответ и дописываем в файл
            apiData = response.json()
            if apiData and apiData.get('success') and isinstance(apiData.get('data'), list) and len(apiData['data']) > 0:
                new_lines = [json.dumps(entry) for entry in apiData['data']]
                # Проверяем, пустой ли файл, перед добавлением \n
                file_is_empty = not os.path.exists(config['path']) or os.path.getsize(config['path']) == 0
                content_to_append = ('' if file_is_empty else '\n') + '\n'.join(new_lines)
                
                async with aiofiles.open(config['path'], mode='a', encoding='utf-8') as f:
                    await f.write(content_to_append)
                logger.info(f"Успешно добавлено {len(new_lines)} новых строк в файл {config['path']}")
            else:
                logger.info(f"Внешний API ({report_name}) вернул 0 новых записей.")

        return True
    except Exception as e:
        logger.error(f"Непредвиденная ошибка при обновлении отчетов: {e}", exc_info=True)
        return False

async def step4_enrich_with_reports():
    logger.info("ШАГ 4: Запуск обогащения данных из отчетов...")
    return await run_script("wagons_state_up.py") 

async def step5_fetch_gu2_status(client):
    logger.info("ШАГ 5: Запрос данных gu2-status-nmtp...")
    try:
        response = await client.get(API_URLS["gu2_status"], timeout=60.0)
        response.raise_for_status()
        
        async with aiofiles.open(PATHS["gu2_raw"], mode='w', encoding='utf-8') as f:
            await f.write(response.text)
            
        logger.info(f"Данные успешно сохранены в {PATHS['gu2_raw']}")
        return True
    except httpx.RequestError as e:
        logger.error(f"Ошибка сети при запросе gu2-status: {e}")
        return False

async def step6_process_gu2_data():
    logger.info("ШАГ 6: Запуск обработки gu2_nmtp.json...")

    return await run_script("gu_nmtp.py")

async def step7_enrich_with_gu_data():
    logger.info("ШАГ 7: Запуск финального обогащения данными ГУ-2...")
    return await run_script("wagons_state_gu.py")

async def main():
    state = get_state()
    last_completed_step = state.get("last_completed_step", 0)
    
    # Проверка, не запущен ли уже процесс. Простая защита от двойного запуска.
    if last_completed_step != 0 and state.get("current_run_start_time"):
        start_time = datetime.fromisoformat(state["current_run_start_time"])
        if datetime.now() - start_time < timedelta(minutes=5): # Если прошлый запуск был менее 5 мин назад
            logger.warning(f"Обнаружен незавершенный процесс, запущенный в {start_time}. Пропускаю текущий запуск.")
            return

    logger.info(f"--- Новый запуск конвейера. Начинаем с шага {last_completed_step + 1} ---")
    state["current_run_start_time"] = datetime.now().isoformat()
    save_state(state)

    pipeline_steps = [
        step1_fetch_filed_cars,
        step2_process_filed_cars,
        step3_update_reports,
        step4_enrich_with_reports,
        step5_fetch_gu2_status,
        step6_process_gu2_data,
        step7_enrich_with_gu_data,
    ]

    async with httpx.AsyncClient() as client:
        for i, step_func in enumerate(pipeline_steps):
            step_number = i + 1
            if last_completed_step < step_number:
                # Передаем http клиент в шаги, которым он нужен
                if step_func in [step1_fetch_filed_cars, step3_update_reports, step5_fetch_gu2_status]:
                    success = await step_func(client)
                else:
                    success = await step_func()
                
                if success:
                    state["last_completed_step"] = step_number
                    save_state(state)
                else:
                    logger.critical(f"!!! Конвейер остановлен на шаге {step_number} из-за ошибки. !!!")
                    state["current_run_start_time"] = None # Сбрасываем для следующего запуска
                    save_state(state)
                    return # Прерываем выполнение

    logger.info("--- Весь конвейер успешно завершен. ---")
    # Сбрасываем состояние для следующего цикла
    save_state({"last_completed_step": 0, "current_run_start_time": None})


if __name__ == "__main__":
    # Проверка на наличие sacred файла. Это если что wagons_new.json, главный самый файл с которым работают диспетчера. Если его нет, работать бессмысленно.
    if not os.path.exists(PATHS["sacred_wagons_new"]):
        logger.error(f"Критическая ошибка: не найден основной файл {PATHS['sacred_wagons_new']}. Работа невозможна.")
    else:
        asyncio.run(main())