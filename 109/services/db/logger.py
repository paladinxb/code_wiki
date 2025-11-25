import logging
import os
import sys

LOG_DIRECTORY = "/home/esat/logs"

class InfoFilter(logging.Filter):
    def filter(self, rec):
        return rec.levelno <= logging.INFO

def setup_logger(log_name):
    os.makedirs(LOG_DIRECTORY, exist_ok=True)
    log_file = os.path.join(LOG_DIRECTORY, f"{log_name}.log")

    logger = logging.getLogger(log_name)
    logger.setLevel(logging.INFO)

    if logger.hasHandlers():
        return logger

    # ПОДРОБНЫЙ форматтер для записи в файл
    file_formatter = logging.Formatter(
        "%(asctime)s [%(levelname)s]: [%(name)s] %(message)s",
        datefmt='%Y-%m-%d %H:%M:%S'
    )
    
    # ФОРМАТЕР для вывода в консоль (оркестратору)

    stream_formatter = logging.Formatter("%(message)s")

    # Хендлер для stdout (уровень INFO)
    stdout_handler = logging.StreamHandler(sys.stdout)
    stdout_handler.setFormatter(stream_formatter) # Используем минимальный форматтер
    stdout_handler.addFilter(InfoFilter())

    # Хендлер для stderr (уровень WARNING и выше)
    stderr_handler = logging.StreamHandler(sys.stderr)
    stderr_handler.setFormatter(stream_formatter) # Используем минимальный форматтер
    stderr_handler.setLevel(logging.WARNING)

    # Файловый хендлер (пишет все уровни в файл)
    file_handler = logging.FileHandler(log_file, encoding='utf-8')
    file_handler.setFormatter(file_formatter) # В файл пишем подробно

    logger.addHandler(stdout_handler)
    logger.addHandler(stderr_handler)
    logger.addHandler(file_handler)

    return logger