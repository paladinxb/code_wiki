from image_db_processor import DataProcessor
from config import PROCESS_CONFIGS

if __name__ == "__main__":
    # Выбираем конфигурацию для камеры 73
    put2_72_config = PROCESS_CONFIGS['put2_72']
    # Создаем и запускаем обработчик
    processor = DataProcessor(put2_72_config)
    processor.run()