const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const CONFIG_FILE_PATH = path.join(__dirname, 'config_db.json');
const dbConfig = JSON.parse(fs.readFileSync(CONFIG_FILE_PATH, 'utf8')).connections.data;
const pool = new Pool(dbConfig);

/**
 * Сохраняет данные о погоде в одну строку таблицы.
 * Может принимать данные только для weather1 или для обеих колонок.
 * @param {Object} richData - Данные для колонки weather1. Обязательный параметр.
 * @param {Object} [poorData=null] - Данные для колонки weather2. Необязательный.
 * @returns {Promise<number>} - ID новой записи.
 */
async function saveWeatherData(richData, poorData = null) {
    
    let columns = ['weather1'];
    let placeholders = ['$1'];
    let values = [JSON.stringify(richData)];

    if (poorData) {
        columns.push('weather2');
        placeholders.push('$2');
        values.push(JSON.stringify(poorData));
    }

    const query = `
        INSERT INTO directory.weather (${columns.join(', ')}) 
        VALUES (${placeholders.join(', ')}) 
        RETURNING id
    `;
    
    console.log(`[DB_SQL] Выполняется запрос: ${query.trim()}`);
    
    try {
        const result = await pool.query(query, values);
        return result.rows[0].id;
    } catch (error) {
        console.error('[DB_SQL] Ошибка при сохранении данных:', error);
        throw error;
    }
}


/**
 * Получает самую последнюю запись (обе колонки).
 * @returns {Promise<Object|null>} - Объект с полями weather1 и weather2 или null.
 */
async function getLatestWeatherData() {
    const query = 'SELECT weather1, weather2 FROM directory.weather ORDER BY created_at DESC LIMIT 1';
    try {
        const result = await pool.query(query);
        return result.rows.length > 0 ? result.rows[0] : null;
    } catch (error) {
        console.error('[DB_SQL] Ошибка при получении данных:', error);
        throw error;
    }
}

module.exports = {
    saveWeatherData,
    getLatestWeatherData
};