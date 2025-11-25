const { Pool } = require('pg');

// Подключение к БД
const pool = new Pool({
    host: "94.125.52.125",
    port: 5486,
    database: "esat",
    user: "migrel",
    password: "gasq1pbw",
    max: 50, // пул на 5 соединений
});

// Функция поиска вагонов по переданному числу (val) и позиции (pos)
async function findVagsByVal(valParam, posParam) {
    let uniqueRows = new Set();
    let resultsCount = 0; // Счетчик полученных записей

    // Проверяем, что posParam - это число от 1 и выше
    if (!Number.isInteger(posParam) || posParam < 1) {
        console.error(`Некорректное значение pos: ${posParam}`);
        return [];
    }

    for (let i = 1; i <= 50; i++) {
        if (resultsCount >= 10) break; // Прерываем, если уже получили 10 записей

        const tableName = `vector.d_data_${i}`;
        const query = `
            SELECT * FROM ${tableName}
            WHERE SUBSTRING(CAST(numeric_value AS TEXT) FROM $1 FOR 1) = $2
            LIMIT ${10 - resultsCount} -- Оставшиеся записи до 10
        `;

        try {
            const result = await pool.query(query, [posParam, valParam]);

            result.rows.forEach(row => {
                const rowString = JSON.stringify(row);
                if (!uniqueRows.has(rowString) && resultsCount < 10) {
                    uniqueRows.add(rowString);
                    resultsCount++;
                }
            });

        } catch (err) {
            console.error(`Ошибка при запросе к таблице ${tableName}:`, err.message);
        }
    }

    return Array.from(uniqueRows).map(row => JSON.parse(row));
}

module.exports = { findVagsByVal };




