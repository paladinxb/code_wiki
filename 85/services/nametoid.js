const { Pool } = require('pg');

// Подключение к БД (пул на 5 соединений)
const pool = new Pool({
    host: "192.168.31.59",
    port: 5486,
    database: "esat",
    user: "migrel",
    password: "gasq1pbw",
    max: 50, // пул на 5 соединений
});

// Функция поиска ID вагона
async function findVagID(nomVag) {
    for (let i = 1; i <= 50; i++) {
        const tableName = `vector.nom_vag_${i}`;
        const query = `SELECT vag_id FROM ${tableName} WHERE wagon_number = $1 LIMIT 1`;

        try {
            const result = await pool.query(query, [nomVag]);
            if (result.rows.length > 0) {
                return result.rows[0].vag_id; // Возвращаем найденный vag_id
            }
        } catch (err) {
            console.error(`Ошибка при запросе к таблице ${tableName}:`, err.message);
        }
    }
    return null; // Если не найдено
}

module.exports = { findVagID };