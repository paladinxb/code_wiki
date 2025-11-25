const { Pool } = require('pg');

const pool = new Pool({
    user: 'tedi',
    host: '94.125.52.125',
    database: 'tedi',
    password: '25Delavare@',
    port: 5486,
});

const fieldConfig = require('./fieldConfig');

function parseIndices(indicesParam) {
    if (!indicesParam) return { indices: null, filters: {} };
    
    try {
        const decodedParam = typeof indicesParam === 'string' 
            ? decodeURIComponent(indicesParam)
            : indicesParam;
        
        const parts = String(decodedParam).split(',');
        const result = {
            indices: [],
            filters: {}
        };
        
        for (const part of parts) {
            const equalIndex = part.indexOf('=');
            if (equalIndex > 0) {
                const indexStr = part.substring(0, equalIndex);
                const value = part.substring(equalIndex + 1);
                const index = parseInt(indexStr);
                
                if (!isNaN(index) && fieldConfig[index]) {
                    result.filters[fieldConfig[index].field] = value;
                    result.indices.push(index);
                }
            } else {
                const index = parseInt(part);
                if (!isNaN(index) && fieldConfig[index]) {
                    result.indices.push(index);
                }
            }
        }
        
        return result;
    } catch (e) {
        console.error('Ошибка декодирования параметров:', e);
        return { indices: null, filters: {} };
    }
}

async function getTotalCount(hours, client) {
    const res = await client.query(
        `SELECT COUNT(*) as total 
         FROM token_storage.tokens 
         WHERE created_at >= NOW() - INTERVAL '${hours} hours'`
    );
    return res.rows[0].total;
}

async function buildQuery(indices, filters = {}, client, hours = 24) {
    const params = [];
    let paramCounter = 1;
    
    const fields = indices 
        ? indices.map(idx => fieldConfig[idx]).filter(Boolean)
        : Object.values(fieldConfig);

    const selects = ['t.token_id', 't.data', 't.created_at'];
    const whereConditions = [`t.created_at >= NOW() - INTERVAL '${hours} hours'`];

    for (const [fieldName, value] of Object.entries(filters)) {
        const field = Object.values(fieldConfig).find(f => f.field === fieldName);
        if (field && field.filter) {
            try {
                const filterResult = await field.filter(value, client);
                if (filterResult) {
                    let condition = filterResult.condition;
                    const conditionParams = [];
                    
                    for (const param of filterResult.params) {
                        condition = condition.replace(/\$1/, `$${paramCounter}`);
                        conditionParams.push(param);
                        paramCounter++;
                    }
                    
                    whereConditions.push(condition);
                    params.push(...conditionParams);
                }
            } catch (e) {
                console.error(`Error processing filter for ${fieldName}:`, e);
            }
        }
    }

    return {
        text: `
            SELECT ${selects.join(', ')}
            FROM token_storage.tokens t
            WHERE ${whereConditions.join(' AND ')}
            ORDER BY t.created_at DESC
            LIMIT 200
        `,
        values: params
    };
}

async function processResult(rows, indices, client) {
    const fields = indices 
        ? indices.map(idx => fieldConfig[idx]).filter(Boolean)
        : Object.values(fieldConfig);

    const results = [];
    
    for (const row of rows) {
        const item = {};
        
        for (const field of fields) {
            try {
                let value;
                
                if (field.field === 'uuid') {
                    value = row.token_id;
                } else if (field.field === 'created_at') {
                    value = new Date(row.created_at).toLocaleString('ru-RU');
                } else {
                    const rawValue = row.data?.[field.source.match(/'(.*?)'/)[1]];
                    value = await field.decode(rawValue, client);
                }
                
                item[field.field] = value;
            } catch (e) {
                console.error(`Ошибка обработки поля ${field.field}:`, e);
                item[field.field] = 'Ошибка декодирования';
            }
        }
        
        results.push(item);
    }
    
    return results;
}

async function uportinf(hours = 24, indicesParam = null) {
    const { indices, filters } = parseIndices(indicesParam);
    const client = await pool.connect();
    
    try {
        // Получаем общее количество записей за период
        const totalCount = await getTotalCount(hours, client);
        
        // Получаем количество записей после фильтрации
        const filteredCountQuery = await buildQuery(indices, filters, client, hours);
        const filteredCountRes = await client.query({
            text: `SELECT COUNT(*) as count FROM (${filteredCountQuery.text}) as subq`,
            values: filteredCountQuery.values
        });
        const filteredCount = filteredCountRes.rows[0].count;

        // Получаем сами данные
        const query = await buildQuery(indices, filters, client, hours);
        const result = await client.query(query);
        const data = await processResult(result.rows, indices, client);
        
        return {
            period: `${hours} часов`,
            total_records: totalCount,
            filtered_records: filteredCount,
            filters_applied: Object.keys(filters).length > 0 ? filters : 'Нет',
            indices_used: indices || 'Все',
            data_count: data.length,
            data
        };
    } catch (error) {
        console.error('Ошибка в uportdata:', error.message);
        throw new Error(`Ошибка при запросе к базе данных: ${error.message}`);
    } finally {
        client.release();
    }
}

module.exports = { uportinf };