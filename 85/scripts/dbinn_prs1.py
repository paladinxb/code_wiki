from image_db_processor import DataProcessor
from config import PROCESS_CONFIGS

if __name__ == "__main__":
    # Выбираем конфигурацию для пирса
    prs_config = PROCESS_CONFIGS['prs']
    # Создаем и запускаем обработчик
    processor = DataProcessor(prs_config)
    processor.run()