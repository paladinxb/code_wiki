const express = require('express');
const fs = require('fs');
const path = require('path');
const { addJobAndWait } = require('../utils/jobQ');
const config = require('../config/config');

// Переменные для управления отложенным обновлением материализованного представления
let refreshTimer = null;
let isRefreshPending = false;
const DEBOUNCE_DELAY = 10000; // 10 секунд задержки перед обновлением

//Планирует отложенное (debounced) обновление материализованного представления.
function scheduleMaterializedViewRefresh(logger, pool) {
    // Если обновление уже выполняется, ничего не делаем
    if (isRefreshPending) {
        logger.info('Обновление материализованного представления уже в процессе, новый запуск пропущен.');
        return;
    }

    // Если таймер уже установлен, сбрасываем его
    if (refreshTimer) {
        clearTimeout(refreshTimer);
    }

    logger.info(`Обновление материализованного представления запланировано через ${DEBOUNCE_DELAY / 1000} секунд.`);

    // Устанавливаем новый таймер
    refreshTimer = setTimeout(async () => {
        isRefreshPending = true;
        logger.info('Запускаю отложенное обновление материализовального представления...');

        try {
            // Используем соединение из общего пула для выполнения задачи
            await pool.query('REFRESH MATERIALIZED VIEW CONCURRENTLY vector_data.d_data_move_decoded;');
            logger.info('Материализованное представление успешно обновлено в фоновом режиме.');
        } catch (mvError) {
            logger.error(`Фоновая ошибка при обновлении материализованного представления: ${mvError.message}`, { stack: mvError.stack });
        } finally {
            isRefreshPending = false;
            refreshTimer = null; // Сбрасываем таймер после выполнения
        }
    }, DEBOUNCE_DELAY);
}

