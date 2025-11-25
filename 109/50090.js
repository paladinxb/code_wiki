const express = require('express');
const path = require('path');
const fs = require('fs');
const fsp = require('fs').promises
const { createLogger } = require('./services/logger');
const archiver = require('archiver');

const app = express();
const PORT = 50090;

const logger = createLogger('50090');  //почему ни одного лога не пишет осталось тайной, добавила импорт на будущее

const VALID_API_KEY = 'tF77ljh35@^&1?$*&';
const SERVER_IP = '109.71.242.169';

const REPORTS_CONFIG = {
    filed: '/home/esat/services/output/filed_data.json',
    clean: '/home/esat/services/output/clean_data.json'
};

// Middleware
app.use(express.json({ limit: '10mb' }));
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, X-API-Key');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS, DELETE');
    next();
});
app.use((req, res, next) => {
    logger.info(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`);
    next();
});

// Вспомогательная фукнция обработки ошибок
function handleError(res, error, context, statusCode = 500) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error(`[${context}] Ошибка: ${errorMessage}`);
    res.status(statusCode).json({
        success: false,
        error: context,
        details: errorMessage
    });
}

// Middleware для проверки API ключа
function validateApiKey(req, res, next) {
    const apiKey = req.headers['x-api-key'];
    
    if (req.method === 'OPTIONS') {
        return next();
    }
    
    if (!apiKey) {
        logger.warn(`[API Key] Отсутствует X-API-Key для ${req.method} ${req.originalUrl}`);
        return res.status(401).json({ 
            error: 'API Key required',
            message: 'Please provide X-API-Key header' 
        });
    }
    
    if (apiKey !== VALID_API_KEY) {
        logger.warn(`[API Key] Неверный ключ для ${req.method} ${req.originalUrl}`);
        return res.status(403).json({ 
            error: 'Invalid API Key',
            message: 'The provided API key is invalid' 
        });
    }
    
    logger.info(`[API Key] Валидный ключ для ${req.method} ${req.originalUrl}`);
    next();
}

app.use('/api', validateApiKey); // валидация всех api маршрутов на этом сервере, а не только files

// Читает файл отчета (С КОНЦА) о подаче и об уборке в /home/esat/services/output и возвращает все строки, которые новее, чем lastKnownTimestamp. 
async function getNewReportData(reportPath, lastKnownTimestamp) {
    let fileHandle;
    try {
        await fsp.access(reportPath);
    } catch (e) {
        logger.warn(`[getNewReportData] Файл отчета не найден: ${reportPath}`);
        return [];
    }

    const newRecords = [];
    
    try {
        fileHandle = await fsp.open(reportPath, 'r');
        const stats = await fileHandle.stat();
        let position = stats.size;
        
        const bufferSize = 1024;
        const buffer = Buffer.alloc(bufferSize);
        let remaining = '';
        let keepReading = true;

        while (position > 0 && keepReading) {
            const readPosition = Math.max(0, position - bufferSize);
            const bytesToRead = position - readPosition;
            await fileHandle.read(buffer, 0, bytesToRead, readPosition);
            
            const chunk = buffer.toString('utf8', 0, bytesToRead) + remaining;
            const lines = chunk.split('\n');
            remaining = lines.shift(); 
            
            for (let i = lines.length - 1; i >= 0; i--) {
                const line = lines[i];
                if (!line.trim()) continue;

                try {
                    const record = JSON.parse(line);
                    if (Array.isArray(record) && record.length > 0 && record[0].time_range) {
                        const [startTimeStr] = record[0].time_range.split(' - ');
                        const recordStartTime = new Date(startTimeStr);
                        
                        // --- ИСПРАВЛЕНИЕ ЛОГИКИ ---
                        // Используем >= (больше или равно), чтобы включить пограничную запись
                        if (recordStartTime >= lastKnownTimestamp) {
                            newRecords.push(record);
                        } else {
                            // Нашли первую "старую" запись, можно останавливаться
                            keepReading = false;
                            break;
                        }
                    }
                } catch (parseError) {
                    logger.error(`[getNewReportData] Ошибка парсинга строки: "${line}"`, parseError);
                }
            }
            position = readPosition;
        }
    } catch(error) {
        logger.error(`[getNewReportData] Произошла ошибка при чтении файла ${reportPath}`, error);
    }
    finally {
        // Гарантированно закрываем файл
        if (fileHandle) {
            await fileHandle.close();
        }
    }
    
    // Разворачиваем массив, чтобы данные шли в хронологическом порядке
    return newRecords.reverse();
}

// Универсальный обработчик для POST запросов на отчеты
const createReportEndpoint = (reportType) => async (req, res) => {
    const context = `POST /api/reports/${reportType}`;
    try {
        const { last_interval_end } = req.body;

        // Валидация входящих данных
        if (!last_interval_end || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(last_interval_end)) {
            return handleError(res, 'Неверный или отсутствующий формат `last_interval_end`. Ожидается YYYY-MM-DDTHH:MM:SS', context, 400);
        }

        const lastKnownTimestamp = new Date(last_interval_end);
        const reportPath = REPORTS_CONFIG[reportType];
        
        logger.info(`[${context}] Запрошены новые данные после ${last_interval_end}`);
        
        const newData = await getNewReportData(reportPath, lastKnownTimestamp);

        logger.info(`[${context}] Найдено ${newData.length} новых записей.`);
        res.status(200).json({
            success: true,
            data: newData
        });

    } catch (error) {
        handleError(res, error, context);
    }
};

// Эндпоинты для получения отчетов VECTOR
app.post('/api/reports/filed', createReportEndpoint('filed'));
app.post('/api/reports/clean', createReportEndpoint('clean'));

// ★★★ ОБНОВЛЕННАЯ ФУНКЦИЯ ДЛЯ ПОЛУЧЕНИЯ ФАЙЛОВ ПО ТИПУ ★★★
async function getLatestFiles(fileType) {
    try {
        const targetDir = '/home/esat/services/jsontoesatm';
        
        logger.info(`[getLatestFiles] Чтение директории: ${targetDir}, тип: ${fileType}`);
        
        const files = await fsp.readdir(targetDir);
        logger.info(`[getLatestFiles] Найдено файлов: ${files.length}`);
        
        let filteredFiles = [];
        
        // Фильтруем файлы по запрошенному типу
        switch(fileType) {
            case '1': // at files
                filteredFiles = files.filter(file => file.includes('at_dis'));
                break;
            case '2': // nmpt files
                filteredFiles = files.filter(file => file.includes('nmtp_dis'));
                break;
            case '1,2': // both files - ищем оба типа
                filteredFiles = files.filter(file => 
                    file.includes('at_dis') || file.includes('nmtp_dis')
                );
                break;
            default:
                filteredFiles = files.filter(file => 
                    file.includes('at_dis') || file.includes('nmtp_dis')
                );
        }
        
        logger.info(`[getLatestFiles] Отфильтровано файлов: ${filteredFiles.length}`);
        
        if (filteredFiles.length === 0) {
            throw new Error(`Файлы типа ${fileType} не найдены`);
        }
        
        // Получаем информацию о каждом файле
        const filesWithStats = await Promise.all(
            filteredFiles.map(async (file) => {
                const filePath = path.join(targetDir, file);
                const stats = await fsp.stat(filePath);
                return {
                    name: file,
                    path: filePath,
                    ctime: stats.ctime,
                    mtime: stats.mtime,
                    size: stats.size,
                    type: file.includes('at_dis') ? 'at' : 'nmpt'
                };
            })
        );
        
        // Сортируем по дате создания (новые сверху)
        filesWithStats.sort((a, b) => b.ctime - a.ctime);
        
        // Для отдельных типов возвращаем только последний файл
        if (fileType === '1' || fileType === '2') {
            return [filesWithStats[0]];
        }
        
        // Для '1,2' возвращаем оба последних файла
        const latestAt = filesWithStats.find(f => f.type === 'at');
        const latestNmpt = filesWithStats.find(f => f.type === 'nmpt');
        
        const result = [];
        if (latestAt) result.push(latestAt);
        if (latestNmpt) result.push(latestNmpt);
        
        return result;
        
    } catch (error) {
        logger.error(`[getLatestFiles] Ошибка: ${error.message}`);
        throw error;
    }
}

// ★★★ ЭНДПОИНТ ДЛЯ ПОЛУЧЕНИЯ ИНФОРМАЦИИ О ФАЙЛАХ ★★★
app.get('/api/files/latest', async (req, res) => {
    try {
        const fileType = req.query.type || '';
        
        logger.info(`[GET /api/files/latest] Запрошен тип: ${fileType}`);
        
        const latestFiles = await getLatestFiles(fileType);
        
        // Для типа '1,2' возвращаем информацию о первом файле (at)
        // Фронтенд сам запросит второй файл после скачивания первого
        const fileInfo = latestFiles[0];
        
        res.json({
            filename: fileInfo.name,
            created: fileInfo.ctime,
            modified: fileInfo.mtime,
            size: fileInfo.size,
            path: fileInfo.path,
            downloadUrl: `http://${SERVER_IP}:${PORT}/api/files/download/${fileInfo.name}`,
            // Добавляем информацию о следующем файле для типа '1,2'
            nextFile: fileType === '1,2' && latestFiles[1] ? {
                filename: latestFiles[1].name,
                downloadUrl: `http://${SERVER_IP}:${PORT}/api/files/download/${latestFiles[1].name}`
            } : null
        });
        
        logger.info(`[GET /api/files/latest] Успешно обработан запрос для типа: ${fileType}`);
        
    } catch (error) {
        logger.error(`[GET /api/files/latest] Ошибка: ${error.message}`);
        res.status(500).json({ 
            error: 'Ошибка при получении информации о файле',
            details: error.message 
        });
    }
});

