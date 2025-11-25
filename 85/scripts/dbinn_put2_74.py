from image_db_processor import DataProcessor
from config import PROCESS_CONFIGS

if __name__ == "__main__":
    # Выбираем конфигурацию для камеры 74
    put1_74_config = PROCESS_CONFIGS['put2_74']
    # Создаем и запускаем обработчик
    processor = DataProcessor(put1_74_config)
    processor.run()