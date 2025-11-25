const express = require('express');
const axios = require('axios');
const winston = require('winston');
const path = require('path');
const fs = require('fs');
const iconv = require('iconv-lite');
const { fork } = require('child_process');

const app = express();
const PORT = 50070;
const BASE_SOAP_SERVER = 'http://94.125.52.125:55556';
const JSON_SAVE_DIR = '/home/esat/services/jsontoesat';
const JSON_FILENAME_AT = 'responce_disloc_attis.json'; // Используется только в дислокации Аттис
const JSON_FILENAME_UT_EMD = 'responce_disloc_ut_emd.json'; // Используется только в дислокации УТ-1
const JSON_FILENAME_GUT_EMD = 'responce_disloc_gut_emd.json'; // Используется только в дислокации ГУТ-1
const INVOICE_STORAGE_DIR = '/home/esat/services/invoice_storage'; // для сохранения накладных по запросам

const JSON_FILENAME_NMTP = 'responce_disloc_nmtp.json';
const JSON_FILENAME_AT_EMD = 'response_disloc_at_emd.json';
const JSON_FILENAME_ZAG_NMTP = 'zag_nmtp.json';
const JSON_FILENAME_ZAG_AT = 'zag_attis.json';
const JSON_FILENAME_PPS_NMTP = 'pps_nmtp.json';
const JSON_FILENAME_PPS_AT = 'pps_attis.json';


// --- Вспомогательные функции ---
function cleanJsonString(str) {
    if (typeof str !== 'string') return '';
    return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

// функция обрезки префикса api-запроса
function getForwardingUrl(originalUrl) {
    // Удаляем первый сегмент пути (/soap)
    const parts = originalUrl.split('/').filter(Boolean); // Разбиваем и удаляем пустые элементы
    if (parts[0] === 'soap') {
        parts.shift(); // Удаляем первый элемент если это 'soap'
    }
    return `${BASE_SOAP_SERVER}/${parts.join('/')}`;
  }

function isValidJson(str) {
    if (typeof str !== 'string' || str.trim() === '') return false;
    try {
        JSON.parse(str);
        return true;
    } catch (e) {
        return false;
    }
}

function saveJsonToFile(data) { // Эта функция у вас уже есть, оставляем как есть
    try {
        const filePath = path.join(JSON_SAVE_DIR, JSON_FILENAME);
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { encoding: 'utf-8' });
        logger.info(`JSON сохранен в файл: ${filePath}`);
        return filePath;
    } catch (error) {
        logger.error(`Ошибка сохранения JSON: ${error.message}`);
        throw error; // Пробрасываем ошибку, если нужно ее обработать выше
    }
}

// --- Настройка логгирования ---
const logDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

if (!fs.existsSync(JSON_SAVE_DIR)) {
  fs.mkdirSync(JSON_SAVE_DIR, { recursive: true });
}

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.printf(info => `${info.timestamp} ${info.level}: ${info.message}`)
);

const logger = winston.createLogger({
  level: 'info',
  format: logFormat,
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(winston.format.colorize(), logFormat)
    }),
    new winston.transports.File({ filename: path.join(logDir, '50070.log') })
  ]
});

// Вспомогательные функции
// Извлечение деталей ошибки
const extractErrorDetails = (error) => {
  if (!error.response?.data) return error.message;
  if (typeof error.response.data === 'object') return error.response.data;
  return Buffer.isBuffer(error.response.data)
    ? error.response.data.toString('utf-8')
    : String(error.response.data);
};

// Вычисление пропущенных периодов
const getMissedIntervals = (lastTo, currentTime) => {
  const intervals = [];
  const now = new Date(currentTime);
  const lastEnd = lastTo ? new Date(lastTo) : new Date(now - 72 * 60 * 60 * 1000);
  if (isNaN(lastEnd)) return [{ from: null, to: null }];

  const hoursDiff = Math.floor((now - lastEnd) / (60 * 60 * 1000));
  for (let i = 1; i <= Math.min(hoursDiff, 72); i++) {
    const from = new Date(lastEnd.getTime() + (i - 1) * 60 * 60 * 1000);
    const to = new Date(from.getTime() + 60 * 60 * 1000);
    intervals.push({
      from: from.toISOString().slice(0, 19).replace('T', ' '),
      to: to.toISOString().slice(0, 19).replace('T', ' '),
    });
  }
  return intervals.length ? intervals : [{ from: null, to: null }];
};

