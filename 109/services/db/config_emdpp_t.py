CONFIG = {
    "json_folder": "/home/esat/services/jsontoesatm",  # Путь к папке с JSON-файлами
    "log_folder": "/home/esat/logs",                   # Путь к папке для логов
    "db_params": {
        "dbname": "esat",
        "user": "vectorinn",
        "password": "Vect@109",
        "host": "localhost",
        "port": "6432"
    },
    "batch_size": 500,  # Размер пакета для обновления (можно увеличить)
    "target_table_nmtp": "vector_data.t_data_nmtp", # Целевая таблица для обновления данных по вагонам НМТП
    "target_table_attis": "vector_data.t_data_attis", # Целевая таблица для обновления по вагонам АТТИС
    "source_date_field": "vrempribprognoz", # Поле в JSON с датой прогноза
    "source_wagon_field": "number"     # Поле в JSON с номером вагона
}