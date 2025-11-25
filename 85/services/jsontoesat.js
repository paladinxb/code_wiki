const fs = require('fs');
const path = require('path');
const chokidar = require('chokidar');

// Конфигурация
const config = {
    sourceDir: '/opt/myserver/services/jsontoesat/',
    targetDir: '/opt/myserver/services/jsontoesatm/',
    waitTime: 5000 // 5 секунд ожидания
};
const logDir = '/opt/myserver/logs/';
const logFile = 'jsontoesat.log';
const logPath = path.join(logDir, logFile);

if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });

// Функция логирования
const log = (action, name, size, duration, info = '') => {
    const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);
    
    if (arguments.length === 1) { // Для простых сообщений
        const logEntry = `${timestamp} - INFO - ${action}\n`;
        console.log(logEntry.trim());
        fs.appendFile(logPath, logEntry, (err) => {
            if (err) console.error(`${timestamp} - ERROR - Ошибка записи лога: ${err.message}`);
        });
    } else { // Для подробного логирования
        const sizeStr = size ? `| ${formatSize(size).padEnd(6)}` : '';
        const message = `[${timestamp}] ${action.padEnd(10)}: ${name.padEnd(30)} ${sizeStr}| ${formatDuration(duration).padEnd(5)} ${info}`;
        console.log(message);
        fs.appendFile(logPath, message + '\n', (err) => {
            if (err) console.error(`${timestamp} - ERROR - Ошибка записи лога: ${err.message}`);
        });
    }
};

// Создаем целевую папку
if (!fs.existsSync(config.targetDir)) {
    fs.mkdirSync(config.targetDir, { recursive: true });
}

// Форматирование времени
function formatDuration(ms) {
    return ms < 1000 ? `${ms}мс` : `${(ms/1000).toFixed(2)}с`;
}

// Форматирование размера
function formatSize(bytes) {
    if (bytes < 1024) return `${bytes}Б`;
    if (bytes < 1048576) return `${(bytes/1024).toFixed(1)}КБ`;
    return `${(bytes/1048576).toFixed(1)}МБ`;
}

// Генерация имени файла
function getNewFilename() {
    return new Date().toISOString()
        .replace(/[:.]/g, '-')
        .replace('T', '_')
        .substring(0, 19) + '.json';
}

// Обработка файла
async function processFile(filePath) {
    const startTime = Date.now();
    const filename = path.basename(filePath);
    
    try {
        // Получаем информацию о файле
        const stats = fs.statSync(filePath);
        const sourceCount = fs.readdirSync(config.sourceDir).length;
        
        log('Обнаружен', filename, stats.size, 0, `| исходная: ${sourceCount}`);
        
        // Ожидание завершения записи
        await new Promise(resolve => setTimeout(resolve, config.waitTime));
        
        if (!fs.existsSync(filePath)) {
            log('Ошибка', filename, 0, Date.now()-startTime, '| файл исчез');
            return;
        }
        
        // Перемещение файла
        const moveStart = Date.now();
        const newFilename = getNewFilename();
        fs.renameSync(filePath, path.join(config.targetDir, newFilename));
        const moveTime = Date.now() - moveStart;
        const targetCount = fs.readdirSync(config.targetDir).length;
        
        log('Перемещен', newFilename, stats.size, moveTime, `| целевая: ${targetCount}`);
        
    } catch (err) {
        log('Ошибка', filename, 0, Date.now()-startTime, `| ${err.message}`);
    }
}

// Инициализация
console.log(`Мониторинг: ${config.sourceDir}`);
console.log(`Приемник: ${config.targetDir}`);

// Наблюдатель
const watcher = chokidar.watch(config.sourceDir, {
    ignored: /(^|[\/\\])\../,
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: {
        stabilityThreshold: 2000,
        pollInterval: 100
    }
});

watcher
    .on('add', filePath => processFile(filePath))
    .on('error', err => console.error(`Ошибка: ${err.message}`));

// Завершение работы
process.on('SIGINT', () => {
    watcher.close();
    console.log('Остановлен по SIGINT');
    process.exit(0);
});