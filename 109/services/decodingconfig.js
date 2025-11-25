module.exports = {
    vag_id: {
        type: 'direct', // Указывает на прямой поиск по значению, а не по сегменту
        dictionary: 'vector_dict.nom_vag_view',
        idColumn: 'vag_id',
        nameColumn: 'nom_vag'
    },
    id_ship: {
        type: 'direct_number',
        positions: [27, 29], // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_ships', // Название таблицы справочника
        idColumn: 'id_ship',  // Имя колонки для ID 
        nameColumn: 'ship_name_en' // Имя колонки для имени 
    },
    stan_nazn_pere: {
        type: 'segment',
        positions: [30, 33], // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_stan', // Название таблицы справочника
        idColumn: 'id_stan',  // Имя колонки для ID 
        nameColumn: 'stan_name' // Имя колонки для имени 
    },
    gruzpol_pere: {
        type: 'segment',
        positions: [34, 35],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_gruzpol', // Название таблицы справочника
        idColumn: 'id_gruzpol',           // Имя колонки для ID 
        nameColumn: 'gruzpol_name'        // Имя колонки для имени 
    },
    tenant: {
        type: 'segment',
        positions: [36, 37],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_tenant', // Название таблицы справочника
        idColumn: 'id_tenant',           // Имя колонки для ID 
        nameColumn: 'tenant_name'        // Имя колонки для имени 
    },
    owner: {
        type: 'segment',
        positions: [38, 39],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_owner', // Название таблицы справочника
        idColumn: 'id_owner',           // Имя колонки для ID 
        nameColumn: 'owner_name'        // Имя колонки для имени 
    },
    gruzotpr: {
        type: 'segment',
        positions: [47, 48],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_gruzotpr', // Название таблицы справочника
        idColumn: 'id_gruzotpr',           // Имя колонки для ID 
        nameColumn: 'gruzotpr_name'        // Имя колонки для имени 
    },
    gruzpol: {
        type: 'segment',
        positions: [49, 50],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_gruzpol', // Название таблицы справочника
        idColumn: 'id_gruzpol',           // Имя колонки для ID 
        nameColumn: 'gruzpol_name'        // Имя колонки для имени 
    },
    stan_nach: {
        type: 'segment',
        positions: [53, 56],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_stan', // Название таблицы справочника
        idColumn: 'id_stan',           // Имя колонки для ID 
        nameColumn: 'stan_name'        // Имя колонки для имени 
    },
    stan_nazn: {
        type: 'segment',
        positions: [59, 62],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_stan', // Название таблицы справочника
        idColumn: 'id_stan',           // Имя колонки для ID 
        nameColumn: 'stan_name'        // Имя колонки для имени 
    },
    stan_op: {
        type: 'segment',
        positions: [65, 68],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_stan', // Название таблицы справочника
        idColumn: 'id_stan',           // Имя колонки для ID
        nameColumn: 'stan_name'        // Имя колонки для имени
    },
    kop_v: {
        type: 'segment',
        positions: [78, 80],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_op_v', // Название таблицы справочника
        idColumn: 'id_kop_v',           // Имя колонки для ID
        nameColumn: 'kop_v_name'        // Имя колонки для имени
    },
    kop_p: {
        type: 'segment',
        positions: [81, 83],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_op_p', // Название таблицы справочника
        idColumn: 'id_kop_p',           // Имя колонки для ID
        nameColumn: 'kop_p_name'        // Имя колонки для имени
    },
    kod_gjz_uch: {
        type: 'segment',
        positions: [88, 91],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_kod_grz', // Название таблицы справочника
        idColumn: 'id_kod_grz',           // Имя колонки для ID
        nameColumn: 'kod_grz_name'        // Имя колонки для имени
    },
    kod_gjz_vygr: {
        type: 'segment',
        positions: [92, 95],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_kod_grz', // Название таблицы справочника
        idColumn: 'id_kod_grz',           // Имя колонки для ID
        nameColumn: 'kod_grz_name'        // Имя колонки для имени
    },
    ves_grz: {
        type: 'segment',
        positions: [96, 100],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_ves_grz', // Название таблицы справочника
        idColumn: 'id_ves_grz',           // Имя колонки для ID
        nameColumn: 'ves_grz'        // Имя колонки для имени
    },
    index_poezd: {
        type: 'segment',
        positions: [101, 105],            // Позиции в строке для расшифровки
        dictionary: 'vector_dict.sp_index_poezd', // Название таблицы справочника
        idColumn: 'id_index_poezd',           // Имя колонки для ID
        nameColumn: 'index_poezd'        // Имя колонки для имени
    },
        date_nach: {
        type: 'date', // Указываем специальный тип для даты
        positions: [151, 159] // Сегменты для извлечения
    }

    // тут будут другие справочники
};