const cron = require('node-cron');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const lockfile = require('proper-lockfile');
const WORKFLOW = require('./workflow-definition');
const { createLogger } = require('./logger'); 

const logger = createLogger('orchestrator');

// Максимальное время жизни одного запуска в миллисекундах (5 минут)
const RUN_TIMEOUT_MS = 5 * 60 * 1000; 

// --- Утилита для атомарной работы с файлом ---
async function atomicUpdate(updater) {
    const stateFile = WORKFLOW.stateFile;
    let release;
    try {
        fs.writeFileSync(stateFile, '', { flag: 'a' });
        release = await lockfile.lock(stateFile, { retries: 5, minTimeout: 500, stale: 60000 });
        let state = {};
        const fileContent = fs.readFileSync(stateFile, 'utf-8');
        if (fileContent) {
            try { state = JSON.parse(fileContent); } catch (e) {
                logger.error(`[ATOMIC_UPDATE] Ошибка парсинга state.json. Файл будет перезаписан. Ошибка: ${e.message}`);
            }
        }
        const newState = await updater(state);
        if (newState) fs.writeFileSync(stateFile, JSON.stringify(newState, null, 2));
    } catch (error) {
        logger.error(`[ATOMIC_UPDATE] Не удалось получить блокировку файла или произошла другая ошибка: ${error.message}`);
    } finally {
        if (release) await release();
    }
}

