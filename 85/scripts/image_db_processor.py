import json
import os
import time
import logging
from logging.handlers import TimedRotatingFileHandler
from datetime import datetime, timedelta
import psycopg2
from dateutil import parser
from pytz import timezone

class DataProcessor:
    def __init__(self, config):
        """Инициализирует обработчик с конкретной конфигурацией."""
        self.config = config
        self.logger = self._setup_logging()
        self._cleanup_old_logs()

    def _setup_logging(self):
        """Настраивает логирование для экземпляра обработчика."""
        log_path = self.config['log_path']
        logger_name = log_path.replace('/', '_').replace('.', '_')
        logger = logging.getLogger(logger_name)

        if logger.hasHandlers():
            logger.handlers.clear()

        handler = TimedRotatingFileHandler(
            filename=log_path,
            when='midnight',
            backupCount=self.config['log_backup_count'],
            encoding='utf-8'
        )
        handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))
        
        logger.setLevel(logging.INFO)
        logger.addHandler(handler)
        
        return logger

    def _cleanup_old_logs(self):
        """Удаляет старые лог-файлы при запуске."""
        log_dir = os.path.dirname(self.config['log_path'])
        log_base = os.path.basename(self.config['log_path'])
        cutoff_time = datetime.now() - timedelta(days=self.config['log_backup_count'])
        
        if not os.path.exists(log_dir):
            return

        for filename in os.listdir(log_dir):
            if filename.startswith(log_base):
                filepath = os.path.join(log_dir, filename)
                try:
                    file_time = datetime.fromtimestamp(os.path.getmtime(filepath))
                    if file_time < cutoff_time:
                        os.remove(filepath)
                        self.logger.info(f"Удален старый лог: {filename}")
                except Exception as e:
                    self.logger.error(f"Ошибка обработки файла {filename}: {e}")

    def _handle_json_file(self, mode='r', data=None):
        """Читает или записывает данные в JSON-файл."""
        try:
            if mode == 'r':
                if not os.path.exists(self.config['json_path']):
                    return []
                with open(self.config['json_path'], 'r', encoding='utf-8') as f:
                    return json.load(f) or []
            else:
                with open(self.config['json_path'], 'w', encoding='utf-8') as f:
                    json.dump(data, f, indent=2, ensure_ascii=False)
                    self.logger.info(f"Данные сохранены. Осталось записей: {len(data)}")
        except (json.JSONDecodeError, FileNotFoundError) as e:
             self.logger.error(f"Ошибка чтения JSON: {e}. Файл может быть пуст или поврежден.")
             return [] # Возвращаем пустой список, чтобы избежать падения
        except Exception as e:
            self.logger.error(f"Ошибка работы с JSON: {e}")
            raise

    def _convert_time(self, timestamp_str):
        """Конвертирует строку времени в объект datetime с часовым поясом."""
        try:
            dt = parser.parse(timestamp_str)
            tz = timezone(self.config['timezone'])
            if dt.tzinfo is None:
                return dt.replace(tzinfo=tz)
            return dt.astimezone(tz)
        except Exception as e:
            self.logger.error(f"Ошибка конвертации времени: {e}")
            return None

    def _map_fields(self, entry):
        """Выбирает нужную функцию маппинга на основе конфигурации."""
        mapper_type = self.config.get('mapper_type', 'generic')
        if mapper_type == 'prs':
            return self._map_fields_prs(entry)
        else:
            return self._map_fields_generic(entry)

    def _map_fields_generic(self, entry):
        """Стандартный маппинг полей (для камер 73 и 76)."""
        mapped = {}
        mapped.update(self.config['constant_values'])
        
        for json_field, db_field in self.config['field_mapping'].items():
            if json_field not in entry:
                continue
            
            if isinstance(db_field, dict):
                if entry.get(json_field) and isinstance(entry[json_field], dict):
                    for nested_key, nested_db_field in db_field.items():
                        if nested_key in entry[json_field]:
                            mapped[nested_db_field] = entry[json_field][nested_key]
            else:
                value = entry[json_field]
                if json_field == 'timestamp':
                    value = self._convert_time(value)
                mapped[db_field] = value
        return mapped

    def _map_fields_prs(self, entry):
        """Специальный маппинг для данных с пирса (prs)."""
        mapped = {}
        mapped.update(self.config['constant_values'])

        for json_field, db_field in self.config['field_mapping'].items():
            if json_field not in entry:
                continue
            
            if isinstance(db_field, dict):
                for k, v in db_field.items():
                    if k in entry.get(json_field, {}):
                        mapped[v] = entry[json_field][k]
            else:
                value = entry[json_field]
                if json_field == 'timestamp':
                    value = self._convert_time(value)
                mapped[db_field] = value

        detections = entry.get('detections', {})
        wagon_empty = detections.get('wagon_empty', 0)
        wagon_full = detections.get('wagon_full', 0)

        def distribute_wagons(count, max_per_way=4):
            ways = []
            while count > 0:
                ways.append(min(count, max_per_way))
                count -= max_per_way
            return ways

        empty_distributed = distribute_wagons(wagon_empty)
        full_distributed = distribute_wagons(wagon_full)

        ways = {
            'put_1_empty': 0, 'put_1_full': 0, 'put_2_empty': 0,
            'put_2_full': 0, 'put_3_empty': 0, 'put_3_full': 0
        }
        for i, count in enumerate(empty_distributed[:3], 1): ways[f'put_{i}_empty'] = count
        for i, count in enumerate(full_distributed[:3], 1): ways[f'put_{i}_full'] = count
        mapped.update(ways)

        ship_move_json = detections.get('ship move', 0)
        crane_move = detections.get('crane', 0)
        ship_front = detections.get('ship front', 0)
        ship_rear = detections.get('ship rear', 0)
        
        is_ship_at_pier = 1 if ship_front == 1 or ship_rear == 1 else 0
        ship_nomove_value = 1 if ship_move_json == 0 and is_ship_at_pier == 1 else 0

        mapped.update({
            'ship_move': int(ship_move_json == 1),
            'ship_nomove': ship_nomove_value,
            'crane_move': int(crane_move == 1),
            'crane_nomove': int(crane_move == 0),
            'pier_full': is_ship_at_pier,
            'pier_empty': int(is_ship_at_pier == 0)
        })
        return mapped


    def _db_execute(self, query, params=None):
        """Выполняет SQL-запрос к базе данных."""
        try:
            with psycopg2.connect(**self.config['db_config']) as conn:
                with conn.cursor() as cursor:
                    cursor.execute(f"SET search_path TO {self.config['schema_name']};")
                    cursor.execute(query, params)
                    conn.commit()
            return True
        except psycopg2.Error as e:
            self.logger.error(f"Ошибка БД: {e}")
            return False

    def process(self):
        """Основной цикл обработки данных."""
        all_data = self._handle_json_file('r')
        if not all_data:
            self.logger.info("Нет данных для обработки")
            return

        try:
            # Сортируем по времени, чтобы всегда брать самую старую запись
            oldest_entry = min(all_data, key=lambda x: parser.parse(x['timestamp']))
        except (ValueError, TypeError) as e:
            self.logger.error(f"Не удалось распарсить timestamp в одной из записей: {e}")
            # Если не можем распарсить дату, безопасно удаляем первую запись в списке
            all_data.pop(0)
            self._handle_json_file('w', all_data)
            return

        # Получаем идентификатор файла для логирования
        file_identifier = oldest_entry.get('originalName', oldest_entry.get('source_file', 'N/A'))
        
        # Проверяем, нужно ли требовать номер вагона для этой конфигурации.
        is_wagon_required = self.config.get('wagon_number_required', True)

        # Если номер вагона требуется, выполняем проверку.
        if is_wagon_required:
            wagon_number = oldest_entry.get('detections', {}).get('wagon_number', '')
            if not wagon_number: # Проверяем, что строка не пустая
                self.logger.info(f"Пропуск записи с пустым номером вагона: {file_identifier}")
                all_data.remove(oldest_entry)
                self._handle_json_file('w', all_data)
                return


        self.logger.info(f"Обработка записи: {file_identifier}")
        
        mapped_data = self._map_fields(oldest_entry)
        
        # Проверка, что время сконвертировалось успешно
        if 'image_time' in mapped_data and mapped_data['image_time'] is None:
            self.logger.error(f"Пропуск записи {file_identifier} из-за ошибки конвертации времени.")
            all_data.remove(oldest_entry)
            self._handle_json_file('w', all_data)
            return

        columns = ', '.join([f'"{k}"' for k in mapped_data.keys()])
        values = list(mapped_data.values())
        placeholders = ', '.join(['%s'] * len(values))
        
        query = f"INSERT INTO {self.config['table_name']} ({columns}) VALUES ({placeholders})"
        
        if self._db_execute(query, values):
            all_data.remove(oldest_entry)
            self._handle_json_file('w', all_data)
            self.logger.info("Запись успешно обработана")
        else:
            self.logger.error("Ошибка вставки в БД. Запись сохранена для повторной попытки.")

    def run(self):
        """Запускает бесконечный цикл обработки."""
        self.logger.info(f"Запуск обработчика для таблицы {self.config['table_name']}")
        while True:
            try:
                self.process()
            except Exception as e:
                self.logger.error(f"Критическая ошибка в главном цикле: {e}", exc_info=True)
            
            time.sleep(self.config['sleep_interval'])