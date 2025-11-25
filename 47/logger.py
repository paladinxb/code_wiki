import logging
import os
import inspect
from logging.handlers import TimedRotatingFileHandler

# Путь к логам по умолчанию можно вынести в константу
LOG_PATH = "D:/49/logs"

def get_logger(log_file=None, log_path=LOG_PATH, backup_count=3):
    """
    Настраивает и возвращает логгер с ротацией.
    Имя логгера и файла генерируется автоматически по имени вызывающего скрипта,
    если `log_file` не указан явно.

    :param log_file: (Опционально) Имя файла лога.
    :param log_path: (Опционально) Папка для хранения логов.
    :param backup_count: (Опционально) Количество хранимых старых логов.
    :return: Сконфигурированный объект логгера.
    """
    # Автоматически получаем имя файла, который вызвал эту функцию
    caller_filename = inspect.stack()[1].filename
    logger_name = os.path.splitext(os.path.basename(caller_filename))[0]

    # Если имя файла лога не задано, создаем его на основе имени скрипта
    if log_file is None:
        log_file = f"{logger_name}.log"

    logger = logging.getLogger(logger_name)
    
    # Если логгер уже настроен, просто возвращаем его
    if logger.hasHandlers():
        return logger
    
    logger.setLevel(logging.INFO)

    # Создаем папку для логов с проверкой на существование
    os.makedirs(log_path, exist_ok=True)

    formatter = logging.Formatter(
        '%(levelname)s - %(asctime)s - %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S'
    )
    
    full_log_path = os.path.join(log_path, log_file)
    handler = TimedRotatingFileHandler(
        full_log_path,
        when='midnight',
        interval=1,
        backupCount=backup_count,
        encoding='utf-8'
    )
    handler.setFormatter(formatter)

    logger.addHandler(handler)

    return logger