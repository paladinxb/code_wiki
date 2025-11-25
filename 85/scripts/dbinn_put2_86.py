from image_db_processor import DataProcessor
from config import PROCESS_CONFIGS

if __name__ == "__main__":
    # Выбираем конфигурацию для камеры 86
    put1_86_config = PROCESS_CONFIGS['put2_86']
    # Создаем и запускаем обработчик
    processor = DataProcessor(put1_86_config)
    processor.run()