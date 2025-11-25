const { Pool } = require('pg');

// Подключение к БД
const pool = new Pool({
    host: "192.168.31.59",
    port: 5486,
    database: "esat",
    user: "migrel",
    password: "gasq1pbw",
    max: 50, // пул на 5 соединений
});

// Функция: по id_status (первая колонка) возвращает текстовое название статуса (вторая колонка)
async function getStatusID(id_status) {
    try {
        console.log(`Поиск статуса для id_status: ${id_status}`);
        const query = `SELECT status FROM vector.status WHERE id_status = $1 LIMIT 1`;
        const result = await pool.query(query, [id_status]);

        if (result.rows.length > 0) {
            return result.rows[0].status;
        } else {
            console.error(`Запись с id_status "${id_status}" не найдена.`);
            return null;
        }
    } catch (err) {
        console.error(`Ошибка при запросе к таблице vector.status:`, err.message);
        return null;
    }
}


module.exports = { getStatusID };