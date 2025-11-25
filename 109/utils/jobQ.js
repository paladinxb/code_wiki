// /home/esat/utils/jobQ.js

const { v4: uuidv4 } = require('uuid');

// --- ЗАВИСИМОСТИ С ЗАЩИТОЙ ОТ ПАДЕНИЯ ---
let executePythonScript, createLogger, processJobForOrchestrator;

try {
    executePythonScript = require('../services/scriptRunner').executePythonScript;
    createLogger = require('../services/logger').createLogger;
} catch (e) {
    console.error('[job-queue] FATAL: Не удалось загрузить базовые модули scriptRunner или logger. Очередь не будет работать.', e);
    // Экспортируем "пустышки", чтобы приложение не упало при require
    module.exports = { addJob: () => {}, addJobAndWait: () => {} };
    return;
}

try {
    processJobForOrchestrator = require('../services/orchestrator-agent').processJobForOrchestrator;
} catch (e) {
    console.warn('[job-queue] WARN: Модуль orchestrator-agent не найден. Задачи от оркестратора не будут обрабатываться.');
    processJobForOrchestrator = null;
}

// --- ИНИЦИАЛИЗАЦИЯ ОЧЕРЕДИ ---
const logger = createLogger('job-queue');
const jobQueue = [];
let isProcessing = false;
const waitingJobs = new Map();

// --- ГЛАВНЫЙ ОБРАБОТЧИК ОЧЕРЕДИ ---
async function processQueue() {
    if (isProcessing || jobQueue.length === 0) {
        return;
    }

    isProcessing = true;
    const job = jobQueue.shift();

    logger.info(`Начинаем выполнение задачи: скрипт ${job.scriptName} (Тип: ${job.type}, Job ID: ${job.jobId || 'N/A'})`);

    try {
        switch (job.type) {
            // Задача от оркестратора: выполнить и передать управление агенту
            case 'orchestrator':
                if (!processJobForOrchestrator) {
                    throw new Error('Получена задача от оркестратора, но orchestrator-agent не загружен.');
                }
                await processJobForOrchestrator(job);
                break;

            // Синхронная задача: выполнить и вернуть результат (stdout) тому, кто ждет
            case 'sync':
                const syncResult = await executePythonScript(job.scriptName, logger);
                if (waitingJobs.has(job.jobId)) {
                    waitingJobs.get(job.jobId).resolve(syncResult.stdout);
                    waitingJobs.delete(job.jobId);
                }
                break;
            
            // Асинхронная задача по умолчанию: просто выполнить
            case 'async':
            default:
                await executePythonScript(job.scriptName, logger);
                break;
        }
        logger.info(`Задача для скрипта ${job.scriptName} успешно выполнена.`);

    } catch (error) {
        logger.error(`Задача для скрипта ${job.scriptName} завершилась с ошибкой: ${error.message || 'Неизвестная ошибка'}`);
        
        // Если провалилась синхронная задача, нужно сообщить об ошибке тому, кто ждет
        if (job.type === 'sync' && waitingJobs.has(job.jobId)) {
            waitingJobs.get(job.jobId).reject(error);
            waitingJobs.delete(job.jobId);
        }
        // Ошибки в других типах задач просто логируются
    } finally {
        isProcessing = false;
        process.nextTick(processQueue);
    }
}

// --- ФУНКЦИЯ ДЛЯ ДОБАВЛЕНИЯ ЗАДАЧ В ОЧЕРЕДЬ ---
function addJob(jobData) {
    // Обратная совместимость: если передана просто строка, считаем ее асинхронной задачей
    if (typeof jobData === 'string') {
        jobData = { scriptName: jobData, type: 'async' };
    }

    // Строгая проверка: у задачи должен быть тип и имя скрипта
    if (!jobData.scriptName || !jobData.type) {
        logger.warn(`Попытка добавить задачу без scriptName или type. Задача отклонена.`, jobData);
        return;
    }

    logger.info(`Добавление задачи в очередь: ${jobData.scriptName} (Тип: ${jobData.type}, Job ID: ${jobData.jobId || 'N/A'})`);
    jobQueue.push(jobData);
    process.nextTick(processQueue);
}

// --- ФУНКЦИЯ ДЛЯ ДОБАВЛЕНИЯ ЗАДАЧ С ОЖИДАНИЕМ РЕЗУЛЬТАТА ---
function addJobAndWait(scriptName) {
    if (!scriptName) {
        return Promise.reject(new Error('Имя скрипта не может быть пустым'));
    }

    const jobId = uuidv4();
    logger.info(`Добавление СИНХРОННОЙ задачи в очередь: ${scriptName} (Job ID: ${jobId})`);

    return new Promise((resolve, reject) => {
        waitingJobs.set(jobId, { resolve, reject });
        // Явно указываем тип 'sync'
        addJob({ scriptName, jobId, type: 'sync' });
    });
}

// --- ЭКСПОРТ ---
module.exports = {
    addJob,
    addJobAndWait 
};