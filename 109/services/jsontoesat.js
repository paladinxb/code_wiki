const fs = require('fs');
const path = require('path');
// Предполагаем, что logger.js лежит рядом, как в твоем исходном коде
const { createLogger } = require('./logger'); 

// Конфигурация
const config = {
    sourceDir: '/home/esat/services/jsontoesat/',
    targetDir: '/home/esat/services/jsontoesatm/',
    waitTime: 5000 // Задержка перед обработкой (5 сек)
};

// Настройка логирования
const logger = createLogger('jsontoesat'); 

// Форматирование логов
const logAction = (action, filename, size = 0, duration = 0, message = '') => {
    const actionPadded = action.padEnd(10);
    const sizeFormatted = formatSize(size).padStart(8);
    const durationFormatted = formatDuration(duration).padStart(7);
    logger.info(`${actionPadded} | ${sizeFormatted} | ${durationFormatted} | ${filename} ${message}`);
};

// Вспомогательные функции форматирования
const formatDuration = ms => ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`;
const formatSize = bytes => bytes < 1024 ? `${bytes}B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)}KB` : `${(bytes / 1048576).toFixed(1)}MB`;

// Проверка на ошибку ASOUPReply
const hasASOUPReplyError = (filePath) => {
    try {
        const content = fs.readFileSync(filePath, 'utf8');
        const data = JSON.parse(content);
        return data.message === "Тег 'ASOUPReply' не найден или пуст";
    } catch (e) { return false; }
};

// Проверка на содержимое "[]"
const isEmptyArrayContent = (filePath) => {
    try {
        const content = fs.readFileSync(filePath, 'utf8');
        return content.trim() === '[]';
    } catch (e) { return false; }
};

// Генерация нового имени файла (c TIMESTAMP)
const getNewFilename = filename => {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').substring(0, 19);
    const patterns = [
        { pattern: /^responce_disloc_attis\.json$/i, template: `at_dis_${timestamp}.json` },
        { pattern: /^responce_disloc_nmtp\.json$/i, template: `nmtp_dis_${timestamp}.json` },
        { pattern: /^responce_disloc_ut_emd\.json$/i, template: `ut_emd_dis_${timestamp}.json` },
        { pattern: /^responce_disloc_gut_emd\.json$/i, template: `gut_emd_dis_${timestamp}.json` },
        { pattern: /^response_disloc_at_emd\.json$/i, template: `at_emd_dis_${timestamp}.json` },        
        { pattern: /^zag_attis\.json$/i, template: `at_zag_${timestamp}.json` },
        { pattern: /^zag_nmtp\.json$/i, template: `nmtp_zag_${timestamp}.json` },
        { pattern: /^pps_nmtp\.json$/i, template: `nmtp_pps_${timestamp}.json` },
        { pattern: /^pps_attis\.json$/i, template: `at_pps_${timestamp}.json` },        
        { pattern: /^at_invoice_(\d+)_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.json$/i, template: matches => `at_inv_${matches[1]}_${timestamp}.json` }
    ];
    for (const { pattern, template } of patterns) {
        const matches = filename.match(pattern);
        if (matches) return typeof template === 'function' ? template(matches) : template;
    }
    return `${timestamp}.json`; // По умолчанию
};

// Очистка старых файлов
const cleanupOldFiles = () => {
    try {
        const files = fs.readdirSync(config.targetDir)
            .filter(file => fs.statSync(path.join(config.targetDir, file)).isFile())
            .sort((a, b) => {
                const statA = fs.statSync(path.join(config.targetDir, a));
                const statB = fs.statSync(path.join(config.targetDir, b));
                return statA.birthtimeMs - statB.birthtimeMs;
            });

        if (!files.length) return;

        const filePatterns = [
            { pattern: /^at_dis_/, max: 144 },
            { pattern: /^nmtp_dis_/, max: 144 },
            { pattern: /^ut_emd_dis_/, max: 144 },
            { pattern: /^at_inv_/, max: 100 },
            { pattern: /^gut_emd_dis_/, max: 144 },
            { pattern: /^at_emd_dis_/, max: 144 },           
            { pattern: /^nmtp_zag_/, max: 144 },
            { pattern: /^at_zag_/, max: 144 },
            { pattern: /^nmtp_pps_/, max: 50 },
            { pattern: /^att_pps_/, max: 50 },            
            { pattern: /^/, max: 50 } 
        ];

        const fileGroups = {};
        files.forEach(file => {
            const patternInfo = filePatterns.find(p => p.pattern.test(file));
            const type = patternInfo ? filePatterns.indexOf(patternInfo) : 'other';
            if (!fileGroups[type]) fileGroups[type] = [];
            fileGroups[type].push(file);
        });

        Object.entries(fileGroups).forEach(([type, groupFiles]) => {
            const typeConfig = filePatterns[type] || { max: 50 };
            const toRemove = groupFiles.length - typeConfig.max;
            
            if (toRemove > 0) {
                groupFiles.slice(0, toRemove).forEach(file => {
                    try {
                        fs.unlinkSync(path.join(config.targetDir, file));
                        logAction('Удален', file, 0, 0, `| Лимит ${typeConfig.max}`);
                    } catch (err) {
                        logAction('Ошибка', file, 0, 0, `| Не удалось удалить: ${err.message}`);
                    }
                });
            }
        });
    } catch (err) {
        logAction('Ошибка', 'Очистка', 0, 0, `| ${err.message}`);
    }
};

// Обработка файла
const processFile = async filePath => {
    const startTime = Date.now();
    const filename = path.basename(filePath);

    try {
        const stats = fs.statSync(filePath);
        logAction('Обнаружен', filename, stats.size, 0, `| В папке: ${fs.readdirSync(config.sourceDir).length}`);

        // Ждем 5 сек
        await new Promise(resolve => setTimeout(resolve, config.waitTime));

        if (!fs.existsSync(filePath)) {
            logAction('Пропущен', filename, 0, Date.now() - startTime, '| Файл исчез');
            return;
        }

        if (hasASOUPReplyError(filePath)) {
            fs.unlinkSync(filePath);
            logAction('Удален', filename, stats.size, Date.now() - startTime, '| Ошибка ASOUPReply');
            return;
        }

        if (isEmptyArrayContent(filePath)) {
            fs.unlinkSync(filePath);
            logAction('Удален', filename, stats.size, Date.now() - startTime, '| Пустой массив []');
            return;
        }

        cleanupOldFiles();
        const newFilename = getNewFilename(filename);
        const targetPath = path.join(config.targetDir, newFilename);

        const moveStart = Date.now();
        fs.renameSync(filePath, targetPath);
        const moveTime = Date.now() - moveStart;

        logAction('Перемещен', newFilename, stats.size, moveTime, `-> jsontoesatm`);

    } catch (err) {
        logAction('Ошибка', filename, 0, Date.now() - startTime, `| ${err.message}`);
    }
};

// Мониторинг
const watchDirectory = () => {
    const processedFiles = new Set();

    // Инициализация: проверка существующих файлов
    try {
        fs.readdirSync(config.sourceDir).forEach(file => {
            const filePath = path.join(config.sourceDir, file);
            if (fs.statSync(filePath).isFile()) processFile(filePath);
        });
    } catch (e) { logger.error(`Ошибка чтения директории: ${e.message}`); }

    // Слежка
    const watcher = fs.watch(config.sourceDir, (eventType, filename) => {
        if (!filename) return;
        if (processedFiles.has(filename)) return;

        const filePath = path.join(config.sourceDir, filename);
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            processedFiles.add(filename);
            processFile(filePath).finally(() => processedFiles.delete(filename));
        }
    });

    return () => {
        watcher.close();
        logAction('Остановка', 'Мониторинг', 0, 0, 'Stop');
    };
};

// START
logAction('Старт', 'Скрипт', 0, 0, `Source: ${config.sourceDir}`);
const stopWatching = watchDirectory();

process.on('SIGINT', () => {
    stopWatching();
    process.exit(0);
});