module.exports = (encodingService, logger, fieldConfig, pool) => {
    const router = express.Router();

    // МАРШРУТЫ ДЛЯ РАБОТЫ С ВАГОНАМИ (VECTOR)

    // Обработчик /db/vector/pere (ОПТИМИЗИРОВАННАЯ ВЕРСИЯ)
    router.post('/vector/pere', async (req, res) => {
        const requests = Array.isArray(req.body) ? req.body : [req.body];
        logger.info(`Получен запрос на обновление данных для ${requests.length} вагонов.`);

        // Обрабатываем каждый вагон параллельно, используя пул соединений
        const processingPromises = requests.map(async (request, index) => {
            const nom_vag = request.nom_vag || 'unknown';
            const client = await pool.connect();

            try {
                // Каждый вагон обрабатывается в своей собственной транзакции
                await client.query('BEGIN');
                logger.info(`[${nom_vag}] Обработка вагона ${index + 1}/${requests.length}...`);

                const { ship_id, ...fieldsToEncode } = request;

                if (!request.nom_vag) {
                    throw new Error('Не указан номер вагона (nom_vag)');
                }

                const vagInfo = await encodingService.findVagTableIndex(request.nom_vag);
                if (!vagInfo) {
                    throw new Error(`Вагон ${request.nom_vag} не найден в системе`);
                }

                const { tableIndex, vag_id } = vagInfo;
                const dataTable = `vector_data.d_data_${tableIndex}`;
                
                // Блокируем строку для обновления только внутри короткой транзакции
                const getQuery = `SELECT numeric_value FROM ${dataTable} WHERE vag_id = $1 FOR UPDATE`;
                const { rows } = await client.query(getQuery, [vag_id]);
                
                if (rows.length === 0) {
                    throw new Error(`Данные для вагона ${request.nom_vag} не найдены`);
                }

                let numericValue = rows[0].numeric_value || ''.padEnd(160, ' ');

                // Обработка ship_id
                if (ship_id !== undefined) {
                    const config = fieldConfig.id_ship;
                    numericValue = encodingService.updateSegment(numericValue, config.positions[0], config.positions[1], ship_id);
                    logger.info(`[${nom_vag}] Прямая вставка ship_id: ${ship_id}`);
                }

                // Обработка остальных полей
                for (const [fieldName, fieldValue] of Object.entries(fieldsToEncode)) {
                    const config = fieldConfig[fieldName];
                    if (!config) continue; // Пропускаем неизвестные поля

                    const code = await encodingService.encodeValue(fieldValue, config.dictionary);
                    numericValue = encodingService.updateSegment(numericValue, config.positions[0], config.positions[1], code);
                    logger.info(`[${nom_vag}] Закодировано поле ${fieldName}: '${fieldValue}' -> '${code}'`);
                }

                const updateQuery = `UPDATE ${dataTable} SET numeric_value = $1 WHERE vag_id = $2`;
                await client.query(updateQuery, [numericValue, vag_id]);
                
                await client.query('COMMIT');
                logger.info(`[${nom_vag}] Вагон успешно обновлен (таблица ${tableIndex})`);

                return {
                    index,
                    nom_vag,
                    success: true,
                    message: `Данные вагона успешно обновлены`,
                    table_index: tableIndex
                };

            } catch (error) {
                // Если произошла ошибка, откатываем транзакцию только для этого вагона
                await client.query('ROLLBACK');
                logger.error(`[${nom_vag}] Ошибка обработки вагона: ${error.message}`);
                
                // Promise.allSettled требует, чтобы ошибка была выброшена для статуса 'rejected'
                // Мы "выбрасываем" структурированный объект для удобной обработки
                throw {
                    index,
                    nom_vag,
                    success: false,
                    message: `Ошибка обработки вагона`,
                    error: error.message
                };
            } finally {
                // Соединение с БД возвращается в пул сразу после обработки вагона
                client.release();
            }
        });

        // Promise.allSettled дожидается выполнения всех промисов, даже если часть из них завершится с ошибкой
        const results = await Promise.allSettled(processingPromises);

        // Формируем итоговый массив результатов для ответа клиенту
        const finalResults = results.map(result => {
            if (result.status === 'fulfilled') {
                return result.value; // Результат успешного выполнения
            } else {
                return result.reason; // Структурированный объект ошибки, который мы "выбросили"
            }
        });

        const successCount = finalResults.filter(r => r.success).length;

        // Если хотя бы один вагон был успешно обновлен, планируем обновление материализованного представления
        if (successCount > 0) {
            scheduleMaterializedViewRefresh(logger, pool);
        }

        const overallStatus = successCount === requests.length ? 'success' : (successCount > 0 ? 'partial_success' : 'failed');
        // Отдаем статус 200, если хотя бы что-то выполнено успешно, и 400, если все зафейлилось
        const statusCode = successCount === 0 ? 400 : 200;

        res.status(statusCode).json({
            overall_status: overallStatus,
            results: finalResults
        });
    });

    // Обработчик /db/vector/move (статус вагона 1)
    router.get('/vector/move', async (req, res) => {
        logger.info('Получен запрос на /db/vector/move (используя Materialized View)');
        
        const cacheFilePath = '/home/esat/tg_bot/dict/vector_move_cache.json'; // Путь к файлу кеша

        try {
            const simpleQuery = `
                SELECT * FROM vector_data.d_data_move_decoded ORDER BY date_nach DESC;
            `;
            
            const { rows } = await pool.query(simpleQuery);
            logger.info(`Запрос к Materialized View выполнен. Получено ${rows.length} строк.`);
            
            // Отправляем ответ клиенту немедленно
            res.json(rows);

            // Асинхронно сохраняем данные в файл
            const jsonData = JSON.stringify(rows, null, 4); // Преобразуем в форматированную JSON-строку
            
            fs.writeFile(cacheFilePath, jsonData, 'utf8', (err) => {
                if (err) {
                    logger.error(`Ошибка при записи кеш-файла "${cacheFilePath}": ${err.message}`, { stack: err.stack });
                } else {
                    logger.info(`Данные о дислокации успешно сохранены в кеш-файл: ${cacheFilePath}`);
                }
            });

        } catch (error) {
            logger.error(`Ошибка в обработчике /db/vector/move: ${error.message}`, { stack: error.stack });
            res.status(500).json({ error: 'Internal Server Error', message: 'Произошла ошибка при получении данных о дислокации.' });
        }
    });

    //Обработчик /vector/filed/attis (статус вагона 3)
    router.get('/vector/filed/attis', async (req, res) => {
        logger.info('Получен запрос на /db/vector/filed/attis (используя Materialized View)');
        try {
            const simpleQuery = `
                SELECT * FROM vector_data.d_data_filed_decoded 
                WHERE
                    (gruzpol = 'Аттис Энтерпрайз' AND gruzpol_pere IS NULL)
                OR
                    (gruzpol_pere = 'Аттис Энтерпрайз');
            `;
            
            const { rows } = await pool.query(simpleQuery);
            logger.info(`Запрос к Materialized View выполнен. Получено ${rows.length} строк.`);
            
            res.json(rows);

        } catch (error) {
            logger.error(`Ошибка в обработчике /db/vector/filed: ${error.message}`, { stack: error.stack });
            res.status(500).json({ error: 'Internal Server Error', message: 'Произошла ошибка при получении данных о дислокации.' });
        }
    });

    //Обработчик /vector/filed/nmtp (статус вагона 3)
    router.get('/vector/filed/nmtp', async (req, res) => {
        logger.info('Получен запрос на /db/vector/filed/nmtp (используя Materialized View)');
        try {
            const simpleQuery = `
                SELECT * FROM vector_data.d_data_filed_decoded 
                WHERE
                    (gruzpol = 'АО "Находкинский МТП"' AND gruzpol_pere IS NULL)
                OR
                    (gruzpol_pere = 'АО "Находкинский МТП"');
            `;
            
            const { rows } = await pool.query(simpleQuery);
            logger.info(`Запрос к Materialized View выполнен. Получено ${rows.length} строк.`);
            
            res.json(rows);

        } catch (error) {
            logger.error(`Ошибка в обработчике /db/vector/filed: ${error.message}`, { stack: error.stack });
            res.status(500).json({ error: 'Internal Server Error', message: 'Произошла ошибка при получении данных о дислокации.' });
        }
    });

    //Обработчик /vector/clean/attis (статус вагона 4)
    router.get('/vector/clean/attis', async (req, res) => {
        logger.info('Получен запрос на /db/vector/ckean/nmtp (используя Materialized View)');
        try {
            const simpleQuery = `
                SELECT * 
                FROM vector_data.d_data_filed_decoded 
                WHERE
                    (
                        (gruzpol = 'Аттис Энтерпрайз' AND gruzpol_pere IS NULL)
                        OR
                        (gruzpol_pere = 'Аттис Энтерпрайз')
                    )
                    AND pps IS NOT NULL;
            `;
            
            const { rows } = await pool.query(simpleQuery);
            logger.info(`Запрос к Materialized View выполнен. Получено ${rows.length} строк.`);
            
            res.json(rows);

        } catch (error) {
            logger.error(`Ошибка в обработчике /db/vector/clean: ${error.message}`, { stack: error.stack });
            res.status(500).json({ error: 'Internal Server Error', message: 'Произошла ошибка при получении данных о дислокации.' });
        }
    });

    //Обработчик /vector/clean/nmtp (статус вагона 4)
    router.get('/vector/clean/nmtp', async (req, res) => {
        logger.info('Получен запрос на /db/vector/clean/nmtp (используя Materialized View)');
        try {
            const simpleQuery = `
                SELECT * 
                FROM vector_data.d_data_filed_decoded 
                WHERE
                    (
                        (gruzpol = 'АО "Находкинский МТП"' AND gruzpol_pere IS NULL)
                        OR
                        (gruzpol_pere = 'АО "Находкинский МТП"')
                    )
                    AND pps IS NOT NULL;
            `;
            
            const { rows } = await pool.query(simpleQuery);
            logger.info(`Запрос к Materialized View выполнен. Получено ${rows.length} строк.`);
            
            res.json(rows);

        } catch (error) {
            logger.error(`Ошибка в обработчике /db/vector/clean: ${error.message}`, { stack: error.stack });
            res.status(500).json({ error: 'Internal Server Error', message: 'Произошла ошибка при получении данных о дислокации.' });
        }
    });

    // Обработчик прибывших на станцию (статус вагона 2, но не только, тут какая-то уже логика появилась для страницы приемосдатчика)
    router.post('/vector/arrive', async (req, res) => {
        logger.info('Получен POST запрос на /db/vector/arrive');
        
        const { wagon_numbers, gruzotpr, vez_grz, index_poezd } = req.body;

        if (!wagon_numbers && !gruzotpr && !vez_grz && !index_poezd) {
            logger.warn('Запрос на /vector/arrive отклонен: не переданы параметры для поиска.');
            return res.status(400).json({ 
                success: false, 
                error: 'Необходимо передать хотя бы один параметр для поиска (wagon_numbers, gruzotpr, vez_grz, index_poezd)' 
            });
        }

        const viewName = 'vector_data.d_data_arrive_decoded'; 

        let queryText = `SELECT * FROM ${viewName} WHERE 1=1`;
        const queryParams = [];
        let paramIndex = 1;

        if (gruzotpr) {
            queryText += ` AND gruzotpr = $${paramIndex++}`;
            queryParams.push(gruzotpr);
        }

        if (vez_grz) {
            queryText += ` AND ves_grz = $${paramIndex++}`;
            queryParams.push(vez_grz);
        }

        if (index_poezd) {
            queryText += ` AND index_poezd = $${paramIndex++}`;
            queryParams.push(index_poezd);
        }

        if (wagon_numbers && Array.isArray(wagon_numbers) && wagon_numbers.length > 0) {
            queryText += ` AND nom_vag::text = ANY($${paramIndex++}::text[])`; 
            queryParams.push(wagon_numbers);
        }
        
        queryText += ' ORDER BY date_op DESC'; 

        logger.info(`Выполняется запрос к ${viewName}: ${queryText}`, { params: queryParams });

        try {
            const { rows } = await pool.query(queryText, queryParams);
            logger.info(`Запрос к ${viewName} выполнен. Получено ${rows.length} строк.`);

            const wagonsForFrontend = rows.map(row => {
                const isLoaded = !!row.kod_grz && row.ves_grz > 0;

                return {
                    number: row.nom_vag,
                    time: new Date(row.date_op).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
                    isLoaded: isLoaded,
                    cargoType: row.kod_grz || 'Порожний',
                    direction: 'in', // Заглушка
                    batch: row.index_poezd ? `Подача ${row.index_poezd}` : 'Партия не указана',
                    status: 'normal' // Заглушка
                };
            });

            res.json({
                success: true,
                count: wagonsForFrontend.length,
                data: wagonsForFrontend
            });

        } catch (error) {
            logger.error(`Ошибка выполнения запроса к ${viewName}: ${error.message}`, { stack: error.stack });
            res.status(500).json({ success: false, error: 'Внутренняя ошибка сервера' });
        }
    });

    // Обработчик /db/vector/invoice_tree
    router.post('/vector/invoice_tree', async (req, res) => {
        const { invoice_number } = req.body;

        if (!invoice_number || !/^\d{10}$/.test(invoice_number)) {
            return res.status(400).json({
                error: 'Неверный формат номера',
                details: 'Номер накладной должен состоять из 10 цифр'
            });
        }

        try {
            const checkQuery = 'SELECT id_invoice FROM vector_dict.sp_invoice WHERE invoice_id = $1::bigint LIMIT 1';
            const checkResult = await pool.query(checkQuery, [invoice_number]);
            
            if (checkResult.rows.length === 0) {
                return res.status(404).json({ error: 'Накладная не найдена' });
            }

            const invoiceTreeQuery = `
                WITH RECURSIVE invoice_tree AS (
                    SELECT * FROM vector_dict.sp_invoice
                    WHERE invoice_id = $1 AND parent_id IS NULL
                    UNION ALL
                    SELECT child.* FROM vector_dict.sp_invoice child
                    JOIN invoice_tree parent ON child.parent_id = parent.id_invoice
                )
                SELECT * FROM invoice_tree ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, id_invoice;
            `;

            const { rows } = await pool.query(invoiceTreeQuery, [invoice_number]);
            res.json({ success: true, count: rows.length, data: rows });

        } catch (error) {
            logger.error('Ошибка поиска дерева накладной:', { message: error.message, stack: error.stack });
            res.status(500).json({ error: 'Ошибка базы данных', details: error.message });
        }
    });

    // МАРШРУТЫ ДЛЯ РАБОТЫ С ТЕПЛОХОДАМИ (SHIPS)
    router.get('/ship/list', async (req, res) => {
        logger.info('Получен GET запрос /db/ship/list');
        const queryText = `
            SELECT id_ship, ship_name_en, ship_name_ru, ship_imo, ship_pos_latitude, ship_pos_longitude, 
                   ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date
            FROM vector_dict.sp_ships;
        `;
        try {
            const result = await pool.query(queryText);
            logger.info('Успешно получены теплоходы', { row_count: result.rowCount });
            res.status(200).json({ success: true, count: result.rowCount, data: result.rows });
        } catch (error) {
            logger.error('Запрос к базе не удался', { error: { message: error.message, stack: error.stack }});
            res.status(500).json({ success: false, error: 'Ошибка в получении данных теплоходов' });
        }
    });

    router.post('/ship/new', async (req, res) => {
        logger.info('Received POST request to /db/ship/new', { body: req.body });
        try {
            const { ship_name_en, ship_name_ru, ship_imo, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date } = req.body;

            if (!ship_name_en || !ship_imo || !ship_tonnage) {
                logger.warn('Validation failed: Missing required fields');
                return res.status(400).json({ error: 'Обязательны название корабля на английском, IMO и тоннаж!' });
            }

            const queryText = `
                INSERT INTO vector_dict.sp_ships (ship_name_en, ship_name_ru, ship_imo, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date) 
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                RETURNING *;
            `;
            const queryParams = [ship_name_en, ship_name_ru, ship_imo, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date];
            
            const result = await pool.query(queryText, queryParams);

            logger.info('Ship added successfully', { inserted_record: result.rows[0] });
            res.status(201).json({ success: true, message: 'Ship added successfully', ship: result.rows[0] });

        } catch (error) {
            logger.error('Error adding new ship', { error: error.message, stack: error.stack });
            if (error.code === '23505') { // Unique violation
                return res.status(409).json({ error: 'Ship with this IMO already exists' });
            }
            res.status(500).json({ error: 'Internal server error' });
        }
    });

    router.put('/ship/update/:id', async (req, res) => {
        const { id } = req.params;
        logger.info('Received PUT request to /db/ship/update/:id', { id, body: req.body });
        try {
            const { ship_imo, ship_name_en, ship_name_ru, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date } = req.body;
            
            if (!ship_imo) {
                logger.warn('Validation failed: Missing required field ship_imo', { id });
                return res.status(400).json({ error: 'IMO field is required' });
            }

            const queryText = `
              UPDATE vector_dict.sp_ships
              SET ship_name_en = COALESCE($1, ship_name_en), ship_name_ru = COALESCE($2, ship_name_ru),
                  ship_pos_latitude = COALESCE($3, ship_pos_latitude), ship_pos_longitude = COALESCE($4, ship_pos_longitude),
                  ship_country_dest = COALESCE($5, ship_country_dest), ship_owner = COALESCE($6, ship_owner),
                  ship_state = COALESCE($7, ship_state), ship_tonnage = COALESCE($8, ship_tonnage),
                  arrival_date = COALESCE($9, arrival_date), ship_imo = COALESCE($10, ship_imo)
              WHERE id_ship = $11
              RETURNING *;
            `;
            const queryParams = [ship_name_en, ship_name_ru, ship_pos_latitude, ship_pos_longitude, ship_country_dest, ship_owner, ship_state, ship_tonnage, arrival_date, ship_imo, id];
            
            const result = await pool.query(queryText, queryParams);

            if (result.rows.length === 0) {
                logger.warn('No ship found with provided ID', { id });
                return res.status(404).json({ error: 'Ship with this ID not found' });
            }

            logger.info('Ship updated successfully', { id, updated_record: result.rows[0] });
            res.status(200).json({ success: true, message: 'Ship updated successfully', ship: result.rows[0] });

        } catch (error) {
            logger.error('Error updating ship', { error: error.message, stack: error.stack, id });
            if (error.code === '23505') {
                return res.status(409).json({ error: 'A ship with this IMO already exists' });
            }
            res.status(500).json({ error: 'Internal server error' });
        }
    });

    router.delete('/ship/delete', async (req, res) => {
        logger.info('Received DELETE request to /db/ship/delete', { body: req.body });
        try {
            const { ship_imo, id_ship } = req.body;
            if (!ship_imo && !id_ship) {
                return res.status(400).json({ error: 'At least one of ship_imo or id_ship is required' });
            }

            let queryText = 'DELETE FROM vector_dict.sp_ships WHERE ';
            let queryParams = [];

            if(id_ship) {
                queryText += 'id_ship = $1';
                queryParams.push(id_ship);
            } else {
                queryText += 'ship_imo = $1';
                queryParams.push(ship_imo);
            }
            queryText += ' RETURNING *;';

            const result = await pool.query(queryText, queryParams);

            if (result.rows.length === 0) {
                logger.warn('No ship found with provided identifier', { ship_imo, id_ship });
                return res.status(404).json({ error: 'No ship found' });
            }

            logger.info('Ship deleted successfully', { deleted_record: result.rows[0] });
            res.status(200).json({ success: true, message: 'Ship deleted successfully', ship: result.rows[0] });

        } catch (error) {
            logger.error('Error deleting ship', { error: error.message, stack: error.stack });
            res.status(500).json({ error: 'Internal server error' });
        }
    });

    // Вспомогательная функция для создания СИНХРОННЫХ (закинул и жду ответ с данными нормальными)
    const createSyncScriptEndpoint = (routePath, scriptName) => {
        router.get(routePath, async (req, res) => {
            logger.info(`Получен GET запрос на ${routePath}. Добавляю задачу '${scriptName}' в очередь и жду выполнения.`);

            try {
                // Используем новую функцию, которая возвращает Promise
                const stdout = await addJobAndWait(scriptName);
                
                logger.info(`Задача для '${scriptName}' выполнена. Отправляю результат клиенту.`);
                
                // Парсим результат, который пришел из stdout скрипта
                const newData = JSON.parse(stdout || '[]');
                
                res.status(200).json({
                    success: true,
                    message: 'Скрипт успешно выполнен.',
                    data: newData
                });

            } catch (error) {
                logger.error(`Ошибка при ожидании выполнения скрипта '${scriptName}' для маршрута ${routePath}: ${error.message}`, {
                    details: error.stderr || 'No stderr available'
                });
                res.status(500).json({
                    success: false,
                    error: 'Internal Server Error',
                    message: 'Не удалось выполнить скрипт.',
                    details: error.stderr || error.message
                });
            }
        });
    };

    
    // ЭНДПОИНТЫ ДЛЯ СИНХРОННОГО ЗАПУСКА PYTHON-СКРИПТОВ (ждут выполнения и возвращают результат)
    createSyncScriptEndpoint('/vector/report/filed', 'up_filed_pps.py'); // для отчета умного порта по поданным вагонам по памяткам приемосдатчика
    createSyncScriptEndpoint('/vector/report/clean', 'up_clean_pps.py');  // для отчета умного порта по убранным вагонам по памяткам приемосдатчика

    return router;
};