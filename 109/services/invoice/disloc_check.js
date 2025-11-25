// 1 шаг: Проверка актуального списка накладных
const fs = require('fs');
const path = require('path');

const { createLogger } = require('/home/esat/services/logger');

// Конфиг
const TARGET_DIR = '/home/esat/services/jsontoesatm';
const LAST_RUN_LOG_FILE = path.join(__dirname, 'disloc_check_last.txt');
const ACTUAL_INVOICE_LIST_FILE = path.join(__dirname, 'actual_invoice_list.txt');

const logger = createLogger('disloc-check');

// Приводит номер накладной к единому формату (кириллица).
function normalizeInvoiceNumber(invoiceNumber) {
    if (typeof invoiceNumber !== 'string') return '';
    const charMap = {'A': 'А', 'B': 'В', 'E': 'Е', 'K': 'К', 'M': 'М', 'H': 'Н', 'O': 'О', 'P': 'Р', 'C': 'С', 'T': 'Т', 'X': 'Х', 'Y': 'У'};
    return invoiceNumber.toUpperCase().replace(/[ABEKMHOPCTXY]/g, match => charMap[match]);
}

// Читает временную метку последнего запуска.
function getLastRunTime() {
    try {
        if (fs.existsSync(LAST_RUN_LOG_FILE)) {
            const lastRunTimestamp = fs.readFileSync(LAST_RUN_LOG_FILE, 'utf8');
            return lastRunTimestamp ? new Date(lastRunTimestamp) : new Date(0);
        }
    } catch (error) {
        logger.error(`Ошибка при чтении файла последнего запуска: ${error.message}`);
    }
    return new Date(0);
}

// Сохраняет временную метку текущего запуска.
function saveCurrentRunTime(date) {
    try {
        fs.writeFileSync(LAST_RUN_LOG_FILE, date.toISOString(), 'utf8');
        logger.info(`Время последнего запуска обновлено: ${date.toISOString()}`);
    } catch (error) {
        logger.error(`Ошибка при сохранении времени запуска: ${error.message}`);
    }
}

// Загружает существующий список накладных, сохраняя ВСЕ столбцы.
function loadExistingInvoices() {
    const invoiceMap = new Map();
    try {
        if (fs.existsSync(ACTUAL_INVOICE_LIST_FILE)) {
            const fileContent = fs.readFileSync(ACTUAL_INVOICE_LIST_FILE, 'utf8');
            const lines = fileContent.split('\n');

            for (const line of lines) {
                if (line.trim() === '') continue;
                
                const parts = line.split(',');
                if (parts[0]) {
                    const normalizedNomNak = normalizeInvoiceNumber(parts[0].trim());
                    invoiceMap.set(normalizedNomNak, parts.map(p => p.trim()));
                }
            }
            logger.info(`Загружено ${invoiceMap.size} существующих записей из ${ACTUAL_INVOICE_LIST_FILE}`);
        } else {
            logger.info(`Файл ${ACTUAL_INVOICE_LIST_FILE} не найден, будет создан новый.`);
        }
    } catch (error) {
        logger.error(`Ошибка при чтении файла ${ACTUAL_INVOICE_LIST_FILE}: ${error.message}`);
    }
    return invoiceMap;
}