// --- Исполнители задач ---
const execFileAsync = promisify(execFile);
async function executeApiTask(config) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000);
    try {
        const response = await fetch(config.url, { method: config.method, signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP Ошибка: ${response.status}`);
        logger.info(`[${config.name}] API-запрос к ${config.url} вернул статус ${response.status}`);
    } finally { clearTimeout(timeoutId); }
}
async function executeDelayTask(config) {
    const delay = config.duration_ms || 1000;
    logger.info(`[${config.name}] Начинаю задержку в ${delay / 1000} секунд...`);
    await new Promise(resolve => setTimeout(resolve, delay));
    logger.info(`[${config.name}] Задержка завершена.`);
}
async function executeScriptTask(config) {
    const pythonCommand = config.pythonExecutable || 'python3';
    const scriptPath = path.join(WORKFLOW.pythonScriptsPath, config.path);
    logger.info(`[${config.name}] Выполняю скрипт: ${pythonCommand} ${scriptPath}`);

    return new Promise((resolve, reject) => {
        const child = spawn(pythonCommand, [scriptPath]);

        // Функция для обработки и логирования данных из потоков
        const logStream = (data, level = 'info') => {
            const lines = data.toString().split('\n').filter(line => line.trim() !== '');
            // ИЗМЕНЕНИЕ ЗДЕСЬ: убрали префикс [SCRIPT]
            lines.forEach(line => logger[level](`[${config.name}] ${line}`));
        };

        // Слушаем стандартный вывод (теперь это будут INFO логи из Python)
        child.stdout.on('data', (data) => {
            logStream(data, 'info');
        });

        // Слушаем поток ошибок (теперь это будут WARN/ERROR логи из Python)
        child.stderr.on('data', (data) => {
            logStream(data, 'warn');
        });

        // Обрабатываем ошибки самого процесса
        child.on('error', (error) => {
            logger.error(`[${config.name}] Не удалось запустить скрипт: ${error.message}`);
            reject(new Error(`Не удалось запустить скрипт: ${error.message}`));
        });

        // Завершение процесса
        child.on('close', (code) => {
            if (code === 0) {
                resolve();
            } else {
                reject(new Error(`Скрипт завершился с кодом ошибки ${code}`));
            }
        });
    });
}

// --- ЦЕНТРАЛИЗОВАННАЯ ФУНКЦИЯ-ТРИГГЕР ---
async function triggerReadyTasks() {
    await atomicUpdate(state => {
        if (state.status !== 'running') return null;
        const tasksToLaunch = Object.keys(WORKFLOW.tasks).filter(taskId => {
            const task = WORKFLOW.tasks[taskId];
            return state.tasks[taskId]?.status === 'pending' && task.dependencies.every(depId => state.tasks[depId]?.status === 'success');
        });

        if (tasksToLaunch.length > 0) {
            logger.info(`[TRIGGER] Найдены готовые к запуску задачи: ${tasksToLaunch.join(', ')}`);
            tasksToLaunch.forEach(taskId => {
                state.tasks[taskId].status = 'queued';
                const worker = spawn('node', [__filename, 'run', taskId], { detached: true, stdio: 'inherit' });
                worker.unref();
            });
            return state;
        }

        const allTaskIds = Object.keys(WORKFLOW.tasks);
        const isWorkflowComplete = allTaskIds.every(id => state.tasks[id]?.status === 'success');
        const hasFailedTasks = allTaskIds.some(id => state.tasks[id]?.status === 'failed');

        if (isWorkflowComplete) {
            logger.info(`[SYSTEM] Все задачи успешно выполнены. Завершаю поток работ (run_id: ${state.run_id}).`);
            state.status = 'completed';
            return state;
        }
        if (hasFailedTasks) {
            logger.warn(`[SYSTEM] Обнаружены проваленные задачи. Завершаю поток работ с ошибкой (run_id: ${state.run_id}).`);
            state.status = 'failed';
            return state;
        }
        return null;
    });
}

// --- Логика ЗАПУСКА ПОТОКА (Initiator) ---
async function startWorkflow() {
    logger.info(`==========================================================`)
    logger.info(`[INITIATOR] Cron сработал. Проверяю статус потока работ...`);
    let shouldStartNewRun = false;

    await atomicUpdate(state => {
        if (!state.status || state.status === 'completed' || state.status === 'failed') {
            shouldStartNewRun = true;
            return null;
        }

        if (state.status === 'running') {
            try {
                const runStartTime = new Date(state.run_id.replace(/-\d{3}Z$/, '.000Z').replace(/-/g, ':').replace('T', ' '));
                const currentTime = new Date();
                if (currentTime - runStartTime > RUN_TIMEOUT_MS) {
                    logger.error(`[INITIATOR] Обнаружен зависший запуск (run_id: ${state.run_id}). Прошло больше ${RUN_TIMEOUT_MS / 60000} минут. Принудительно завершаю его.`);
                    state.status = 'failed';
                    shouldStartNewRun = true;
                    return state;
                } else {
                    logger.warn(`[INITIATOR] Предыдущий запуск (run_id: ${state.run_id}) еще выполняется. Пропускаю.`);
                    shouldStartNewRun = false;
                    return null;
                }
            } catch (e) {
                logger.error(`[INITIATOR] Не удалось распарсить run_id для проверки таймаута: ${state.run_id}. Сбрасываю состояние. Ошибка: ${e.message}`);
                shouldStartNewRun = true;
                return {};
            }
        }
    });

    if (shouldStartNewRun) {
        await atomicUpdate(state => {
            const run_id = new Date().toISOString().replace(/[:.]/g, '-');
            const newState = { run_id, status: 'running', tasks: {} };
            Object.keys(WORKFLOW.tasks).forEach(taskId => newState.tasks[taskId] = { status: 'pending' });
            logger.info(`[INITIATOR] Начинаю новый запуск потока работ: ${run_id}`);
            return newState;
        });
        await triggerReadyTasks();
    }
}

// --- Логика ВЫПОЛНЕНИЯ ЗАДАЧИ (Worker) ---
async function runTask(taskId) {
    logger.info(`[${taskId}] Процесс-воркер запущен.`);
    const taskConfig = { ...WORKFLOW.tasks[taskId], name: taskId };
    if (!taskConfig.type) { logger.error(`[${taskId}] Определение задачи не найдено!`); return; }
    
    await atomicUpdate(state => {
        if (state.tasks[taskId]) state.tasks[taskId].status = 'running';
        return state;
    });

    let taskSucceeded = false;
    try {
        if (taskConfig.type === 'api') {
            await executeApiTask(taskConfig);
        } else if (taskConfig.type === 'script') {
            await executeScriptTask(taskConfig);
        } else if (taskConfig.type === 'delay') {
            await executeDelayTask(taskConfig);
        }
        taskSucceeded = true;
    } catch (error) {
        logger.error(`[${taskId}] Выполнение провалено: ${error.message}`);
        taskSucceeded = false;
    }

    await atomicUpdate(state => {
        if (state.tasks[taskId]) {
            state.tasks[taskId].status = taskSucceeded ? 'success' : 'failed';
        }
        return state;
    });
    
    // Вызываем триггер в любом случае, чтобы он мог завершить workflow, если задача провалилась
    await triggerReadyTasks();
    
    logger.info(`[${taskId}] Процесс-воркер завершен.`);
}

// --- Главный маршрутизатор команд ---
const command = process.argv[2];
const argument = process.argv[3];
if (command === 'run') {
    runTask(argument);
} else {
    logger.info(`Оркестратор запущен в режиме инициатора. Планирую cron-задачу.`);
    cron.schedule(WORKFLOW.schedule, startWorkflow);
}