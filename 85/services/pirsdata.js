// pirsdata.js

const { Pool } = require('pg');
const cameraMapping = require('./cameraMapping'); // Импортируем нашу карту правил

const pool = new Pool({
    user: 'client1',
    host: '85.209.9.182',
    database: 'tedi',
    password: 'AT@85ted',
    port: 5486,
});

/**
 * ГЛАВНЫЙ ОБРАБОТЧИК ПРАВИЛ
 * На основе параметров и карты правил определяет финальный список камер.
 * @param {object} params - Параметры запроса (path, view_top, view_bottom, ...)
 * @returns {number[]} - Финальный массив уникальных номеров камер
 */
function determineCameras(params) {
  const { path, view, wagonNumber } = params;
  const requestType = wagonNumber ? 'number' : 'time';

  const rules = cameraMapping[requestType]?.[path];
  if (!rules) return [];

  // ИЗМЕНЕНИЕ: Убираем создание строки. Теперь мы ищем правило НАПРЯМУЮ по числовому ключу 'view'.
  const selectedRule = rules[view];

  if (!selectedRule) return [];

  const mode = selectedRule.mode;
  const ruleCameras = selectedRule.cameras || [];
  // Базовый набор камер ВСЕГДА находится в правиле с ключом '1'
  const baseCameras = rules[1]?.cameras || [];

  switch (mode) {
    case 'add':
      return [...new Set([...baseCameras, ...ruleCameras])];

    case 'replace':
      return [...new Set(ruleCameras)];

    case 'base':
    default:
      return [...new Set(ruleCameras)];
  }
}

async function pirsdata(params) {

  // ИЗМЕНЕНИЕ: Извлекаем все нужные параметры из объекта
  const { hours, wagonNumber, path, view } = params;

  // ИЗМЕНЕНИЕ: Передаем ВЕСЬ объект 'params' в обработчик правил
  const cameras = determineCameras(params);
  
  if (cameras.length === 0) {
    return [];
  }
  
  const tableNames = cameras.map(cam => `client1.t_data_put${path}_${cam}`);

  const client = await pool.connect();
  try {
    const whereClauses = [];
    const queryParams = [];
    let paramIndex = 1;

    const interval = hours || (wagonNumber ? 168 : null); 
    if (interval) {
        // ИСПРАВЛЕННАЯ СТРОКА
        whereClauses.push(`image_time >= NOW() - (INTERVAL '1 hour' * $${paramIndex++})`);
        queryParams.push(interval);
    }

    if (wagonNumber) {
      whereClauses.push(`wagon_number = $${paramIndex++}`);
      queryParams.push(wagonNumber);
    }
    
    const whereString = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const subQueries = tableNames.map(tableName =>
      `(SELECT created_at, wagon_number, cam_group, image_name FROM ${tableName} ${whereString})`
    );
    const finalQuery = subQueries.join(' UNION ALL ') + ' ORDER BY created_at DESC;';


    const result = await client.query(finalQuery, queryParams);
    return result.rows.map(row => ({
      createdAt: row.created_at,
      wagonNumber: row.wagon_number,
      camGroup: row.cam_group,
      imageName: row.image_name
    }));

  } finally {
    client.release();
  }
}

module.exports = { pirsdata };