// ★★★ ОБНОВЛЕННЫЙ ЭНДПОИНТ ДЛЯ СКАЧИВАНИЯ ★★★
app.get('/api/files/download/:filename', async (req, res) => {
    const filename = req.params.filename;
    const context = `GET /api/files/download/${filename}`;
    try {
        const fileType = req.query.type;
        const targetDir = '/home/esat/services/jsontoesatm';
        
        logger.info(`[${context}] Попытка скачивания, тип: ${fileType}`);
        
        if (fileType === '1,2') {
            const latestFiles = await getLatestFiles('1,2');
            if (latestFiles.length === 0) {
                return res.status(404).json({ error: 'Файлы для архива не найдены' });
            }
            res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
            res.setHeader('Content-Type', 'application/zip');
            const archive = archiver('zip', { zlib: { level: 9 } });
            archive.on('error', (err) => { throw err; });
            archive.pipe(res);
            for (const file of latestFiles) {
                archive.file(file.path, { name: file.name });
            }
            archive.finalize();
            logger.info(`[${context}] Архив создан, файлов: ${latestFiles.length}`);

        } else {
            const filePath = path.join(targetDir, filename);
            
            // Проверяем существование файла через fsp (промисы)
            try {
                await fsp.access(filePath);
            } catch {
                logger.error(`[${context}] Файл не найден: ${filePath}`);
                return res.status(404).json({ error: 'Файл не найден' });
            }
            
            // Получаем статистику файла через fsp (промисы)
            const stats = await fsp.stat(filePath);
            
            res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Content-Length', stats.size);
            
            // Отправляем файл через fs (потоки)
            const fileStream = fs.createReadStream(filePath);
            fileStream.on('error', (streamError) => {
                handleError(res, streamError, context);
            });
            fileStream.pipe(res);
            
            logger.info(`[${context}] Файл отправлен, размер: ${stats.size} bytes`);
        }
        
    } catch (error) {
        handleError(res, error, context);
    }
});

// Запуск сервера
app.listen(PORT, '0.0.0.0', () => {
    console.log(`Сервер: http://${SERVER_IP}:${PORT}`);
    console.log('Доступные endpoints:');
    console.log('  GET /api/files/latest?type=1      - последний at файл');
    console.log('  GET /api/files/latest?type=2      - последний nmpt файл');
    console.log('  GET /api/files/latest?type=1,2    - оба файла в архиве');
});