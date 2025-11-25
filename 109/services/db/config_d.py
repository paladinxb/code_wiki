import os

# Таблицы ОТКУДА берутся данные для d_data
SOURCE_TABLES = [
    "t_data_attis",
    "t_data_nmtp"
]

# Table and schema configurations
TABLE_CONFIG = {
    "source_schema": "vector_data",
    "source_table": "t_data_attis",
    "target_table_prefix": "d_data_",
    "numeric_value_length": 200,
    "vag_id_offset": 50000000,
    "table_index_divisor": 1000000,
    "columns": [
        "nom_vag", "dor_nach", "dor_nazn", "dor_rasch", "stan_nach", 
        "stan_nazn", "stan_op", "kop_v", "kop_p", "date_op", "date_nach", 
        "date_kon", "date_prib", "date_otpr", "date_dostav", "kod_grz_uch", 
        "kod_grz_vygr", "ves_grz", "gruzpol", "gruzotpr", "prob_grj", "prob_por", 
        "nom_poezd", "rod_vag_uch","index_poezd", "npp_vag", "ppv_mest", "ppv_tranz", 
        "ppv_por", "ppv_gruj", "ppv_nrp", "ppv_rp", "vnrp_neisp", "nom_nak", 
        "rasst_ob", "rasst_stan_nazn", "prost_dn", "prost_ch", "prost_min", 
        "norma_km", "ostatok", "owner", "tenant", "date_prognoz"
        ]  # Список столбцов для выборки
}

# Segment generation configurations
SEGMENT_CONFIG = {
    "segments": [
        {"name": "pps_poz", "position": 10, "length": 2},
        {"name": "pps_id", "position": 15, "length": 5},
        {"name": "date_prognoz", "position": 25, "length": 9},
        {"name": "tenant", "position": 36, "length": 2, "no_overwright": True},
        {"name": "owner", "position": 38, "length": 2, "no_overwright": True},
        {"name": "vnrp_neisp", "position": 39, "length": 1},
        {"name": "ppv_rp", "position": 40, "length": 1},
        {"name": "ppv_nrp", "position": 41, "length": 1},
        {"name": "ppv_mest", "position": 42, "length": 1},
        {"name": "ppv_tranz", "position": 43, "length": 1},
        {"name": "ppv_por", "position": 44, "length": 1},
        {"name": "ppv_gruj", "position": 45, "length": 1},
        {"name": "gruzotpr", "position": 47, "length": 2},
        {"name": "gruzpol", "position": 49, "length": 2},
        {"name": "dor_nach", "position": 51, "length": 2},
        {"name": "stan_nach", "position": 55, "length": 4},
        {"name": "dor_nazn", "position": 57, "length": 2},
        {"name": "stan_nazn", "position": 61, "length": 4},
        {"name": "dor_rasch", "position": 63, "length": 2},
        {"name": "stan_op", "position": 67, "length": 4},
        {"name": "date_op", "position": 76, "length": 9},        
        {"name": "kop_v", "position": 79, "length": 3},
        {"name": "kop_p", "position": 82, "length": 3},
        {"name": "date_dostav", "position": 86, "length": 4},
        {"name": "kod_grz_uch", "position": 90, "length": 4},
        {"name": "kod_grz_vygr", "position": 94, "length": 4},
        {"name": "ves_grz", "position": 99, "length": 5},
        {"name": "index_poezd", "position": 104, "length": 5},
        {"name": "nom_poezd", "position": 108, "length": 4},
        {"name": "npp_vag", "position": 111, "length": 3},
        {"name": "rod_vag_uch", "position": 112, "length": 1},
        {"name": "nom_nak", "position": 118, "length": 6},
        {"name": "rasst_ob", "position": 122, "length": 4},
        {"name": "rasst_stan_nazn", "position": 126, "length": 4},
        {"name": "prost_dn", "position": 128, "length": 2},
        {"name": "prost_ch", "position": 130, "length": 2},
        {"name": "prost_min", "position": 132, "length": 2},
        {"name": "prob_grj", "position": 143, "length": 6},
        {"name": "prob_por", "position": 149, "length": 6},
        {"name": "date_nach", "position": 158, "length": 9},
        {"name": "date_kon", "position": 167, "length": 9},
        {"name": "date_prib", "position": 176, "length": 9},
        {"name": "date_otpr", "position": 185, "length": 9},
        {"name": "norma_km", "position": 191, "length": 6},
        {"name": "ostatok", "position": 198, "length": 7},
    ],
    "prefix_value": "1",
    "suffix_value": "1",
    "special_rules": {
        "status_flag": { 
            "position": 1,
            "protected_values": ["3"],
            "source_column": "date_kon",
            "value_if_present": "2",
            "value_if_absent": "1"
        }
    }    
}

# для обновления из ГУ-45
PPS_UPDATE_CONFIG = {
    # Легко добавить новые операции: "окончание рейса": "5"
    "operation_to_status_map": {
        "подачу": "3",
        "уборку": "4"
    },
    
    # 2. Описание сегмента, куда записывать статус.
    "status_segment": {
        "position": 1, 
        "length": 1
    },
    "additional_segments": [
        {
            "name": "order_number",  # Это имя будет искаться в JSON-данных вагона
            "position": 9,           # Позиция для pps_poz
            "length": 2,
            "default": "0"           # Значение по умолчанию
        }
    ]
}

# SQL query templates
SQL_QUERIES = {
    "select_source": """
        SELECT {columns}
        FROM {source_schema}.{source_table};
    """,
    "select_numeric_value": """
        SELECT numeric_value 
        FROM {table_name}
        WHERE vag_id = %s;
    """,
    "insert_data": """
        INSERT INTO {table_name} (vag_id, numeric_value)
        VALUES %s;
    """,
    "update_data": """
        UPDATE {table_name}
        SET numeric_value = %s
        WHERE vag_id = %s;
    """,
    "update_data_batch": """
        UPDATE {table_name} AS t
        SET numeric_value = v.numeric_value
        FROM (VALUES %s) AS v (numeric_value, vag_id)
        WHERE t.vag_id = v.vag_id;
    """,
        "insert_history": """
        INSERT INTO vector_data.d_data_history (vag_id, numeric_value)
        VALUES %s;
    """,
    "select_numeric_value_batch": "SELECT vag_id, numeric_value FROM {table_name} WHERE vag_id IN %s",
    "update_data_batch": "UPDATE {table_name} SET numeric_value = data.numeric_value FROM (VALUES %s) AS data(numeric_value, vag_id) WHERE {table_name}.vag_id = data.vag_id"
}