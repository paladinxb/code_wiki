from image_db_processor import DataProcessor
from config import PROCESS_CONFIGS

if __name__ == "__main__":
    # Выбираем конфигурацию для камеры 75
    put1_75_config = PROCESS_CONFIGS['put1_75']
    # Создаем и запускаем обработчик
    processor = DataProcessor(put1_75_config)
    processor.run()