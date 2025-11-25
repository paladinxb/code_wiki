// импортирован в вагондаш для логирования каждого изменения wagons.json
const { Pool } = require('pg');
const path = require('path');
const { createLogger } = require('./logger'); 
const config = require('./config_db.json'); 

const logger = createLogger('db-master-book-logger'); 

// подключается к бд, записывает строку, отключается
async function logStateToDb(jsonData) {
    logger.info('Запущена фоновая задача по сохранению состояния в БД...');
    const dbConfig = config.connections.client2;

    if (!dbConfig) {
        logger.error('Конфигурация для "client2" не найдена в файле config_db.json');
        return;
    }

    // Создаем пул на лету для этой конкретной операции
    const pool = new Pool(dbConfig);
    let client; // Объявляем клиента здесь, чтобы он был доступен в finally

    try {
        client = await pool.connect();
        
        // Преобразуем полученные данные в JSON-строку
        const jsonString = JSON.stringify(jsonData);

        const query = 'INSERT INTO client2.json_data (data) VALUES ($1) RETURNING id_data';
        const result = await client.query(query, [jsonString]);
        
        logger.info(`УСПЕХ! Состояние сохранено в БД. Новая запись ID: ${result.rows[0].id_data}`);

    } catch (error) {
        logger.error(`ОШИБКА при фоновой записи в БД: ${error.message}`);
    } finally {
        // Гарантированно возвращаем клиента и закрываем пул
        if (client) {
            client.release();
        }
        await pool.end();
        logger.info('Фоновая задача завершена, соединение с БД закрыто.');
    }
}

module.exports = { logStateToDb };