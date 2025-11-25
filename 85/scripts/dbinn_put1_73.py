from image_db_processor import DataProcessor
from config import PROCESS_CONFIGS

if __name__ == "__main__":
    # Выбираем конфигурацию для камеры 73
    put1_73_config = PROCESS_CONFIGS['put1_73']
    # Создаем и запускаем обработчик
    processor = DataProcessor(put1_73_config)
    processor.run()