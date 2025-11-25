from image_db_processor import DataProcessor
from config import PROCESS_CONFIGS

if __name__ == "__main__":
    # Выбираем конфигурацию для камеры 76
    put1_76_config = PROCESS_CONFIGS['put1_76']
    # Создаем и запускаем обработчик
    processor = DataProcessor(put1_76_config)
    processor.run()