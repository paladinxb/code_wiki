# Для скрипта обновления справочников в базе вектора
ATTRIBUTES_MAPPING = {
    "at_dis": [
        {"attribute": "INDEX_POEZD", "table": "vector_dict.sp_index_poezd", "column": "index_poezd"},
        {"attribute": "GRUZOTPR_OKPO", "table": "vector_dict.sp_gruzotpr", "column": "gruzotpr_okpo"},
        {"attribute": "NOM_NAK", "table": "vector_dict.sp_invoice", "column": "invoice_name"}
    ],
    "nmtp_dis": [
        {"attribute": "INDEX_POEZD", "table": "vector_dict.sp_index_poezd", "column": "index_poezd"},
        {"attribute": "GRUZOTPR_OKPO", "table": "vector_dict.sp_gruzotpr", "column": "gruzotpr_okpo"},
        {"attribute": "NOM_NAK", "table": "vector_dict.sp_invoice", "column": "invoice_name"}
    ],
    "ut_emd_dis": [
        {"attribute": "index", "table": "vector_dict.sp_index_poezd", "column": "index_poezd"},
        {"attribute": "otpr_number", "table": "vector_dict.sp_invoice", "column": "invoice_name"},
        {"attribute": "okpootpr", "table": "vector_dict.sp_gruzotpr", "column": "gruzotpr_okpo"}
    ],
    "gut_emd_dis": [
        {"attribute": "index", "table": "vector_dict.sp_index_poezd", "column": "index_poezd"},
        {"attribute": "otpr_number", "table": "vector_dict.sp_invoice", "column": "invoice_name"},
        {"attribute": "okpootpr", "table": "vector_dict.sp_gruzotpr", "column": "gruzotpr_okpo"}
    ],
    "invoice_files": {
        "attributes_to_read": [
            # Указываем, что для таблицы sp_tenant нужно брать ОКПО из carTenantOKPO и имя из carTenantName
            {
                "okpo_attr": "carTenantOKPO", 
                "name_attr": "carTenantName",
                "table": "vector_dict.sp_tenant", 
                "okpo_column": "tenant_okpo",
                "name_column": "tenant_name"
            },
            # То же самое для таблицы sp_owner
            {
                "okpo_attr": "carOwnerOKPO", 
                "name_attr": "carOwnerName",
                "table": "vector_dict.sp_owner", 
                "okpo_column": "owner_okpo",
                "name_column": "owner_name"
            }
        ],
    },
    "pps_files": [
        {
            "type": "pps_mapping",
            "table": "vector_dict.sp_pps",
            "number_attr": "number",
            "number_column": "pps_number",
            "type_attr": "oper_type",
            "type_column": "pps_type",
            "path_owner_attr": "path_owner_name",
            "path_owner_column": "path_owner",
            "station_attr": "railway_station_name",
            "station_column": "station_path_owner",
            "get_in_date_column": "get_in_date",    # Название столбца в БД для даты подачи
            "get_out_date_column": "get_out_date"   # Название столбца в БД для даты уборки
        }
    ]
}   

# Шаг 2: Создаем финальный CONFIG с новой, более надежной структурой.
CONFIG = {
    'folders_to_watch': [
        {
            'path': '/home/esat/services/jsontoesatm',
            'file_types': {
                # ЧИСТЫЙ КЛЮЧ: { паттерн для поиска, настройки маппинга }
                'at_dis': {
                    'pattern': 'at_dis*.json',
                    'mappings': ATTRIBUTES_MAPPING.get('at_dis', [])
                },
                'nmtp_dis': {
                    'pattern': 'nmtp_dis*.json',
                    'mappings': ATTRIBUTES_MAPPING.get('nmtp_dis', [])
                },
                'gut_emd_dis': {
                    'pattern': 'gut_emd_dis*.json',
                    'mappings': ATTRIBUTES_MAPPING.get('gut_emd_dis', [])
                },
                'ut_emd_dis': {
                    'pattern': 'ut_emd_dis*.json',
                    'mappings': ATTRIBUTES_MAPPING.get('ut_emd_dis', [])
                },
                'at_pps': {
                    'pattern': 'at_pps_*.json',
                    'mappings': ATTRIBUTES_MAPPING.get('pps_files', [])
                },
                'nmtp_pps': {
                    'pattern': 'nmtp_pps_*.json',
                    'mappings': ATTRIBUTES_MAPPING.get('pps_files', []) 
                }
            }
        },
        {
            'path': '/home/esat/services/invoice_storage',
            'file_types': {
                'invoice_files': {
                    'pattern': '*.json',
                    'mappings': ATTRIBUTES_MAPPING.get('invoice_files', {}).get('attributes_to_read', [])
                }
            }
        }
    ]
}