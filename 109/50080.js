const express = require('express');
// decodingConfig больше не нужен, так как мы перешли на View
const decodingConfig = require('./services/decodingconfig'); 
const { Pool } = require('pg');
const { exec } = require('child_process');
const winston = require('winston');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(express.json());
const PORT = 50080;

const scriptDir = '/home/esat/services/db';
const venvPath = path.join(scriptDir, '.venv');

// Настройка логгирования
const logDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.printf(info => `${info.timestamp} ${info.level}: ${info.message}`)
  ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({ filename: path.join(logDir, '50080.log') })
  ]
});

// Конфигурация подключения к PostgreSQL
const dbConfig = {
  user: 'vectorinn',
  host: 'localhost',
  database: 'esat',
  password: 'Vect@109',
  port: 6432
};

// Создаем пул подключений к базе данных
const pool = new Pool(dbConfig);

// Вспомогательная функция для логов SQL
async function queryDatabase(text, params) {
  try {
    const start = Date.now();
    const res = await pool.query(text, params);
    const duration = Date.now() - start;
    console.log('Executed query', { text, duration, rows: res.rowCount });
    return res;
  } catch (err) {
    console.error('Error executing query', err);
    throw err;
  }
};

// --- ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ДЛЯ ЗАПИСИ (PERE) ---

// Функция замены куска строки (для numeric_value)
function updateStringSegment(str, start, end, newValue) {
    const jsStart = start - 1;
    const length = end - jsStart;
    let strValue = String(newValue).trim();
    if (strValue.length > length) {
        strValue = strValue.slice(0, length);
    } else {
        strValue = strValue.padStart(length, '0');
    }
    return str.substring(0, jsStart) + strValue + str.substring(end);
}

// Функция поиска ID в справочнике по названию
async function findIdByName(config, value) {
    if (!value) return null;
    try {
        const query = `
            SELECT CAST(${config.idColumn} AS text) as id 
            FROM ${config.dictionary} 
            WHERE LOWER(${config.nameColumn}) = LOWER($1) 
            LIMIT 1
        `;
        const { rows } = await pool.query(query, [value]);
        return rows.length > 0 ? rows[0].id : null;
    } catch (e) {
        console.error(`Ошибка поиска ID для ${value}:`, e.message);
        return null;
    }
}

// --- ЗАПУСК PYTHON СКРИПТОВ ---
async function runPythonScript(scriptName, res) {
    const requestId = Date.now();
    const scriptPath = path.join(scriptDir, scriptName);

    if (!fs.existsSync(scriptPath)) {
        logger.warn(`[${requestId}] Script not found: ${scriptPath}`);
        return res.status(404).json({ status: 'error', message: 'Скрипт не найден' });
    }

    logger.info(`[${requestId}] Запуск скрипта: ${scriptName}`);

    const command = `
      cd ${scriptDir} && 
      source ${venvPath}/bin/activate && 
      python ${scriptPath} && 
      deactivate
    `;

    try {
        const { stdout, stderr } = await new Promise((resolve, reject) => {
            exec(command, { shell: '/bin/bash' }, (error, stdout, stderr) => {
                if (error) reject({ error, stdout, stderr });
                else resolve({ stdout, stderr });
            });
        });

        if (stderr) logger.warn(`[${requestId}] Script stderr: ${stderr}`);
        
        logger.info(`[${requestId}] Скрипт выполнен успешно.`);
        
        let responseData;
        try {
            responseData = JSON.parse(stdout);
        } catch (e) {
            responseData = stdout;
        }

        res.status(200).json({
            success: true,
            message: 'Скрипт успешно выполнен',
            data: responseData
        });

    } catch (error) {
        logger.error(`[${requestId}] Ошибка выполнения: ${error.message}`);
        res.status(500).json({
            success: false,
            error: 'Ошибка выполнения скрипта',
            details: error.stderr || error.message
        });
    }
}


// ============================================================
//                        МАРШРУТЫ API
// ============================================================

