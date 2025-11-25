const { Pool } = require('pg');
const config = require('./config');

// Создаем и экспортируем пул подключений
const pool = new Pool({
    ...config.database,
    max: 10, // Максимальное количество клиентов в пуле
    min: 2,  // Минимальное количество клиентов, которые остаются "прогретыми"
    idleTimeoutMillis: 30000, // Время в мс, через которое неиспользуемый клиент будет закрыт
    connectionTimeoutMillis: 2000, // Время в мс на ожидание свободного соединения, прежде чем выдать ошибку
});

module.exports = pool;