const { Pool } = require('pg');

const pool = new Pool({
    user: 'tedi',
    host: '94.125.52.125',
    database: 'tedi',
    password: '25Delavare@',
    port: 5486,
});

async function uportdata() {
    const client = await pool.connect();
    console.log('Подключение к БД успешно');
    try {
        const query = `
            SELECT 
                t.token_id,
                t.data,
                t.created_at,
                z.description_ru as zone_name 
            FROM token_storage.tokens t
            LEFT JOIN directory.zones z ON t.data->>'id_zones' = z.id 
            ORDER BY t.created_at DESC 
            LIMIT 200
        `;
        
        const result = await client.query(query);
        console.log('Найдено записей:', result.rows.length);
        
        const formattedResult = result.rows.map(row => {
            console.log('Обработка записи:', row.token_id);
            return {
                uuid: row.token_id,
                camera: row.data.camera,  
                nom_vag: row.data.nom_vag,
                id_zones: row.zone_name || row.data.id_zones,  
                id_object: row.data.id_object,
                timestamp: row.data.timestamp,
                id_cha_events: row.data.id_cha_events,
                created_at: row.created_at
            };
        });
        
        return formattedResult;
    } catch (error) {
        console.error('Ошибка в uportdata:', error.message);
        throw new Error(`Ошибка при запросе к базе данных: ${error.message}`);
    } finally {
        client.release();
        console.log('Подключение к БД освобождено');
    }
}

module.exports = { uportdata };