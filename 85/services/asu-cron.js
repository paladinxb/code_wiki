const cron = require('node-cron');
const { exec } = require('child_process');
const { createLogger } = require('./logger');

const logger = createLogger('asu-cron'); 

// Расписание
const apiConfigs = [
    {
        name: 'weather_in',
        url: 'http://localhost:50055/api/weather/weatherin',
        method: 'POST',
        schedule: '5 * * * *', // Каждый час в 05 минут
        headers: { 'X-API-Key': 'Fwoljh35@^&1?$*&' }
    },
    {
        name: 'markers_json',
        url: 'http://localhost:50055/api/client/markers-json',
        method: 'GET',
        schedule: '*/5 * * * *', // Каждые 5 минут
        headers: { 'X-API-Key': 'Fwoljh35@^&1?$*&' }
    }/*,
    { 
        name: 'zag_nmtp', 
        url: 'http://localhost:50055/api/soap/disloc/filed-cars-nmtp', 
        method: 'GET', 
        schedule: '5,15,25,35,45,55 * * * *' ,   
        headers: { 'X-API-Key': 'Fwoljh35@^&1?$*&' } 
    },
    { 
        name: 'report_filed', 
        url: 'http://localhost:50050/api/reports/filed', 
        method: 'POST', 
        schedule: '30 4,14,24,34,44,54 * * * *' ,   
        headers: {
            'X-API-Key': 'Fwoljh35@^&1?$*&',
            'Content-Type': 'application/json'
        },
        data: {}
    },
    { 
        name: 'report_clean', 
        url: 'http://localhost:50050/api/reports/clean', 
        method: 'POST', 
        schedule: '30 4,14,24,34,44,54 * * * *' ,   
        headers: {
            'X-API-Key': 'Fwoljh35@^&1?$*&',
            'Content-Type': 'application/json'
        },
        data: {}
    }вынесла в оркестратор python-скриптов*/ 
];

const scriptConfigs = [
    {
        name: 'WEATHER-RICH',
        path: '/opt/myserver/services/weather_rich.js',
        command: 'node',
        schedule: '2 * * * *', // Каждый час в 02 минуты
    },
    {
        name: 'WEATHER-POOR',
        path: '/opt/myserver/services/weather_poor.js',
        command: 'node',
        schedule: '4 * * * *', // Каждый час в 04 минуты
    },
    {
        name: 'WAGONS_STATE_FULL',
        path: '/opt/myserver/scripts/data_pipeline.py',
        command: '/opt/myserver/scripts/.venv/bin/python', 
        schedule: '6,16,26,36,46,56 * * * *'
    },
    {
        name: 'BUILD_REPORTS_LOG',
        path: '/opt/myserver/scripts/build_events_log.py',
        command: '/opt/myserver/scripts/.venv/bin/python', 
        schedule: '8,18,28,38,48,58 * * * *' // Через 2 минуты после data_pipeline
    }
    /*{
        name: 'PROCESS-WAGONS-NMTP',
        path: '/opt/myserver/scripts/zag_nmtp.py',
        command: '/opt/myserver/scripts/.venv/bin/python', 
        schedule: '6,16,26,36,46,56 * * * *', 
    },
    {
        name: 'WAGONS_STATE_UPGRADE',
        path: '/opt/myserver/scripts/wagons_state_up.py',
        command: '/opt/myserver/scripts/.venv/bin/python',
        schedule: '30 6,16,26,36,46,56 * * * *'
    } тоже в оркестраторе теперь */
];

// запуск api из расписания
const sendApiRequest = async (config, maxRetries = 3, retryDelay = 5000) => {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const startTime = Date.now();
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 30000); // 30-секундный таймаут

        try {
            logger.info(`[${config.name}] Попытка ${attempt}/${maxRetries}...`);
            const response = await fetch(config.url, {
                method: config.method,
                headers: config.headers || {},
                body: config.data ? JSON.stringify(config.data) : undefined,
                signal: controller.signal
            });

            clearTimeout(timeoutId); // Отменяем таймаут, так как ответ получен

            if (!response.ok) {
                // Генерируем ошибку, если статус ответа не успешный (не 2xx)
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const responseData = await response.json();
            logger.info(`[${config.name}] Успех (${response.status}) | ${Date.now() - startTime}мс`);
            return responseData;

        } catch (error) {
            clearTimeout(timeoutId);
            const duration = Date.now() - startTime;
            const errorName = error.name === 'AbortError' ? 'Таймаут' : error.message;
            logger.warn(`[${config.name}] Ошибка (${attempt}): ${errorName} | ${duration}мс`);
            
            if (attempt >= maxRetries) throw error; // Если это последняя попытка, пробрасываем ошибку
            await new Promise(resolve => setTimeout(resolve, retryDelay));
        }
    }
};

// запуск скриптов  в расписании
const runScript = async (config, maxRetries = 2, retryDelay = 30000) => {
    const cleanAndLog = (output, level = 'info') => {
        output.trim().split('\n').forEach(line => {
            const noColorsLine = line.replace(/\x1b\[[0-9;]*m/g, ''); // Убираем ANSI-цвета
            const messageOnly = noColorsLine.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[[^\]]+\]: /, ''); // Убираем префикс
            if (messageOnly) logger[level](`[${config.name}] ${messageOnly}`);
        });
    };

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const startTime = Date.now();
        logger.info(`[${config.name}] Запуск, попытка ${attempt}/${maxRetries}`);

        try {
            await new Promise((resolve, reject) => {
                const command = `${config.command} ${config.path}`;
                exec(command, (error, stdout, stderr) => {
                    if (error) {
                        logger.warn(`[${config.name}] Ошибка выполнения скрипта.`);
                        if (stderr) cleanAndLog(stderr, 'warn');
                        return reject(error);
                    }
                    if (stdout) cleanAndLog(stdout, 'info');
                    resolve();
                });
            });

            logger.info(`[${config.name}] Успешное выполнение | ${Date.now() - startTime}мс`);
            return; // Выходим из цикла при успехе

        } catch (error) {
            const duration = Date.now() - startTime;
            logger.warn(`[${config.name}] Попытка не удалась | ${duration}мс`);
            
            if (attempt >= maxRetries) throw error; // Если это последняя попытка, пробрасываем ошибку
            await new Promise(resolve => setTimeout(resolve, retryDelay));
        }
    }
};

try {
    logger.info('Инициализация cron-планировщика...');

    const scheduleJob = (config, handler) => {
        cron.schedule(config.schedule, async () => {
            logger.info(`[${config.name}] Запуск задачи по расписанию "${config.schedule}"`);
            try {
                await handler(config);
            } catch (error) {
                logger.error(`[${config.name}] Фатальная ошибка после всех попыток: ${error.message}`);
            }
        });
        logger.info(`Запланирована задача: ${config.name} (${config.schedule})`);
    };

    apiConfigs.forEach(config => scheduleJob(config, sendApiRequest));
    scriptConfigs.forEach(config => scheduleJob(config, runScript));

    logger.info(`Планировщик запущен. API-задач: ${apiConfigs.length}, скриптов: ${scriptConfigs.length}`);

} catch (error) {
    logger.error(`Критическая ошибка при инициализации cron-задач: ${error.message}`);
    process.exit(1);
}