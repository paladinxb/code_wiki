const cron = require('node-cron');
const { createLogger } = require('./logger');
const { addJob } = require('../utils/jobQ')

const logger = createLogger('asu-cron');

// Расписание
const CONFIGS = {
    api: [

        { name: 'download_disloc_nmtp', url: 'http://localhost:50070/soap/disloc/nmtp', method: 'GET', schedule: '*/10 * * * *' },
        { name: 'download_disloc_attis', url: 'http://localhost:50070/soap/disloc/attis', method: 'GET', schedule: '*/10 * * * *' },
        { name: 'download_disloc_at_emd', url: 'http://localhost:50070/soap/disloc/at_emd', method: 'GET', schedule: '*/10 * * * *' },
        { name: 'download_filed_nmtp', url: 'http://localhost:50070/soap/disloc/filed-cars-nmtp', method: 'GET', schedule: '*/30 * * * *' },
        { name: 'download_pps_nmtp', url: 'http://localhost:50070/soap/disloc/pps-status-nmtp', method: 'GET', schedule: '*/30 * * * *' },
        // Проверка актуальных оформленных накладных из дислокаций (по обоим дислокациям из ЭТРАН НП)
        { name: 'invoice_disloc_check', url: 'http://localhost:50060/soap/invoice/disloc-check', method: 'POST', schedule: '4,14,24,34,44,54 * * * *' },
        // эндпоинты для отчетов из вектора
        { name: 'report_filed_vector', url: 'http://localhost:50060/db/vector/report/filed', method: 'GET', schedule: '4 14,24,34,44,54 * * * *' },
        { name: 'report_clean_vector', url: 'http://localhost:50060/db/vector/report/clean', method: 'GET', schedule: '4,14,24,34,44,54 * * * *' },        

        { name: 'invoice_new_nmtp', url: 'http://94.125.52.125:55556/api/soap/invoice-new-nmtp', method: 'POST', schedule: '30 12 * * * *' },
        { name: 'invoice_new_attis', url: 'http://94.125.52.125:55556/api/soap/invoice-new-at', method: 'POST', schedule: '12 * * * *' },
        { name: 'new_invoice_attis_db', url: 'http://localhost:50060/db/vector/new_invoice', method: 'GET', schedule: '30 15 * * *' }
    ],
    scripts: [
        { name: 'UPDATE_INVOICE_POOR', path: 'invoice_db_poor.py', schedule: '13 * * * *' },
        { name: 'WATCHER_INVOICE', path: 'invoice_db_watcher.py', schedule: '15 13 * * * *' },
        //{ name: 'UPDATE_INVOICE_RICH', path: 'invoice_update.py', schedule: '40 3,13,23,33,43,53 * * * *' },

    ]
};

// Выполнение API
const sendApiRequest = async (config, maxRetries = 3, retryDelay = 5000) => {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const startTime = Date.now();
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 60000); // 60-секундный таймаут

        try {
            logger.info(`[${config.name}] Попытка ${attempt}/${maxRetries}`);
            const response = await fetch(config.url, {
                method: config.method,
                body: config.data ? JSON.stringify(config.data) : undefined,
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            
            logger.info(`[${config.name}] Успех (${response.status}) | ${Date.now() - startTime}мс`);
            return; // Успешно выходим из цикла

        } catch (error) {
            clearTimeout(timeoutId);
            const errorName = error.name === 'AbortError' ? 'Таймаут' : error.message;
            
            if (attempt < maxRetries) {
                logger.warn(`[${config.name}] Ошибка (${attempt}): ${errorName}. Повтор через ${retryDelay / 1000}с...`);
                await new Promise(resolve => setTimeout(resolve, retryDelay));
            } else {
                logger.error(`[${config.name}] Фатальная ошибка после ${attempt} попыток: ${errorName}`);
                throw error; // Пробрасываем ошибку, чтобы её поймал обработчик в cron.schedule
            }
        }
    }
};

// Запуск PYTHON скриптов в очередь
const addScriptToQueue = (config) => {
    // Эта функция теперь синхронная и не требует async/await или Promise
    try {
        const scriptName = config.path; // Используем имя файла как идентификатор задачи
        logger.info(`[${config.name}] Добавление скрипта "${scriptName}" в очередь.`);
        addJob(scriptName);
        
        // Возвращаем Promise.resolve(), чтобы соответствовать сигнатуре обработчика
        return Promise.resolve(); 
    } catch (error) {
        // Эта ошибка может возникнуть только если сама функция addJob сломана.
        logger.error(`[${config.name}] Критическая ошибка при добавлении задачи в очередь: ${error.message}`);
        return Promise.reject(error);
    }
};

try {
    logger.info('Инициализация cron-планировщика...');

    const scheduleJob = (config, handler) => {
        if (!cron.validate(config.schedule)) {
            logger.error(`[${config.name}] Неверный формат расписания: "${config.schedule}". Задача пропущена.`);
            return;
        }
        cron.schedule(config.schedule, () => {
            logger.info(`[${config.name}] Запуск задачи по расписанию`);
            handler(config).catch(() => {
                logger.info(`[${config.name}] Задача завершилась с ошибкой.`);
            });
        });
        logger.info(`Запланирована задача: ${config.name} (${config.schedule})`);
    };

    CONFIGS.api.forEach(config => scheduleJob(config, sendApiRequest));
    
    // ИЗМЕНЕНИЕ: Для скриптов используется новый обработчик
    CONFIGS.scripts.forEach(config => scheduleJob(config, addScriptToQueue));

    logger.info(`Планировщик запущен. API-задач: ${CONFIGS.api.length}, скриптов: ${CONFIGS.scripts.length}`);

} catch (error) {
    logger.error(`Критическая ошибка при инициализации cron-задач: ${error.message}`);
    process.exit(1);
}