// --- 1. ЧТЕНИЕ ВАГОНОВ (MOVE) ---
app.get('/db/vector/move', async (req, res) => {
    const requestId = Date.now();
    const cacheFilePath = '/home/esat/tg_bot/dict/vector_move_cache.json';

    try {
        logger.info(`[${requestId}] START: GET /db/vector/move (View Mode + Filter)`);

        // ИСПРАВЛЕНО: Добавлено ::timestamp для корректного сравнения
        const simpleQuery = `
            SELECT * FROM vector_data.d_data_move_decoded 
            WHERE date_op::timestamp > NOW() - INTERVAL '45 days'
            ORDER BY date_op DESC;
        `;
        
        const { rows } = await pool.query(simpleQuery);
        logger.info(`[${requestId}] Запрос выполнен. Отфильтровано строк: ${rows.length}`);
        
        res.json(rows);

        // Сохранение кэша
        const dir = path.dirname(cacheFilePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFile(cacheFilePath, JSON.stringify(rows, null, 4), 'utf8', (err) => {
            if (err) logger.error(`[${requestId}] Ошибка записи кэша: ${err.message}`);
        });

    } catch (error) {
        logger.error(`[${requestId}] Ошибка /db/vector/move: ${error.message}`);
        res.status(500).json({ error: 'Internal server error', details: error.message });
    }
});
// временный api для карт, чтобы показывать не такие старые данные 
app.get('/db/vector/move_map', async (req, res) => {
    const requestId = Date.now();
    const cacheFilePath = '/home/esat/tg_bot/dict/vector_move_cache.json';

    try {
        logger.info(`[${requestId}] START: GET /db/vector/move (View Mode + Filter)`);

        // ИСПРАВЛЕНО: Добавлено ::timestamp для корректного сравнения
        const simpleQuery = `
            SELECT * FROM vector_data.d_data_move_decoded 
            WHERE date_op::timestamp > NOW() - INTERVAL '20 days'
            ORDER BY date_op DESC;
        `;
        
        const { rows } = await pool.query(simpleQuery);
        logger.info(`[${requestId}] Запрос выполнен. Отфильтровано строк: ${rows.length}`);
        
        res.json(rows);

        // Сохранение кэша
        const dir = path.dirname(cacheFilePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFile(cacheFilePath, JSON.stringify(rows, null, 4), 'utf8', (err) => {
            if (err) logger.error(`[${requestId}] Ошибка записи кэша: ${err.message}`);
        });

    } catch (error) {
        logger.error(`[${requestId}] Ошибка /db/vector/move: ${error.message}`);
        res.status(500).json({ error: 'Internal server error', details: error.message });
    }
});

// --- 2. ПЕРЕСТАНОВКА ВАГОНОВ (PERE) ---
app.post('/db/vector/pere', async (req, res) => {
    const requestId = Date.now();
    logger.info(`[${requestId}] POST /db/vector/pere. Start.`);

    const requests = Array.isArray(req.body) ? req.body : [req.body];
    const results = [];

    try {
        for (const request of requests) {
            const { nom_vag, ship_id, ...fieldsToUpdate } = request;
            
            if (!nom_vag) {
                results.push({ nom_vag: 'unknown', success: false, error: 'Нет номера вагона' });
                continue;
            }

            const client = await pool.connect();
            
            try {
                await client.query('BEGIN');

                // 1. Узнаем ID
                const idQuery = `SELECT vag_id FROM vector_dict.nom_vag_view WHERE nom_vag = $1 LIMIT 1`;
                const idResult = await client.query(idQuery, [String(nom_vag).trim()]);

                if (idResult.rows.length === 0) {
                    throw new Error(`Вагон ${nom_vag} не найден в справочнике.`);
                }

                const vagId = String(idResult.rows[0].vag_id);
                
                // 2. Ищем вагон во всех таблицах (1..60)
                let foundTable = null;
                let currentRow = null;

                for (let i = 1; i <= 60; i++) {
                    const tableName = `vector_data.d_data_${i}`;
                    try {
                        const checkQuery = `SELECT vag_id FROM ${tableName} WHERE vag_id = $1`;
                        const checkRes = await client.query(checkQuery, [vagId]);
                        
                        if (checkRes.rows.length > 0) {
                            foundTable = tableName;
                            const lockQuery = `SELECT numeric_value FROM ${tableName} WHERE vag_id = $1 FOR UPDATE`;
                            const lockRes = await client.query(lockQuery, [vagId]);
                            currentRow = lockRes.rows[0];
                            logger.info(`[${requestId}] Вагон ${nom_vag} НАЙДЕН в ${foundTable}`);
                            break;
                        }
                    } catch (tableError) {
                        if (tableError.code === '42P01') continue; // Таблицы нет - идем дальше
                    }
                }

                if (!foundTable) {
                    throw new Error(`Вагон ${nom_vag} не найден ни в одной таблице d_data_1...60`);
                }

                // 3. Обновляем данные
                let { numeric_value } = currentRow;
                if (!numeric_value) numeric_value = ''.padEnd(200, '0');

                if (ship_id !== undefined) {
                    const config = decodingConfig['id_ship'];
                    if (config && config.positions) {
                        const valToWrite = ship_id ? ship_id : 0;
                        numeric_value = updateStringSegment(numeric_value, config.positions[0], config.positions[1], valToWrite);
                    }
                }

                for (const [field, value] of Object.entries(fieldsToUpdate)) {
                    const config = decodingConfig[field];
                    if (!config || !config.dictionary) continue;

                    let codeToWrite = 0;
                    if (value) {
                        const foundId = await findIdByName(config, value);
                        if (foundId) codeToWrite = foundId;
                        else logger.warn(`[${requestId}] Код не найден для: ${value}`);
                    }
                    numeric_value = updateStringSegment(numeric_value, config.positions[0], config.positions[1], codeToWrite);
                }

                // 4. Сохраняем
                const updateQuery = `UPDATE ${foundTable} SET numeric_value = $1 WHERE vag_id = $2`;
                await client.query(updateQuery, [numeric_value, vagId]);

                await client.query('COMMIT');
                results.push({ nom_vag, success: true });

            } catch (err) {
                await client.query('ROLLBACK');
                logger.error(`[${requestId}] Ошибка вагона ${nom_vag}: ${err.message}`);
                results.push({ nom_vag, success: false, error: err.message });
            } finally {
                client.release();
            }
        }

        const successCount = results.filter(r => r.success).length;
        const overallStatus = successCount === requests.length ? 'success' : (successCount > 0 ? 'partial_success' : 'failed');
        res.json({ overall_status: overallStatus, results: results });

        // Обновляем View
        pool.query('REFRESH MATERIALIZED VIEW CONCURRENTLY vector_data.d_data_move_decoded').catch(() => {});

    } catch (error) {
        logger.error(`[${requestId}] Global error /pere: ${error.message}`);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- 3. ПРИБЫТИЕ (ARRIVE) ---
app.post('/db/vector/arrive', async (req, res) => {
  const requestId = Date.now();
  try {
    logger.info(`[${requestId}] POST /db/vector/arrive`, { body: req.body });
    
    const { wagon_numbers, gruzotpr, vez_grz, index_poezd } = req.body;

    if (!wagon_numbers && !gruzotpr && !vez_grz && !index_poezd) {
        return res.status(400).json({ success: false, error: 'Нет параметров поиска' });
    }

    const viewName = 'vector_data.d_data_arrive_decoded'; 
    let queryText = `SELECT * FROM ${viewName} WHERE 1=1`;
    const queryParams = [];
    let paramIndex = 1;

    if (gruzotpr) { queryText += ` AND gruzotpr = $${paramIndex++}`; queryParams.push(gruzotpr); }
    if (vez_grz) { queryText += ` AND ves_grz = $${paramIndex++}`; queryParams.push(vez_grz); }
    if (index_poezd) { queryText += ` AND index_poezd = $${paramIndex++}`; queryParams.push(index_poezd); }
    if (wagon_numbers && Array.isArray(wagon_numbers) && wagon_numbers.length > 0) {
        queryText += ` AND nom_vag::text = ANY($${paramIndex++}::text[])`; 
        queryParams.push(wagon_numbers);
    }
    
    queryText += ' ORDER BY date_op DESC'; 
    const { rows } = await pool.query(queryText, queryParams);

    const wagonsForFrontend = rows.map(row => {
        const isLoaded = !!row.kod_grz && row.ves_grz > 0;
        return {
            number: row.nom_vag,
            time: row.date_op ? new Date(row.date_op).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : 'н/д',
            isLoaded: isLoaded,
            cargoType: row.kod_grz || 'Порожний',
            direction: 'in',
            batch: row.index_poezd ? `Подача ${row.index_poezd}` : 'Партия не указана',
            status: 'normal'
        };
    });

    res.json({ success: true, count: wagonsForFrontend.length, data: wagonsForFrontend });

  } catch (error) {
    logger.error(`[${requestId}] Error /arrive: ${error.message}`);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// Обработчик /db/vector/filed/nmtp (Поданные вагоны НМТП)
app.get('/db/vector/filed/nmtp', async (req, res) => {
    const requestId = Date.now();
    try {
        logger.info(`[${requestId}] START: GET /db/vector/filed/nmtp`);

        const queryText = `
            SELECT * FROM vector_data.d_data_filed_decoded 
            WHERE
                (gruzpol = 'АО "Находкинский МТП"' AND gruzpol_pere IS NULL)
            OR
                (gruzpol_pere = 'АО "Находкинский МТП"');
        `;
        
        const { rows } = await pool.query(queryText);
        logger.info(`[${requestId}] Запрос выполнен. Получено строк: ${rows.length}`);
        
        res.json(rows);

    } catch (error) {
        logger.error(`[${requestId}] Ошибка /db/vector/filed/nmtp: ${error.message}`);
        res.status(500).json({ error: 'Internal server error', details: error.message });
    }
});

// Обработчик /db/vector/filed/attis (Поданные вагоны АТТИС)
app.get('/db/vector/filed/attis', async (req, res) => {
    const requestId = Date.now();
    try {
        logger.info(`[${requestId}] START: GET /db/vector/filed/attis`);

        const queryText = `
            SELECT * FROM vector_data.d_data_filed_decoded 
            WHERE
                (gruzpol = 'Аттис Энтерпрайз' AND gruzpol_pere IS NULL)
            OR
                (gruzpol_pere = 'Аттис Энтерпрайз');
        `;
        
        const { rows } = await pool.query(queryText);
        logger.info(`[${requestId}] Запрос выполнен. Получено строк: ${rows.length}`);
        
        res.json(rows);

    } catch (error) {
        logger.error(`[${requestId}] Ошибка /db/vector/filed/attis: ${error.message}`);
        res.status(500).json({ error: 'Internal server error', details: error.message });
    }
});

// ============================================================
//           НЕДОСТАЮЩИЕ МАРШРУТЫ (ИЗ dbRoutes)
// ============================================================

// --- 1. СПИСКИ ПОДАННЫХ/УБРАННЫХ ВАГОНОВ (FILED/CLEAN) ---

// Поданные (Аттис)
app.get('/db/vector/filed/attis', async (req, res) => {
    try {
        const query = `SELECT * FROM vector_data.d_data_filed_decoded WHERE (gruzpol = 'Аттис Энтерпрайз' AND gruzpol_pere IS NULL) OR (gruzpol_pere = 'Аттис Энтерпрайз')`;
        const { rows } = await pool.query(query);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Поданные (НМТП)
app.get('/db/vector/filed/nmtp', async (req, res) => {
    try {
        const query = `SELECT * FROM vector_data.d_data_filed_decoded WHERE (gruzpol = 'АО "Находкинский МТП"' AND gruzpol_pere IS NULL) OR (gruzpol_pere = 'АО "Находкинский МТП"')`;
        const { rows } = await pool.query(query);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Убранные (Clean) - Аттис
app.get('/db/vector/clean/attis', async (req, res) => {
    try {
        const query = `SELECT * FROM vector_data.d_data_filed_decoded WHERE ((gruzpol = 'Аттис Энтерпрайз' AND gruzpol_pere IS NULL) OR (gruzpol_pere = 'Аттис Энтерпрайз')) AND pps IS NOT NULL`;
        const { rows } = await pool.query(query);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Убранные (Clean) - НМТП
app.get('/db/vector/clean/nmtp', async (req, res) => {
    try {
        const query = `SELECT * FROM vector_data.d_data_filed_decoded WHERE ((gruzpol = 'АО "Находкинский МТП"' AND gruzpol_pere IS NULL) OR (gruzpol_pere = 'АО "Находкинский МТП"')) AND pps IS NOT NULL`;
        const { rows } = await pool.query(query);
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});


// --- 2. ДЕРЕВО НАКЛАДНЫХ (INVOICE TREE) ---
app.post('/db/vector/invoice_tree', async (req, res) => {
    const { invoice_number } = req.body;
    if (!invoice_number || !/^\d{10}$/.test(invoice_number)) {
        return res.status(400).json({ error: 'Неверный формат номера (нужно 10 цифр)' });
    }

    try {
        // Проверка существования
        const checkQuery = 'SELECT id_invoice FROM vector_dict.sp_invoice WHERE invoice_id = $1::bigint LIMIT 1';
        const checkResult = await pool.query(checkQuery, [invoice_number]);
        
        if (checkResult.rows.length === 0) {
            return res.status(404).json({ error: 'Накладная не найдена' });
        }

        // Рекурсивный запрос
        const treeQuery = `
            WITH RECURSIVE invoice_tree AS (
                SELECT * FROM vector_dict.sp_invoice
                WHERE invoice_id = $1 AND parent_id IS NULL
                UNION ALL
                SELECT child.* FROM vector_dict.sp_invoice child
                JOIN invoice_tree parent ON child.parent_id = parent.id_invoice
            )
            SELECT * FROM invoice_tree ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, id_invoice;
        `;
        const { rows } = await pool.query(treeQuery, [invoice_number]);
        res.json({ success: true, count: rows.length, data: rows });

    } catch (error) {
        console.error('Invoice Tree Error:', error);
        res.status(500).json({ error: 'DB Error', details: error.message });
    }
});


// --- 3. УПРАВЛЕНИЕ СУДАМИ (LEGACY CRUD) ---
// (Если фронтенд все еще использует старые пути для создания/удаления судов)

// Добавить судно
app.post('/db/ship/new', async (req, res) => {
    try {
        const { ship_name_en, ship_name_ru, ship_imo, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date } = req.body;
        if (!ship_name_en || !ship_imo || !ship_tonnage) return res.status(400).json({ error: 'Обязательные поля: name_en, imo, tonnage' });

        const query = `INSERT INTO vector_dict.sp_ships (ship_name_en, ship_name_ru, ship_imo, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`;
        const values = [ship_name_en, ship_name_ru, ship_imo, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date];
        
        const { rows } = await pool.query(query, values);
        res.status(201).json({ success: true, message: 'Ship added', ship: rows[0] });
    } catch (e) {
        if (e.code === '23505') return res.status(409).json({ error: 'Duplicate IMO' });
        res.status(500).json({ error: e.message });
    }
});

// Обновить судно
app.put('/db/ship/update/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { ship_imo, ship_name_en, ship_name_ru, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date } = req.body;
        
        const query = `UPDATE vector_dict.sp_ships SET ship_name_en=COALESCE($1,ship_name_en), ship_name_ru=COALESCE($2,ship_name_ru), ship_pos_latitude=COALESCE($3,ship_pos_latitude), ship_pos_longitude=COALESCE($4,ship_pos_longitude), ship_country_dest=COALESCE($5,ship_country_dest), ship_owner=COALESCE($6,ship_owner), ship_state=COALESCE($7,ship_state), ship_tonnage=COALESCE($8,ship_tonnage), arrival_date=COALESCE($9,arrival_date), ship_imo=COALESCE($10,ship_imo) WHERE id_ship=$11 RETURNING *`;
        const values = [ship_name_en, ship_name_ru, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date, ship_imo, id];
        
        const { rows } = await pool.query(query, values);
        if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
        res.json({ success: true, message: 'Updated', ship: rows[0] });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Удалить судно
app.delete('/db/ship/delete', async (req, res) => {
    try {
        const { ship_imo, id_ship } = req.body;
        if (!ship_imo && !id_ship) return res.status(400).json({ error: 'Need imo or id' });

        let query = 'DELETE FROM vector_dict.sp_ships WHERE ';
        let values = [];
        if (id_ship) { query += 'id_ship = $1'; values.push(id_ship); }
        else { query += 'ship_imo = $1'; values.push(ship_imo); }
        query += ' RETURNING *';

        const { rows } = await pool.query(query, values);
        if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
        res.json({ success: true, message: 'Deleted', ship: rows[0] });
    } catch (e) { res.status(500).json({ error: e.message }); }
});


// --- 4. ДОБЫЧА ДАННЫХ (DISLOC) ---
app.get('/db/vector/disloc/nmtp', async (req, res) => { await runPythonScript('vect_etr_nmtp.py', res); });
app.get('/db/vector/disloc/attis', async (req, res) => { await runPythonScript('vect_etr_att.py', res); });
app.get('/db/vector/disloc/ut_emd', async (req, res) => { await runPythonScript('vect_emd_ut.py', res); });
app.get('/db/vector/disloc/gut_emd', async (req, res) => { await runPythonScript('vect_emd_gut.py', res); });
app.get('/db/vector/disloc/emdpp_attis', async (req, res) => { await runPythonScript('vect_emd_at.py', res); });

// --- 5. ОТЧЕТЫ (REPORTS) ---
app.get('/db/vector/report/filed', async (req, res) => { await runPythonScript('up_filed_pps.py', res); });
app.get('/db/vector/report/clean', async (req, res) => { await runPythonScript('up_clean_pps.py', res); });

// --- 6. СУДА (SHIPS) ---
app.get('/db/ship/list', async (req, res) => {
  try {
    // Логируем получение запроса
    logger.info('Направляю GET запрос /db/ship/list', {
      ip: req.ip,
      timestamp: new Date().toISOString()
    });

    // SQL запрос для извлечения всех данных из таблицы
    const queryText = `
      SELECT 
        id_ship,
        ship_name_en,
        ship_name_ru,
        ship_imo,
        ship_pos_latitude,
        ship_pos_longitude,
        ship_country_dest,
        ship_owner,
        ship_state,
        ship_tonnage,
        arrival_date
      FROM vector_dict.sp_ships;
    `;

    // Выполняем запрос
    const result = await queryDatabase(queryText);

    // Логируем успешное выполнение
    logger.info('Ships retrieved successfully', {
      row_count: result.rows.length
    });

    // Отправляем успешный ответ
    res.status(200).json({
      success: true,
      message: 'Ships retrieved successfully',
      ships: result.rows
    });

  } catch (error) {
    // Логируем ошибку с деталями
    logger.error('Error retrieving ships', {
      error: error.message,
      stack: error.stack
    });

    // Общая ошибка сервера
    res.status(500).json({ error: 'Internal server error' });
  }
});
// (Остальные методы судов можно сократить или оставить, если они используются старым фронтом)


// --- 7. ЛОГИ ---
app.get('/api/db/logs', (req, res) => {
  try {
      const logs = fs.readFileSync('/home/esat/logs/50080.log', 'utf-8')
        .split('\n')
        .filter(line => new Date(line.substring(0, 19)) > new Date(Date.now() - 300000));
      res.json({ status: 'success', logs: logs });
  } catch (e) { res.json({ status: 'error', logs: [] }); }
});

// --- ЗАПУСК ---
app.listen(PORT, '0.0.0.0', () => {
  logger.info(`Сервер 50080 запущен на порту ${PORT}`);
});

process.on('SIGTERM', () => {
  pool.end();
  process.exit(0);
});