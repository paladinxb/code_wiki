import os

CONFIG = {
    "json_folder": "/home/esat/services/jsontoesatm",  # Путь к папке с JSON-файлами
    "log_folder": "/home/esat/logs",                   # Путь к папке для логов
    
    # Параметры для подключения к базе данных
    "db_params": {
        "dbname": "esat",
        "user": "vectorinn",                           # Пользователь для загрузки данных
        "password": "Vect@109",
        "host": "localhost",
        "port": "6432"
    },
    "pool_params": {
        "minconn": 1,
        "maxconn": 5 
    },

    "batch_size": 100,  # Размер пакета для вставки
    
    "table_mapping": {
        "NOM_VAG": {
            "column": "nom_vag", 
            "encrypt": False
        },
        "DOR_NACH": {
            "column": "dor_nach", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_dor",  # Таблица справочника
            "src_column": "dor_code",           # Столбец с кодом в справочнике
            "dst_column": "id_dor"              # Столбец с ID в справочнике
        },
        "NOM_NAK": {
            "column": "nom_nak", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_invoice",  # Таблица справочника
            "src_column": "invoice_name",           # Столбец с кодом в справочнике
            "dst_column": "id_invoice"              # Столбец с ID в справочнике
        },
        "ROD_VAG_UCH": {
            "column": "rod_vag_uch",
            "encrypt": True,
            "dict_table": "vector_dict.sp_rod_vag_uch",  # Таблица справочника
            "src_column": "rod_vag_uch_code",           # Столбец с кодом в справочнике
            "dst_column": "id_rod_vag"              # Столбец с ID в справочнике
        },
        "DOR_NAZN": {
            "column": "dor_nazn",
            "encrypt": True,
            "dict_table": "vector_dict.sp_dor",  # Таблица справочника
            "src_column": "dor_code",           # Столбец с кодом в справочнике
            "dst_column": "id_dor"              # Столбец с ID в справочнике
        },
        "DOR_RASCH": {
            "column": "dor_rasch",
            "encrypt": True,
            "dict_table": "vector_dict.sp_dor",  # Таблица справочника
            "src_column": "dor_code",           # Столбец с кодом в справочнике
            "dst_column": "id_dor"              # Столбец с ID в справочнике
        },
        "STAN_NACH": {
            "column": "stan_nach",
            "encrypt": True,
            "dict_table": "vector_dict.sp_stan",  # Таблица справочника
            "src_column": "stan_code",           # Столбец с кодом в справочнике
            "dst_column": "id_stan"              # Столбец с ID в справочнике
        },
        "STAN_NAZN": {
            "column": "stan_nazn",
            "encrypt": True,
            "dict_table": "vector_dict.sp_stan",  # Таблица справочника
            "src_column": "stan_code",           # Столбец с кодом в справочнике
            "dst_column": "id_stan"              # Столбец с ID в справочнике
        },
        "STAN_OP": {
            "column": "stan_op",
            "encrypt": True,
            "dict_table": "vector_dict.sp_stan",  # Таблица справочника
            "src_column": "stan_code",           # Столбец с кодом в справочнике
            "dst_column": "id_stan"              # Столбец с ID в справочнике
        },
        "KOP_VMD": {
            "column": "kop_v",
            "encrypt": True,
            "dict_table": "vector_dict.sp_op_v",  # Таблица справочника
            "src_column": "kop_v_code",           # Столбец с кодом в справочнике
            "dst_column": "id_kop_v"              # Столбец с ID в справочнике
        },
        "KOP_PMD": {
            "column": "kop_p",
            "encrypt": True,
            "dict_table": "vector_dict.sp_op_p",  # Таблица справочника
            "src_column": "kop_p_code",           # Столбец с кодом в справочнике
            "dst_column": "id_kop_p"              # Столбец с ID в справочнике
        },
        "DATE_OP": {
            "column": "date_op",
            "encrypt": False,
            "convert": "date_time"  # Комбинация даты и времени
        },
        "DATE_NACH": {
            "column": "date_nach",
            "encrypt": False,
            "convert": "date_time"  # Комбинация даты и времени
        },
        "DATE_KON": {
            "column": "date_kon",
            "encrypt": False,
            "convert": "date_time"  # Комбинация даты и времени
        },
        "DATE_PRIB": {
            "column": "date_prib",
            "encrypt": False,
            "convert": "date_time"  # Комбинация даты и времени
        },
        "DATE_OTPR": {
            "column": "date_otpr",
            "encrypt": False,
            "convert": "date_time"  # Комбинация даты и времени
        },
        "DATE_DOSTAV": {
            "column": "date_dostav",
            "encrypt": False,
            "convert": "date_time"  # Комбинация даты и времени
        },
        "KOD_GRZ_UCH": {
            "column": "kod_grz_uch",
            "encrypt": True,
            "dict_table": "vector_dict.sp_kod_grz",  # Таблица справочника
            "src_column": "kod_grz_code",           # Столбец с кодом в справочнике
            "dst_column": "id_kod_grz"              # Столбец с ID в справочнике
        },
        "KOD_GRZ_VYGR": {
            "column": "kod_grz_vygr", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_kod_grz",  # Таблица справочника
            "src_column": "kod_grz_code",           # Столбец с кодом в справочнике
            "dst_column": "id_kod_grz"              # Столбец с ID в справочнике
        },
        "VES_GRZ": {
            "column": "ves_grz", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_ves_grz",  # Таблица справочника
            "src_column": "ves_grz",           # Столбец с кодом в справочнике
            "dst_column": "id_ves_grz"              # Столбец с ID в справочнике
        },
        "GRUZPOL_OKPO": {
            "column": "gruzpol", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_gruzpol",  # Таблица справочника
            "src_column": "gruzpol_okpo",                # Столбец с кодом в справочнике
            "dst_column": "id_gruzpol",              # Столбец с ID в справочнике
            "strip_leading_zeros": True             # убирать ведущие нули при дешифровке
        },
        "GRUZOTPR_OKPO": {
            "column": "gruzotpr", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_gruzotpr",  # Таблица справочника
            "src_column": "gruzotpr_okpo",           # Столбец с кодом в справочнике
            "dst_column": "id_gruzotpr",             # Столбец с ID в справочнике
            "strip_leading_zeros": True             # убирать ведущие нули при дешифровке
        },
        "INDEX_POEZD": {
            "column": "index_poezd", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_index_poezd",  # Таблица справочника
            "src_column": "index_poezd",           # Столбец с кодом в справочнике
            "dst_column": "id_index_poezd"              # Столбец с ID в справочнике
        },
        "NOM_POEZD": {
            "column": "nom_poezd", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_nom_poezd",  # Таблица справочника
            "src_column": "nom_poezd_code",           # Столбец с кодом в справочнике
            "dst_column": "id_nom_poezd"              # Столбец с ID в справочнике
        },
        "NPP_VAG": {
            "column": "npp_vag", #колонка в t_data
            "encrypt": True,
            "dict_table": "vector_dict.sp_npp_vag",  # Таблица справочника
            "src_column": "npp_vag",           # Столбец с кодом в справочнике
            "dst_column": "id_npp_vag"              # Столбец с ID в справочнике
        },
        "PROB_GRJ": {
            "column": "prob_grj", #колонка в t_data
            "encrypt": False,
        },
        "PROB_POR": {
            "column": "prob_por", #колонка в t_data
            "encrypt": False,
        },
        "PPV_MEST": {
            "column": "ppv_mest", #колонка в t_data
            "encrypt": False,
        },
        "PPV_TRANZ": {
            "column": "ppv_tranz", #колонка в t_data
            "encrypt": False,
        },
        "PPV_POR": {
            "column": "ppv_por", #колонка в t_data
            "encrypt": False,
        },
        "PPV_GRUJ": {
            "column": "ppv_gruj", #колонка в t_data
            "encrypt": False,
        },
        "PPV_NRP": {
            "column": "ppv_nrp", #колонка в t_data
            "encrypt": False,
        },
        "PPV_RP": {
            "column": "ppv_rp", #колонка в t_data
            "encrypt": False,
        },
        "VNRP_NEISP": {
            "column": "vnrp_neisp", #колонка в t_data
            "encrypt": False,
        },
        "RASST_OB": {
            "column": "rasst_ob", #колонка в t_data
            "encrypt": False,
        },
        "RASST_STAN_NAZN": {
            "column": "rasst_stan_nazn", #колонка в t_data
            "encrypt": False,
        },
        "PROST_DN": {
            "column": "prost_ch", #колонка в t_data
            "encrypt": False,
        },
        "PROST_CH": {
            "column": "prost_dn", #колонка в t_data
            "encrypt": False,
        },
        "PROST_MIN": {
            "column": "prost_min", #колонка в t_data
            "encrypt": False,
        },
        "NORMA_KM": {
            "column": "norma_km", #колонка в t_data
            "encrypt": False,
        },
        "OSTATOK": {
            "column": "ostatok", #колонка в t_data
            "encrypt": False,
        }#,
        #"UNO_DOSYL": {
            #"column": "dosyl_nak", #колонка в t_data
            #"encrypt": True,
            #"dict_table": "vector_dict.sp_invoice",  # Таблица справочника
            #"src_column": "invoice_id",           # Столбец с кодом в справочнике
            #"dst_column": "id_invoice"              # Столбец с ID в справочнике
        #}        
    }
}