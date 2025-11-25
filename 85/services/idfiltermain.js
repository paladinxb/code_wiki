const { Pool } = require('pg');
const pool = new Pool({
    host: "94.125.52.125",
    port: 5486,
    database: "esat",
    user: "migrel",
    password: "gasq1pbw",
    max: 100,
});

async function findVagsByFilters(filters) {
    let uniqueRows = new Set();
    let results = [];
    
    console.log(`\n🔍 Начало обработки фильтров: ${filters}`);
    
    const filterPairs = filters.split(",").map(pair => pair.split(":"));
    if (filterPairs.some(pair => pair.length !== 2)) {
        console.error("❌ Некорректный формат фильтров");
        return { error: "Некорректный формат фильтров" };
    }

    let filterSteps = [];
    for (let i = 0; i < filterPairs.length; i += 2) {
        if (filterPairs[i][0] === "val" && filterPairs[i + 1][0] === "pos") {
            const posValue = parseInt(filterPairs[i + 1][1], 10);
            if (isNaN(posValue) || !Number.isInteger(posValue)) {
                const errorMessage = `❌ Ошибка: pos="${filterPairs[i + 1][1]}" неприменимо. Ожидается только целое число.`;
                console.error(errorMessage);
                return { error: errorMessage };
            }
            filterSteps.push({
                val: filterPairs[i][1],
                pos: posValue
            });
        }
    }
    
    if (filterSteps.length === 0) {
        console.error("❌ Неверный формат фильтра");
        return { error: "Неверный формат фильтра" };
    }
    
    const { val: firstVal, pos: firstPos } = filterSteps[0];
    const valLength = firstVal.length;
    const startPos = firstPos - valLength + 1;
    
    console.log(`➡️ Первый фильтр: val=${firstVal}, pos=${firstPos}, сегмент: ${startPos}-${firstPos}`);
    
    // Параллельные запросы к таблицам
    const promises = [];
    for (let i = 1; i <= 50; i++) {
        const tableName = `vector.d_data_${i}`;
        let query, values;

        if (valLength === 1) {
            query = `SELECT * FROM ${tableName} WHERE SUBSTRING(CAST(numeric_value AS TEXT) FROM $1 FOR 1) = $2`;
            values = [firstPos, firstVal];
        } else {
            query = `SELECT * FROM ${tableName} WHERE SUBSTRING(CAST(numeric_value AS TEXT) FROM $1 FOR $2) = $3`;
            values = [startPos, valLength, firstVal];
        }

        promises.push(
            pool.query(query, values).catch(err => {
                console.error(`❌ Ошибка при запросе к таблице ${tableName}:`, err.message);
                return { rows: [] }; // Возвращаем пустой результат при ошибке
            })
        );
    }

    // Ждем завершения всех запросов
    const resultsArray = await Promise.all(promises);
    resultsArray.forEach(result => {
        result.rows.forEach(row => {
            const rowString = JSON.stringify(row);
            if (!uniqueRows.has(rowString)) {
                uniqueRows.add(rowString);
            }
        });
    });
    
    results = Array.from(uniqueRows).map(row => JSON.parse(row));
    console.log(`✅ Количество строк после первой итерации: ${results.length}`);
    
    // Применяем оставшиеся фильтры
    for (let i = 1; i < filterSteps.length; i++) {
        const { val, pos } = filterSteps[i];
        const valLength = val.length;
        const startPos = pos - valLength + 1;
        
        console.log(`➡️ Применяем фильтр: val=${val}, pos=${pos}, сегмент: ${startPos}-${pos}`);
        
        results = results.filter(row => {
            const numericValue = String(row.numeric_value);
            return numericValue.substring(startPos - 1, pos) === val;
        });

        console.log(`✅ Количество строк после ${i + 1}-й итерации: ${results.length}`);
        
        if (results.length === 0) {
            console.log("❌ Нет данных после фильтрации");
            return [];
        }
    }
    
    return results;
}

// Закрываем соединение с БД при завершении процесса
process.on('SIGINT', async () => {
    await pool.end();
    console.log('⏹ Соединение с БД закрыто');
    process.exit(0);
});

module.exports = { findVagsByFilters };