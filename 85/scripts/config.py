import os

# Подключение к БД
DB_CONFIG = {
    'host': 'localhost',
    'database': 'tedi',
    'user': 'client1',
    'password': 'AT@85ted',
    'port': '5486'
}

DB_CONFIG_2 = {
    'host': 'localhost',
    'database': 'tedi',
    'user': 'client2',
    'password': 'GUT@85ted',
    'port': '5486'
}

# Настройки схемы и часового пояса
SCHEMA_NAME = 'client1'
TIMEZONE = 'Etc/GMT-10'
LOG_BACKUP_COUNT = 2

# Настройки процессов для каждой камеры
PROCESS_CONFIGS = {
    # ------------------- ПИРС (PRS) -------------------
    'prs': {
        'db_config': DB_CONFIG,
        'schema_name': SCHEMA_NAME,
        'table_name': 't_data_pier',
        'json_path': '/opt/myserver/metaimg/prs1.json',
        'log_path': './logs/dbinn_prs1.log',
        'last_img_path': './last_prs_img',
        'log_backup_count': LOG_BACKUP_COUNT,
        'timezone': TIMEZONE,
        'sleep_interval': 3,
        'mapper_type': 'prs',  # Уникальный тип маппера для сложной логики
        'wagon_number_required': False, # для камер, распознающих объекты, а не номера, нужно указывать
        'field_mapping': {
            'filename': 'image_name',
            'timestamp': 'image_time',
            'group': 'cam_group',
            'video_present': 'video_present',
            'detect': 'detect',
            'detections': {
                'ship rear': 'ship_rear',
                'ship front': 'ship_front',
                'train': 'put_1_loco',
                'container': 'put_1_cont'
            }
        },
        'constant_values': {
            'cam_number': 0,
            'pier_n1': 0,
            'pier_n2': 0,
            'put_2_loco': 0,
            'put_3_loco': 0,
            'put_2_cont': 0,
            'put_3_cont': 0,
            'ship_far': 0,
            'ship_near': 0,
            'ship_n1': 0,
            'ship_n2': 0
        }
    },
    
    # ------------------- ПУТЬ 1, КАМЕРА 73 -------------------
    'put1_73': {
        'db_config': DB_CONFIG,
        'schema_name': SCHEMA_NAME,
        'table_name': 't_data_put1_73',
        'json_path': '/opt/myserver/metaimg/73.json',
        'log_path': './logs/dbinn_put1_73.log',
        'last_img_path': './last_put1_73_img',
        'log_backup_count': LOG_BACKUP_COUNT,
        'timezone': TIMEZONE,
        'sleep_interval': 3,
        'mapper_type': 'generic', # Стандартный тип маппера
        'field_mapping': {
            'group': 'cam_group',
            'timestamp': 'image_time',
            'detections': {
                'wagon_number': 'wagon_number',
                'confidence': 'confidence',
                'proc_time': 'proc_time',
                'status': 'status'
            },
            'video_present': 'video_present',
            'detect': 'detect',
            'sourse_video': 'source_video',
            'originalName': 'image_name'
        },
        'constant_values': {
            'cam_number': 73
        }
    },
    
    # ------------------- ПУТЬ 1, КАМЕРА 76 -------------------
    'put1_76': {
        'db_config': DB_CONFIG,
        'schema_name': SCHEMA_NAME,
        'table_name': 't_data_put1_76',
        'json_path': '/opt/myserver/metaimg/76.json',
        'log_path': './logs/dbinn_put1_76.log',
        'last_img_path': './last_put1_76_img',
        'log_backup_count': LOG_BACKUP_COUNT,
        'timezone': TIMEZONE,
        'sleep_interval': 7,
        'mapper_type': 'generic', # Стандартный тип маппера
        'field_mapping': {
            'group': 'cam_group',
            'timestamp': 'image_time',
            'detections': {
                'wagon_number': 'wagon_number',
                'confidence': 'confidence',
                'proc_time': 'proc_time',
                'status': 'status'
            },
            'video_present': 'video_present',
            'detect': 'detect',
            'sourse_video': 'source_video',
            'originalName': 'image_name'
        },
        'constant_values': {
            'cam_number': 76
        }
    },

    # ------------------- ПУТЬ 1, КАМЕРА 75 СВЕРХУ -------------------
        'put1_75': {
        'db_config': DB_CONFIG,
        'schema_name': SCHEMA_NAME,
        'table_name': 't_data_put1_75',
        'json_path': '/opt/myserver/metaimg/75.json',
        'log_path': './logs/dbinn_put1_75.log',
        'last_img_path': './last_put1_75_img',
        'log_backup_count': LOG_BACKUP_COUNT,
        'timezone': TIMEZONE,
        'sleep_interval': 3,
        'mapper_type': 'generic',  # Стандартный тип маппера
        'wagon_number_required': False, # для камер, распознающих объекты, а не номера, нужно указывать
        'field_mapping': {
            'filename': 'image_name',
            'timestamp': 'image_time',
            'group': 'cam_group',
            'detections': {
                'wagon_empty': 'wagon_empty',
                'wagon_full': 'wagon_full',
                'container': 'container',
                'confidence': 'confidence'
            },
            'video_present': 'video_present',
            'detect': 'detect',
            'sourse_video': 'source_video'
        },
        'constant_values': {
            'cam_number': 75
        }
    },

    # ------------------- ПУТЬ 2, КАМЕРА 74 -------------------
        'put2_74': {
        'db_config': DB_CONFIG,
        'schema_name': SCHEMA_NAME,
        'table_name': 't_data_put2_74',
        'json_path': '/opt/myserver/metaimg/74.json',
        'log_path': './logs/dbinn_put2_74.log',
        'last_img_path': './last_put2_74_img',
        'log_backup_count': LOG_BACKUP_COUNT,
        'timezone': TIMEZONE,
        'sleep_interval': 3,
        'mapper_type': 'generic', # Стандартный тип маппера
        'field_mapping': {
            'group': 'cam_group',
            'timestamp': 'image_time',
            'detections': {
                'wagon_number': 'wagon_number',
                'confidence': 'confidence',
                'proc_time': 'proc_time',
                'status': 'status'
            },
            'video_present': 'video_present',
            'detect': 'detect',
            'sourse_video': 'source_video',
            'originalName': 'image_name'
        },
        'constant_values': {
            'cam_number': 74
        }
    },

    # ------------------- ПУТЬ 2, КАМЕРА 86 -------------------
        'put2_86': {
        'db_config': DB_CONFIG,
        'schema_name': SCHEMA_NAME,
        'table_name': 't_data_put2_86',
        'json_path': '/opt/myserver/metaimg/86.json',
        'log_path': './logs/dbinn_put2_86.log',
        'last_img_path': './last_put2_86_img',
        'log_backup_count': LOG_BACKUP_COUNT,
        'timezone': TIMEZONE,
        'sleep_interval': 7,
        'mapper_type': 'generic', # Стандартный тип маппера
        'field_mapping': {
            'group': 'cam_group',
            'timestamp': 'image_time',
            'detections': {
                'wagon_number': 'wagon_number',
                'confidence': 'confidence',
                'proc_time': 'proc_time',
                'status': 'status'
            },
            'video_present': 'video_present',
            'detect': 'detect',
            'sourse_video': 'source_video',
            'originalName': 'image_name'
        },
        'constant_values': {
            'cam_number': 86
        }
    },

    # ------------------- ПУТЬ 2, КАМЕРА 72 СВЕРХУ -------------------
        'put2_72': {
        'db_config': DB_CONFIG,
        'schema_name': SCHEMA_NAME,
        'table_name': 't_data_put2_72',
        'json_path': '/opt/myserver/metaimg/72.json',
        'log_path': './logs/dbinn_put2_72.log',
        'last_img_path': './last_put2_72_img',
        'log_backup_count': LOG_BACKUP_COUNT,
        'timezone': TIMEZONE,
        'sleep_interval': 3,
        'mapper_type': 'generic',  # Стандартный тип маппера
        'wagon_number_required': False, # для камер, распознающих объекты, а не номера, нужно указывать
        'field_mapping': {
            'filename': 'image_name',
            'timestamp': 'image_time',
            'group': 'cam_group',
            'detections': {
                'wagon_empty': 'wagon_empty',
                'wagon_full': 'wagon_full',
                'container': 'container',
                'confidence': 'confidence'
            },
            'video_present': 'video_present',
            'detect': 'detect',
            'sourse_video': 'source_video'
        },
        'constant_values': {
            'cam_number': 72
        }
    }
}