// Основная функция
async function checkNewFiles() {
    logger.info('Запуск сессии обновления списка накладных');

    const lastRunTime = getLastRunTime();
    logger.info(`Последний запуск был: ${lastRunTime.toISOString()}`);
    
    const invoiceMap = loadExistingInvoices();
    const currentRunTime = new Date();
    
    try {
        // 1. Ищем и выбираем самые свежие файлы дислокации
        const allFiles = fs.readdirSync(TARGET_DIR);
        const newFilesList = [];
        for (const file of allFiles) {
            if (file.startsWith('at_dis') || file.startsWith('nmtp_dis')) {
                const filePath = path.join(TARGET_DIR, file);
                try {
                    const stats = fs.statSync(filePath);
                    if (stats.birthtime > lastRunTime) {
                        newFilesList.push({ name: file, path: filePath, creationTime: stats.birthtime });
                    }
                } catch (statError) { logger.warn(`Не удалось получить метаданные для файла ${file}: ${statError.message}`); }
            }
        }
        
        if (newFilesList.length === 0) {
            logger.info('Новых файлов дислокации не найдено.');
            saveCurrentRunTime(currentRunTime); // Обновляем время, даже если файлов нет, чтобы не проверять их снова
            return;
        }

        const filesToProcess = [];
        let processedAtFiles = false;
        let processedNmtpFiles = false;
        const atCandidates = newFilesList.filter(f => f.name.startsWith('at_dis'));
        const nmtpCandidates = newFilesList.filter(f => f.name.startsWith('nmtp_dis'));

        if (atCandidates.length > 0) {
            filesToProcess.push(atCandidates.reduce((a, b) => a.creationTime > b.creationTime ? a : b));
            processedAtFiles = true;
        }
        if (nmtpCandidates.length > 0) {
            filesToProcess.push(nmtpCandidates.reduce((a, b) => a.creationTime > b.creationTime ? a : b));
            processedNmtpFiles = true;
        }
        logger.info(`Найдено ${newFilesList.length} новых файлов. Выбрано для обработки: ${filesToProcess.length}`);

        // 2. Собираем актуальные данные из выбранных файлов
        const currentInvoicesSet = new Map();
        for (const fileToProcess of filesToProcess) {
            const sourceType = fileToProcess.name.startsWith('at_dis') ? 'at_disloc' : 'nmtp_disloc';
            logger.info(`Обрабатываем файл (${sourceType}): ${fileToProcess.name}`);
            try {
                const fileContent = fs.readFileSync(fileToProcess.path, 'utf8');
                const jsonData = JSON.parse(fileContent);
                const vagonsArray = jsonData?.data?.getReferenceSPV4664Response?.vagons;

                if (Array.isArray(vagonsArray)) {
                    for (const item of vagonsArray) {
                        if (item && item.NOM_NAK && item.DATE_NACH) {
                            const normalizedNomNak = normalizeInvoiceNumber(item.NOM_NAK);
                            currentInvoicesSet.set(normalizedNomNak, { date: item.DATE_NACH, source: sourceType });
                        }
                    }
                }
            } catch (e) { logger.error(`Ошибка при обработке JSON из файла ${fileToProcess.name}: ${e.message}`); }
        }

        // 3. Интеллектуальное обновление и добавление
        for (const [nomNak, newData] of currentInvoicesSet.entries()) {
            const existingParts = invoiceMap.get(nomNak);
            if (existingParts) {
                // Если запись существует, обновляем только дату (индекс 1) и источник (индекс 2)
                existingParts[1] = newData.date;
                existingParts[2] = newData.source;
            } else {
                invoiceMap.set(nomNak, [nomNak, newData.date, newData.source]);
            }
        }

        // 4. Логика удаления
        const keysToDelete = [];
        if (processedAtFiles) {
            for (const [nomNak, parts] of invoiceMap.entries()) {
                if (parts[2] === 'at_disloc' && !currentInvoicesSet.has(nomNak)) {
                    keysToDelete.push(nomNak);
                }
            }
        }
        if (processedNmtpFiles) {
            for (const [nomNak, parts] of invoiceMap.entries()) {
                if (parts[2] === 'nmtp_disloc' && !currentInvoicesSet.has(nomNak)) {
                    keysToDelete.push(nomNak);
                }
            }
        }
        
        if (keysToDelete.length > 0) {
            const deletedInvoicesString = keysToDelete.join(', ');
            logger.info(`Будут удалены неактуальные накладные (${keysToDelete.length} шт.): ${deletedInvoicesString}`);
            for (const key of keysToDelete) {
                invoiceMap.delete(key);
            }
        }

        // 5. Запись результата
        const invoiceArray = Array.from(invoiceMap.values());
        const lines = invoiceArray.map(parts => parts.join(',')); // Просто объединяем все части обратно
        const fileContentToWrite = lines.join('\n');

        fs.writeFileSync(ACTUAL_INVOICE_LIST_FILE, fileContentToWrite, 'utf8');
        logger.info(`Файл ${ACTUAL_INVOICE_LIST_FILE} успешно обновлен. Всего актуальных записей: ${invoiceMap.size}`);

        saveCurrentRunTime(currentRunTime);

    } catch (error) {
        if (error.code === 'ENOENT') {
            logger.error(`Критическая ошибка: Директория не найдена по пути "${TARGET_DIR}".`);
        } else {
            logger.error(`Произошла непредвиденная ошибка в основном блоке: ${error.message}`);
        }
    } finally {
        logger.info('Сессия обновления завершена');
    }
}

// Запускаем основную функцию
checkNewFiles();