// Проверка формата invoice_number
const isValidInvoiceNumber = (num) => num && typeof num === 'string' && /^\d{10}$/.test(num);

// Парсинг ответа от SOAP-сервера
const parseSoapResponse = async (response) => {
  let data = response.data;
  if (typeof data !== 'object' || data === null) {
    if (Buffer.isBuffer(data)) {
      data = data.toString('utf-8');
    }
    if (typeof data === 'string') {
      try {
        data = JSON.parse(cleanJsonString(data));
        logger.info(`[invoice/search] Строковый ответ успешно распарсен как JSON`);
      } catch (parseError) {
        logger.error(`[invoice/search] Ошибка парсинга JSON: ${parseError.message}`);
        throw new Error('Невалидный JSON в ответе сервиса');
      }
    } else {
      throw new Error('Ответ сервиса не является объектом JSON');
    }
  }
  return data;
};

// --- Middleware ---
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true })); // Для парсинга JSON-тела входящих запросов
const invoiceAtResultFile = path.join(INVOICE_STORAGE_DIR, 'last_interval_at.json');
const invoiceNmtpResultFile = path.join(INVOICE_STORAGE_DIR, 'last_interval_nmtp.json');

// --- Маршруты для сохранения/чтения состояния (AT) ---

// 1. Отдает временную метку последнего обработанного интервала (AT)
app.get('/soap/invoice/last-interval-at', (req, res) => {
    logger.info(`[last-interval-at] Запрос на получение последнего интервала`);

    try {
        if (!fs.existsSync(invoiceAtResultFile)) {
            logger.info(`[last-interval-at] Файл не найден. Отдаем null.`);
            return res.json({ lastInterval: null });
        }

        const fileContent = fs.readFileSync(invoiceAtResultFile, { encoding: 'utf8' });
        // Защита от пустого файла
        if (!fileContent.trim()) {
             return res.json({ lastInterval: null });
        }

        const allData = JSON.parse(fileContent);

        if (!Array.isArray(allData) || allData.length === 0) {
            logger.info(`[last-interval-at] Хранилище пусто. Отдаем null.`);
            return res.json({ lastInterval: null });
        }

        // Находим самый последний временной интервал во всем файле
        let latestToDate = null;

        for (const record of allData) {
            if (record.data && Array.isArray(record.data.api_processed_intervals)) {
                for (const interval of record.data.api_processed_intervals) {
                    const currentToDate = new Date(interval.to);
                    if (!latestToDate || currentToDate > latestToDate) {
                        latestToDate = currentToDate;
                    }
                }
            }
        }

        if (latestToDate) {
            logger.info(`[last-interval-at] Последний интервал найден: ${latestToDate.toISOString()}`);
            res.json({ lastInterval: latestToDate.toISOString() });
        } else {
            logger.info(`[last-interval-at] Не найдено валидных интервалов. Отдаем null.`);
            res.json({ lastInterval: null });
        }

    } catch (e) {
        logger.error(`[last-interval-at] Ошибка чтения файла: ${e.message}`);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
});

// 2. Принимает и сохраняет пакет данных (AT)
app.post('/soap/invoice/process-invoices-at', async (req, res) => {
    try {
      const result = req.body;
      logger.info(`[process-invoices-at] Получен пакет. Размер: ${JSON.stringify(result).length} байт.`);

      if (!result || !result.data) {
        logger.warn(`[process-invoices-at] Некорректный пакет данных.`);
        return res.status(400).json({ status: 'error', message: 'Bad request: invalid payload' });
      }

      // Сохраняем весь полученный объект в файл (добавляем к существующим)
      let existingData = [];
      if (fs.existsSync(invoiceAtResultFile)) {
         const fileContent = fs.readFileSync(invoiceAtResultFile, { encoding: 'utf8' });
         if (fileContent.trim()) {
            try {
                existingData = JSON.parse(fileContent);
                if (!Array.isArray(existingData)) existingData = [];
            } catch (err) {
                logger.error(`[process-invoices-at] Ошибка парсинга старого файла, перезаписываем.`);
                existingData = [];
            }
         }
      }
      
      existingData.push(result);
      
      // Оставляем только последние 50 записей, чтобы файл не распух до гигабайта (РОТАЦИЯ)
      if (existingData.length > 50) {
          existingData = existingData.slice(-50);
      }

      fs.writeFileSync(invoiceAtResultFile, JSON.stringify(existingData, null, 2), { encoding: 'utf8' });
      logger.info(`[process-invoices-at] Результат сохранен. Записей в файле: ${existingData.length}`);
      
      res.json({ status: 'success', message: 'Data successfully received and stored' });

    } catch (e) {
      logger.error(`[process-invoices-at] Ошибка сохранения: ${e.message}`);
      res.status(500).json({ status: 'error', message: 'Internal server error while saving file' });
    }
});


// --- Маршруты для сохранения/чтения состояния (NMTP) ---

// 3. Отдает временную метку последнего обработанного интервала (NMTP)
app.get('/soap/invoice/last-interval-nmtp', (req, res) => {
    logger.info(`[last-interval-nmtp] Запрос на получение последнего интервала`);

    try {
        if (!fs.existsSync(invoiceNmtpResultFile)) {
            logger.info(`[last-interval-nmtp] Файл не найден. Отдаем null.`);
            return res.json({ lastInterval: null });
        }

        const fileContent = fs.readFileSync(invoiceNmtpResultFile, { encoding: 'utf8' });
        if (!fileContent.trim()) return res.json({ lastInterval: null });

        const allData = JSON.parse(fileContent);

        if (!Array.isArray(allData) || allData.length === 0) {
            return res.json({ lastInterval: null });
        }

        let latestToDate = null;
        for (const record of allData) {
            if (record.data && Array.isArray(record.data.api_processed_intervals)) {
                for (const interval of record.data.api_processed_intervals) {
                    const currentToDate = new Date(interval.to);
                    if (!latestToDate || currentToDate > latestToDate) {
                        latestToDate = currentToDate;
                    }
                }
            }
        }

        if (latestToDate) {
            res.json({ lastInterval: latestToDate.toISOString() });
        } else {
            res.json({ lastInterval: null });
        }

    } catch (e) {
        logger.error(`[last-interval-nmtp] Ошибка: ${e.message}`);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
});

// 4. Принимает и сохраняет пакет данных (NMTP)
app.post('/soap/invoice/process-invoices-nmtp', async (req, res) => {
    try {
      const result = req.body;
      logger.info(`[process-invoices-nmtp] Получен пакет.`);

      if (!result || !result.data) {
        return res.status(400).json({ status: 'error', message: 'Bad request' });
      }

      let existingData = [];
      if (fs.existsSync(invoiceNmtpResultFile)) {
         const fileContent = fs.readFileSync(invoiceNmtpResultFile, { encoding: 'utf8' });
         if (fileContent.trim()) {
            try { existingData = JSON.parse(fileContent); } catch(e) {}
            if (!Array.isArray(existingData)) existingData = [];
         }
      }
      
      existingData.push(result);
      if (existingData.length > 50) existingData = existingData.slice(-50); // Ротация

      fs.writeFileSync(invoiceNmtpResultFile, JSON.stringify(existingData, null, 2), { encoding: 'utf8' });
      logger.info(`[process-invoices-nmtp] Сохранено.`);
      
      res.json({ status: 'success', message: 'Data stored' });

    } catch (e) {
      logger.error(`[process-invoices-nmtp] Ошибка: ${e.message}`);
      res.status(500).json({ status: 'error', message: e.message });
    }
});
app.get('/soap/invoice/last-interval-at', (req, res) => {
    try {
        if (!fs.existsSync(invoiceAtResultFile)) return res.json({ lastInterval: null });
        const data = JSON.parse(fs.readFileSync(invoiceAtResultFile, 'utf8'));
        if (!Array.isArray(data)) return res.json({ lastInterval: null });
        
        let latest = null;
        data.forEach(rec => {
            rec.data?.api_processed_intervals?.forEach(i => {
                if (!latest || new Date(i.to) > new Date(latest)) latest = i.to;
            });
        });
        res.json({ lastInterval: latest });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/soap/invoice/process-invoices-at', async (req, res) => {
    try {
        let existing = [];
        if (fs.existsSync(invoiceAtResultFile)) {
             try { existing = JSON.parse(fs.readFileSync(invoiceAtResultFile, 'utf8')); } catch(e){}
        }
        if (!Array.isArray(existing)) existing = [];
        existing.push(req.body);
        if (existing.length > 50) existing = existing.slice(-50); // Ротация
        fs.writeFileSync(invoiceAtResultFile, JSON.stringify(existing, null, 2));
        logger.info('[invoice-at] Saved successfully');
        res.json({ status: 'success' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- NMTP (НМТП) ---
app.get('/soap/invoice/last-interval-nmtp', (req, res) => {
    try {
        if (!fs.existsSync(invoiceNmtpResultFile)) return res.json({ lastInterval: null });
        const data = JSON.parse(fs.readFileSync(invoiceNmtpResultFile, 'utf8'));
        if (!Array.isArray(data)) return res.json({ lastInterval: null });
        
        let latest = null;
        data.forEach(rec => {
            rec.data?.api_processed_intervals?.forEach(i => {
                if (!latest || new Date(i.to) > new Date(latest)) latest = i.to;
            });
        });
        res.json({ lastInterval: latest });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/soap/invoice/process-invoices-nmtp', async (req, res) => {
    try {
        let existing = [];
        if (fs.existsSync(invoiceNmtpResultFile)) {
             try { existing = JSON.parse(fs.readFileSync(invoiceNmtpResultFile, 'utf8')); } catch(e){}
        }
        if (!Array.isArray(existing)) existing = [];
        existing.push(req.body);
        if (existing.length > 50) existing = existing.slice(-50); // Ротация
        fs.writeFileSync(invoiceNmtpResultFile, JSON.stringify(existing, null, 2));
        logger.info('[invoice-nmtp] Saved successfully');
        res.json({ status: 'success' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Маршруты ---
// Обработка POST /soap/invoice/search
app.post('/soap/invoice/search', async (req, res) => {
  const { invoice_number } = req.body;

  // Проверка формата invoice_number
  if (!isValidInvoiceNumber(invoice_number)) {
    logger.error(`[invoice/search] Неверный формат invoice_number: ${invoice_number}`);
    return res.status(400).json({ error: 'invoice_number должен быть строкой из 10 цифр' });
  }

  try {
    const endpoint = getForwardingUrl(req.originalUrl);
    logger.info(`[invoice/search] Пересылка запроса на ${endpoint} с invoice_number: ${invoice_number}`);

    // Отправка запроса к SOAP-серверу
    const response = await axios.post(endpoint, { invoice_number }, {
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
    });

    // Обработка ответа от SOAP-сервера
    const data = await parseSoapResponse(response);
    logger.info(`[invoice/search] Статус: ${response.status}, Content-Type: ${response.headers['content-type'] || 'не указан'}`);

    // Логирование invTypeName, если присутствует
    const invTypeName = data?.parsed_response?.getInvoiceReply?.invTypeName;
    if (invTypeName) {
      logger.info(`[invoice/search] invTypeName: "${invTypeName}"`);
    }

    // Формирование ответа для клиента
    const responseData = {
      status: 'success',
      originalData: req.body,
      forwardedData: invoice_number,
      response: data,
    };

    // Сохранение JSON-файла
    const invoiceId = data?.parsed_response?.getInvoiceReply?.invoiceID || 'unknown';
    const fileName = `${invoice_number}_${invoiceId}.json`;
    const filePath = path.join(INVOICE_STORAGE_DIR, fileName);

    try {
      fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2));
      logger.info(`[invoice/search] JSON-файл сохранен: ${filePath}`);
    } catch (fileError) {
      logger.error(`[invoice/search] Ошибка при сохранении JSON-файла ${filePath}: ${fileError.message}`);
    }

    // Формирование успешного ответа клиенту
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json(responseData);

  } catch (error) {
    // Обработка ошибок
    const statusCode = error.response?.status || 502;
    const errorDetails = extractErrorDetails(error);
    logger.error(`[invoice/search] Ошибка: ${error.message}`);
    res.status(statusCode).json({
      error: 'Ошибка при обращении к сервису',
      details: errorDetails,
    });
  }
});

// Обработка POST /soap/invoice/idsearch
app.post('/soap/invoice/idsearch', async (req, res) => {
  const { invoice_id } = req.body;

  // Проверка формата invoice_id (ровно 10 цифр)
  if (!/^\d{10}$/.test(invoice_id)) {
    logger.error(`[invoice/idsearch] Неверный формат invoice_id: ${invoice_id}`);
    return res.status(400).json({ error: 'invoice_id должен быть строкой из 10 цифр' });
  }

  try {
    const endpoint = getForwardingUrl(req.originalUrl);
    logger.info(`[invoice/idsearch] Пересылка запроса на ${endpoint} с invoice_id: ${invoice_id}`);

    // Отправка запроса к SOAP-серверу
    const response = await axios.post(endpoint, { invoice_id }, {
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
    });

    // Обработка ответа от SOAP-сервера
    const data = await parseSoapResponse(response);
    logger.info(`[invoice/idsearch] Статус: ${response.status}, Content-Type: ${response.headers['content-type'] || 'не указан'}`);

    // Логирование invTypeName, если присутствует
    const invTypeName = data?.parsed_response?.getInvoiceReply?.invTypeName;
    if (invTypeName) {
      logger.info(`[invoice/idsearch] invTypeName: "${invTypeName}"`);
    }

    // Формирование ответа для клиента
    const responseData = {
      status: 'success',
      originalData: req.body,
      forwardedData: invoice_id,
      response: data,
    };

    // Формирование успешного ответа клиенту
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json(responseData);

  } catch (error) {
    // Обработка ошибок
    const statusCode = error.response?.status || 502;
    const errorDetails = extractErrorDetails(error);
    logger.error(`[invoice/idsearch] Ошибка: ${error.message}`);
    res.status(statusCode).json({
      error: 'Ошибка при обращении к сервису',
      details: errorDetails,
    });
  }
});

// Обработка POST /soap/wagon/search
app.post('/soap/wagon/search', async (req, res) => {
  const { wag_number } = req.body;
  if (!wag_number || typeof wag_number !== 'string' || !/^\d{8}$/.test(wag_number)) {
    logger.error(`[wagon/search] Неверный формат wag_number: ${wag_number}`);
    return res.status(400).json({ error: 'wag_number должен быть строкой из 8 цифр' });
  }
  try {
    const endpoint = getForwardingUrl(req.originalUrl);
    const response = await axios.post(endpoint, { wag_number }, { headers: { 'Content-Type': 'application/json' } });
    logger.info(`[wagon/search] Успешная пересылка для wag_number: ${wag_number}`);
    res.json({ status: 'success', originalData: req.body, forwardedData: wag_number, response: response.data });
  } catch (error) {
    logger.error(`[wagon/search] Ошибка обработки: ${error.message}`);
    res.status(502).json({ error: 'Ошибка обработки', details: error.response?.data || error.message });
  }
});

// Обработка POST /soap/wagon/search/list (оставляем без изменений)
app.post('/soap/wagon/search/list', async (req, res) => {
  let wagons = req.body.wagons || req.body.wagon_number;
  if (!wagons) { /* ... валидация ... */ }
  if (typeof wagons === 'string') wagons = [wagons];
  if (!Array.isArray(wagons)) { /* ... валидация ... */ }
  const invalidWagons = wagons.filter(w => typeof w !== 'string' || !/^\d{8}$/.test(w));
  if (invalidWagons.length > 0) { /* ... валидация ... */ }

  try {
    const endpoint = getForwardingUrl(req.originalUrl);
    const response = await axios.post(endpoint, { wagons }, { headers: { 'Content-Type': 'application/json' } });
    logger.info(`[wagon/search/list] Обработано ${wagons.length} вагонов`);
    res.json({ status: 'success', originalData: req.body, processedWagons: wagons, response: response.data });
  } catch (error) {
    logger.error(`[wagon/search/list] Ошибка обработки: ${error.message}`);
    const statusCode = error.response?.status || 502;
    res.status(statusCode).json({ error: 'Ошибка обработки запроса', details: error.response?.data || error.message, failed_wagons: wagons });
  }
});

app.post('/invoice/disloc-check', (req, res) => {
  const scriptPath = '/home/esat/services/invoice/disloc_check.js';
  logger.info(`[disloc-check-runner] Запуск скрипта: ${scriptPath}`);

  try {
    const child = fork(scriptPath);
    child.on('error', (err) => logger.error(`[disloc-check] Ошибка запуска: ${err.message}`));
    // Не ждем завершения для ответа, запускаем асинхронно
    res.status(202).json({ status: 'success', message: 'Script started' });
  } catch (error) {
    logger.error(`[disloc-check] Критическая ошибка: ${error.message}`);
    res.status(500).json({ status: 'error', message: error.message });
  }
});
// Также добавь этот маршрут в app, если router не подключен глобально:
app.post('/soap/invoice/disloc-check', (req, res) => {
    // Перенаправляем логику, если используется router, или копируем тело функции сюда
    // Для простоты вставим логику прямо в app.post, так как у тебя express app
    const scriptPath = '/home/esat/services/invoice/disloc_check.js';
    logger.info(`[disloc-check-runner] API запрос на запуск: ${scriptPath}`);
    try {
        const child = fork(scriptPath);
        child.on('error', (err) => logger.error(`[disloc-check] Error: ${err.message}`));
        res.json({ status: 'success' });
    } catch(e) { res.status(500).json({error: e.message}); }
});

// Обработка GET /soap/disloc/attis
app.get('/soap/disloc/attis', async (req, res) => {
    try {
        const endpoint = getForwardingUrl(req.originalUrl); // или `${BASE_SOAP_SERVER}/disloc/attis`
        logger.info(`[attis/list] Пересылка GET на ${endpoint}`);

        const response = await axios.get(endpoint, {
            responseType: 'text', 
            headers: { 
                'Accept': 'application/json', 
                'X-Requested-With': 'XMLHttpRequest' 
            },
            timeout: 300000 // 5 минут
        });

        logger.info(`[attis/list] Ответ от SOAP сервера: Статус ${response.status}`);

        let responseData = response.data;

        // Если axios вдруг сам распарсил JSON (бывает), превращаем обратно в строку
        if (typeof responseData === 'object') {
            responseData = JSON.stringify(responseData);
        }

        // ВАЖНО: Убираем пробелы и переносы строк по краям (\n)
        const cleanString = responseData.trim();

        // Проверка: достаточно, чтобы начиналось с { или [
        if (!cleanString.startsWith('{') && !cleanString.startsWith('[')) {
            logger.error(`[attis/list] Ответ не похож на JSON. Начало: ${cleanString.substring(0, 50)}...`);
            return res.status(500).json({ status: 'error', error: 'INVALID_RESPONSE', message: 'Invalid JSON format' });
        }

        logger.info(`[attis/list] JSON валиден. Длина: ${cleanString.length}`);

        // Сохраняем
        try {
            const filePath = path.join(JSON_SAVE_DIR, JSON_FILENAME_AT);
            fs.writeFileSync(filePath, cleanString, { encoding: 'utf-8' });
            logger.info(`[attis/list] JSON сохранен в файл: ${filePath}`);
        } catch (error) {
            logger.error(`[attis/list] Ошибка сохранения: ${error.message}`);
        }

        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(cleanString);

    } catch (error) {
        logger.error(`[attis/list] Ошибка: ${error.message}`);
        res.status(error.response?.status || 502).json({ 
            status: 'error', 
            message: error.message 
        });
    }
});

// Обработка GET /soap/disloc/ut_emd
app.get('/soap/disloc/ut_emd', async (req, res) => {
    try {
        const endpoint = getForwardingUrl(req.originalUrl);
        logger.info(`[ut/list] Пересылка GET на ${endpoint}`);

        // Запрашиваем как текст, так как сервер 55556 теперь отдает пред-отформатированную JSON-строку
        const response = await axios.get(endpoint, {
            responseType: 'text', // Получаем ответ как СТРОКУ
            headers: { 
                'Accept': 'application/json', // Мы все еще хотим JSON, но он будет строкой
                'X-Requested-With': 'XMLHttpRequest' 
            },
            timeout: 150000
        });

        logger.info(`[ut/list] Ответ от SOAP сервера (55556): Статус ${response.status}, Content-Type: ${response.headers['content-type'] || 'не указан'}`);

        // response.data теперь это JSON-СТРОКА с форматированием от Python
        const customFormattedJsonString = response.data; 

        if (typeof customFormattedJsonString !== 'string' || !customFormattedJsonString.startsWith('{') || !customFormattedJsonString.endsWith('}')) {
            logger.error(`[ut/list] Ответ от сервера 55556 не является ожидаемой JSON строкой. Получено: ${String(customFormattedJsonString).substring(0,200)}`);
            return res.status(500).json({ status: 'error', error: 'INVALID_RESPONSE_FROM_BACKEND', message: 'Внутренний сервер вернул не JSON строку' });
        }

        logger.info(`[ut/list] JSON строка успешно получена. Длина: ${customFormattedJsonString.length}`);

        // Проверяем, является ли ответ ошибочным или пустым
        try {
            const jsonData = JSON.parse(customFormattedJsonString);
            if (jsonData.status === 'error' && (!jsonData.data || jsonData.message === 'Ошибка отправки SOAP-запроса или пустой ответ')) {
                logger.info(`[ut/list] Ответ содержит ошибку или пустой результат. Сохранение в файл пропущено.`);
                // Отправляем ответ клиенту без сохранения
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                return res.send(customFormattedJsonString);
            }
        } catch (parseError) {
            logger.error(`[ut/list] Ошибка парсинга JSON строки: ${parseError.message}`);
            return res.status(500).json({ status: 'error', error: 'INVALID_JSON_FORMAT', message: 'Невозможно распарсить JSON' });
        }

        // Сохраняем строку в файл с исходным горизонтальным форматированием
        try {
            const filePath = path.join(JSON_SAVE_DIR, JSON_FILENAME_UT_EMD); // JSON_FILENAME_UT_EMD = 'responce_disloc_ut_emd.json'
            fs.writeFileSync(filePath, customFormattedJsonString, { encoding: 'utf-8' });
            logger.info(`[ut/list] JSON (горизонтально отформатированная строка) сохранен в файл: ${filePath}`);
        } catch (error) {
            logger.error(`[ut/list] Ошибка сохранения JSON строки в файл: ${error.message}`);
            // Продолжаем, но логируем ошибку сохранения
        }

        // Отправляем исходную СТРОКУ клиенту (Postman) "как есть"
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(customFormattedJsonString);

    } catch (error) {
        logger.error(`[ut/list] Ошибка при запросе к SOAP серверу (55556): ${error.message}`);
        const statusCode = error.response?.status || 502; // Статус от axios запроса
        let errorDetails = error.message;
        if (error.response && error.response.data) {
            errorDetails = (typeof error.response.data === 'object' && !(error.response.data instanceof Buffer)) 
                ? error.response.data 
                : String(error.response.data);
        }
        res.status(statusCode).json({ 
            status: 'error', 
            error: 'REQUEST_TO_BACKEND_FAILED', 
            message: 'Ошибка при обращении к внутреннему SOAP-серверу', 
            details: errorDetails 
        });
    }
});

// Обработка GET /soap/disloc/gut_emd
app.get('/soap/disloc/gut_emd', async (req, res) => {
    try {
        const endpoint = getForwardingUrl(req.originalUrl);
        logger.info(`[gut/list] Пересылка GET на ${endpoint}`);

        // Запрашиваем как текст, так как сервер 55556 теперь отдает пред-отформатированную JSON-строку
        const response = await axios.get(endpoint, {
            responseType: 'text', // Получаем ответ как СТРОКУ
            headers: { 
                'Accept': 'application/json', // Мы все еще хотим JSON, но он будет строкой
                'X-Requested-With': 'XMLHttpRequest' 
            },
            timeout: 150000
        });

        logger.info(`[gut/list] Ответ от SOAP сервера (55556): Статус ${response.status}, Content-Type: ${response.headers['content-type'] || 'не указан'}`);

        // response.data теперь это JSON-СТРОКА с форматированием от Python
        const customFormattedJsonString = response.data; 

        if (typeof customFormattedJsonString !== 'string' || !customFormattedJsonString.startsWith('{') || !customFormattedJsonString.endsWith('}')) {
            logger.error(`[gut/list] Ответ от сервера 55556 не является ожидаемой JSON строкой. Получено: ${String(customFormattedJsonString).substring(0,200)}`);
            return res.status(500).json({ status: 'error', error: 'INVALID_RESPONSE_FROM_BACKEND', message: 'Внутренний сервер вернул не JSON строку' });
        }

        logger.info(`[gut/list] JSON строка успешно получена. Длина: ${customFormattedJsonString.length}`);

        // Проверяем, является ли ответ ошибочным или пустым
        try {
            const jsonData = JSON.parse(customFormattedJsonString);
            if (jsonData.status === 'error' && (!jsonData.data || jsonData.message === 'Ошибка отправки SOAP-запроса или пустой ответ')) {
                logger.info(`[ut/list] Ответ содержит ошибку или пустой результат. Сохранение в файл пропущено.`);
                // Отправляем ответ клиенту без сохранения
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                return res.send(customFormattedJsonString);
            }
        } catch (parseError) {
            logger.error(`[ut/list] Ошибка парсинга JSON строки: ${parseError.message}`);
            return res.status(500).json({ status: 'error', error: 'INVALID_JSON_FORMAT', message: 'Невозможно распарсить JSON' });
        }

        // Сохраняем строку в файл с исходным горизонтальным форматированием
        try {
            const filePath = path.join(JSON_SAVE_DIR, JSON_FILENAME_GUT_EMD); // JSON_FILENAME_GUT_EMD = 'responce_disloc_gut_emd.json'
            fs.writeFileSync(filePath, customFormattedJsonString, { encoding: 'utf-8' });
            logger.info(`[gut/list] JSON (горизонтально отформатированная строка) сохранен в файл: ${filePath}`);
        } catch (error) {
            logger.error(`[gut/list] Ошибка сохранения JSON строки в файл: ${error.message}`);
            // Продолжаем, но логируем ошибку сохранения
        }

        // Отправляем исходную СТРОКУ клиенту (Postman) "как есть"
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(customFormattedJsonString);

    } catch (error) {
        logger.error(`[ut/list] Ошибка при запросе к SOAP серверу (55556): ${error.message}`);
        const statusCode = error.response?.status || 502; // Статус от axios запроса
        let errorDetails = error.message;
        if (error.response && error.response.data) {
            errorDetails = (typeof error.response.data === 'object' && !(error.response.data instanceof Buffer)) 
                ? error.response.data 
                : String(error.response.data);
        }
        res.status(statusCode).json({ 
            status: 'error', 
            error: 'REQUEST_TO_BACKEND_FAILED', 
            message: 'Ошибка при обращении к внутреннему SOAP-серверу', 
            details: errorDetails 
        });
    }
});

app.get('/soap/disloc/nmtp', async (req, res) => {
    try {
        const endpoint = `${BASE_SOAP_SERVER}/disloc/nmtp`; 
        logger.info(`[nmtp/list] Пересылка GET на ${endpoint}`);
        const response = await axios.get(endpoint, {
            responseType: 'text',
            headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            timeout: 150000
        });

        if (response.data && typeof response.data === 'string' && response.data.startsWith('{')) {
             try {
                fs.writeFileSync(path.join(JSON_SAVE_DIR, JSON_FILENAME_NMTP), response.data);
                logger.info(`[nmtp/list] Saved to ${JSON_FILENAME_NMTP}`);
             } catch (e) {}
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(response.data);
    } catch (error) { res.status(502).json({ error: error.message }); }
});

// 2. Дислокация АТ_ЕМД
app.get('/soap/disloc/at_emd', async (req, res) => {
    try {
        const endpoint = `${BASE_SOAP_SERVER}/disloc/at_emd`;
        logger.info(`[at_emd/list] Пересылка GET на ${endpoint}`);
        const response = await axios.get(endpoint, {
            responseType: 'text',
            headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            timeout: 150000
        });

        if (response.data && typeof response.data === 'string' && response.data.startsWith('{')) {
             try {
                fs.writeFileSync(path.join(JSON_SAVE_DIR, JSON_FILENAME_AT_EMD), response.data);
                logger.info(`[at_emd/list] Saved to ${JSON_FILENAME_AT_EMD}`);
             } catch (e) {}
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(response.data);
    } catch (error) { res.status(502).json({ error: error.message }); }
});

// 3. Заготовки и Памятки (Группами)
const handleSimpleGet = async (req, res, targetPath, fName) => {
    try {
        const endpoint = `${BASE_SOAP_SERVER}/${targetPath}`;
        const response = await axios.get(endpoint, { responseType: 'text', timeout: 150000 });
        try { fs.writeFileSync(path.join(JSON_SAVE_DIR, fName), response.data); } catch(e){}
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(response.data);
    } catch (e) { res.status(502).json({ error: e.message }); }
};


app.get('/soap/disloc/filed-cars-nmtp', (req, res) => handleSimpleGet(req, res, 'disloc/filed-cars-nmtp', JSON_FILENAME_ZAG_NMTP));
app.get('/soap/disloc/filed-cars-at',   (req, res) => handleSimpleGet(req, res, 'disloc/filed-cars-at', JSON_FILENAME_ZAG_AT));
app.get('/soap/disloc/pps-status-nmtp', (req, res) => handleSimpleGet(req, res, 'disloc/pps-status-nmtp', JSON_FILENAME_PPS_NMTP));
app.get('/soap/disloc/pps-status-at',   (req, res) => handleSimpleGet(req, res, 'disloc/pps-status-at', JSON_FILENAME_PPS_AT));

//обработка GET api/soap/logs
app.get('/soap/logs', (req, res) => {
  const since = req.query.since || '5 minutes ago';
  // Фильтрация логов по времени
  const logs = fs.readFileSync('/home/esat/logs/50070.log', 'utf-8')
    .split('\n')
    .filter(line => new Date(line.substring(0, 19)) > new Date(Date.now() - 300000));
  
  res.json({
    status: 'success',
    logs: logs
  });
});

// --- Запуск сервера ---
app.listen(PORT, '0.0.0.0', () => {
  logger.info(`Сервер 50070 запущен на порту ${PORT}`);
  logger.info(`JSON файлы (если используются) будут сохраняться в: ${JSON_SAVE_DIR}`);
});
