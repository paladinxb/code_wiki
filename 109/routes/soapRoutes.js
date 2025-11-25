const express = require('express');
const axios = require('axios');
const { fork } = require('child_process');
const path = require('path');
const fs = require('fs');

// Импортируем общую конфигурацию и сервисы
const config = require('../config/config');
const { createLogger } = require('../services/logger');
const helpers = require('../utils/apiGatewayHelpers');

// --- Инициализация ---
const router = express.Router();
const logger = createLogger('50070');
const cfg = config.server50070; // Получаем конфигурацию для сервера 50070 для удобства

// --- Создание директорий при старте ---
// Убедимся, что директории для сохранения файлов существуют
if (!fs.existsSync(cfg.jsonSaveDir)) {
  fs.mkdirSync(cfg.jsonSaveDir, { recursive: true });
  logger.info(`Создана директория: ${cfg.jsonSaveDir}`);
}
if (!fs.existsSync(cfg.invoiceStorageDir)) {
  fs.mkdirSync(cfg.invoiceStorageDir, { recursive: true });
  logger.info(`Создана директория: ${cfg.invoiceStorageDir}`);
}

// --- Маршруты ---
// Для сервиса накладных. Общая для всех клиентов проверка актуальных накладных
router.post('/invoice/disloc-check', (req, res) => {
  // Определяем полный, абсолютный путь к скрипту, который нужно запустить
  const scriptPath = '/home/esat/services/invoice/disloc_check.js';
  
  logger.info(`[disloc-check-runner] Получен API-запрос на запуск скрипта: ${scriptPath}`);

  try {
    const child = fork(scriptPath);

    // Если в процессе запуска скрипта произойдет ошибка
    child.on('error', (err) => {
      logger.error(`[disloc-check-runner] Не удалось запустить скрипт: ${err.message}`);
    });

    // Когда скрипт завершит свою работу
    child.on('exit', (code) => {
      if (code === 0) {
        logger.info(`[disloc-check-runner] Скрипт ${scriptPath} успешно завершил работу с кодом ${code}.`);
      } else {
        logger.error(`[disloc-check-runner] Скрипт ${scriptPath} завершился с ошибкой. Код выхода: ${code}.`);
      }
    });
    
    // --- Немедленный ответ клиенту ---
    // Отправляем статус 202 Accepted - это означает "Запрос принят, обработка началась".
    res.status(202).json({
      status: 'success',
      message: 'Запрос на запуск скрипта disloc_check.js принят. Скрипт выполняется в фоновом режиме.'
    });

  } catch (error) {
    logger.error(`[disloc-check-runner] Критическая ошибка при попытке создать дочерний процесс: ${error.message}`);
    res.status(500).json({
      status: 'error',
      message: 'Не удалось запустить скрипт из-за внутренней ошибки сервера.'
    });
  }
});

// Для сервиса накладных. Отдает временную метку последнего обработанного интервала для soap запросов на ЖД сервере.
router.get('/invoice/last-interval-nmtp', (req, res) => {
    const filePath = cfg.newInvoiceNmtpResultFile;
    logger.info(`[last-interval] Запрос на получение последнего интервала`);

    try {
        if (!fs.existsSync(filePath)) {
            logger.info(`[last-interval] Файл-хранилище не найден. Отдаем null.`);
            return res.json({ lastInterval: null });
        }

        const fileContent = fs.readFileSync(filePath, { encoding: 'utf8' });
        const allData = JSON.parse(fileContent);

        if (!Array.isArray(allData) || allData.length === 0) {
            logger.info(`[last-interval] Хранилище пусто. Отдаем null.`);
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
            logger.info(`[last-interval] Последний интервал найден: ${latestToDate.toISOString()}`);
            res.json({ lastInterval: latestToDate.toISOString() });
        } else {
            logger.info(`[last-interval] Не найдено валидных интервалов в хранилище. Отдаем null.`);
            res.json({ lastInterval: null });
        }

    } catch (e) {
        logger.error(`[last-interval] Ошибка чтения файла-хранилища: ${e.message}`);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
});

// Для сервиса накладных. Принимает и сохраняет большой пакет данных от Python-агента на ЖД сервере.
router.post('/invoice/process-invoices-nmtp', async (req, res) => {
    const filePath = cfg.newInvoiceNmtpResultFile;
  
    try {
      // Здесь больше нет запроса к SOAP, мы просто принимаем готовые данные
      const result = req.body;
      logger.info(`[process-invoices] Получен пакет с ${result?.data?.results?.length || 0} результатами.`);

      if (!result || !result.data) {
        logger.warn(`[process-invoices] Получен некорректный пакет данных.`);
        return res.status(400).json({ status: 'error', message: 'Bad request: invalid payload' });
      }

      // Сохраняем весь полученный объект в файл
      let existingData = [];
      if (fs.existsSync(filePath)) {
         const fileContent = fs.readFileSync(filePath, { encoding: 'utf8' });
         // Проверяем, что файл не пустой
         if (fileContent) {
            existingData = JSON.parse(fileContent);
            if (!Array.isArray(existingData)) existingData = [];
         }
      }
      existingData.push(result);
      fs.writeFileSync(filePath, JSON.stringify(existingData, null, 2), { encoding: 'utf8' });
      logger.info(`[process-invoices] Результат сохранен. Всего записей в хранилище: ${existingData.length}`);
      
      res.json({ status: 'success', message: 'Data successfully received and stored' });

    } catch (e) {
      logger.error(`[process-invoices] Ошибка сохранения файла: ${e.message}`);
      res.status(500).json({ status: 'error', message: 'Internal server error while saving file' });
    }
});

// Для сервиса накладных. Отдает временную метку последнего обработанного интервала для soap запросов на ЖД сервере.
router.get('/invoice/last-interval-at', (req, res) => {
    const filePath = cfg.newInvoiceAtResultFile;
    logger.info(`[last-interval] Запрос на получение последнего интервала`);

    try {
        if (!fs.existsSync(filePath)) {
            logger.info(`[last-interval-at] Файл-хранилище не найден. Отдаем null.`);
            return res.json({ lastInterval: null });
        }

        const fileContent = fs.readFileSync(filePath, { encoding: 'utf8' });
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
            logger.info(`[last-interval-atl] Последний интервал найден: ${latestToDate.toISOString()}`);
            res.json({ lastInterval: latestToDate.toISOString() });
        } else {
            logger.info(`[last-interval-at] Не найдено валидных интервалов в хранилище. Отдаем null.`);
            res.json({ lastInterval: null });
        }

    } catch (e) {
        logger.error(`[last-interval-at] Ошибка чтения файла-хранилища: ${e.message}`);
        res.status(500).json({ status: 'error', message: 'Internal server error' });
    }
});

// Для сервиса накладных. Принимает и сохраняет большой пакет данных от Python-агента на ЖД сервере.
router.post('/invoice/process-invoices-at', async (req, res) => {
    const filePath = cfg.newInvoiceAtResultFile;
  
    try {
      // Здесь больше нет запроса к SOAP, мы просто принимаем готовые данные
      const result = req.body;
      logger.info(`[process-invoices-at] Получен пакет с ${result?.data?.results?.length || 0} результатами.`);

      if (!result || !result.data) {
        logger.warn(`[process-invoices-at] Получен некорректный пакет данных.`);
        return res.status(400).json({ status: 'error', message: 'Bad request: invalid payload' });
      }

      // Сохраняем весь полученный объект в файл
      let existingData = [];
      if (fs.existsSync(filePath)) {
         const fileContent = fs.readFileSync(filePath, { encoding: 'utf8' });
         // Проверяем, что файл не пустой
         if (fileContent) {
            existingData = JSON.parse(fileContent);
            if (!Array.isArray(existingData)) existingData = [];
         }
      }
      existingData.push(result);
      fs.writeFileSync(filePath, JSON.stringify(existingData, null, 2), { encoding: 'utf8' });
      logger.info(`[process-invoices-at] Результат сохранен. Всего записей в хранилище: ${existingData.length}`);
      
      res.json({ status: 'success', message: 'Data successfully received and stored' });

    } catch (e) {
      logger.error(`[process-invoices-at] Ошибка сохранения файла: ${e.message}`);
      res.status(500).json({ status: 'error', message: 'Internal server error while saving file' });
    }
});

// Обработка POST /soap/invoice/search
router.post('/invoice/search', async (req, res) => {
    const { invoice_number } = req.body;
  
    if (!helpers.isValidInvoiceNumber(invoice_number)) {
      logger.error(`[invoice/search] Неверный формат invoice_number: ${invoice_number}`);
      return res.status(400).json({ error: 'invoice_number должен быть строкой из 10 цифр' });
    }
  
    try {
      const endpoint = `${cfg.baseSoapServer}/invoice/search`;
      logger.info(`[invoice/search] Пересылка запроса на ${endpoint} с invoice_number: ${invoice_number}`);
  
      const response = await axios.post(endpoint, { invoice_number }, {
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      });
  
      const data = await helpers.parseSoapResponse(response.data, logger);
      logger.info(`[invoice/search] Статус ответа: ${response.status}`);
  
      const invTypeName = data?.parsed_response?.getInvoiceReply?.invTypeName;
      if (invTypeName) {
        logger.info(`[invoice/search] invTypeName: "${invTypeName}"`);
      }
  
      const responseData = {
        status: 'success',
        originalData: req.body,
        response: data,
      };
  
      const invoiceId = data?.parsed_response?.getInvoiceReply?.invoiceID || 'unknown';
      const fileName = `${invoice_number}_${invoiceId}.json`;
      const filePath = path.join(cfg.invoiceStorageDir, fileName);
  
      try {
        fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2));
        logger.info(`[invoice/search] JSON-файл сохранен: ${filePath}`);
      } catch (fileError) {
        logger.error(`[invoice/search] Ошибка при сохранении файла ${filePath}: ${fileError.message}`);
      }
  
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.json(responseData);
  
    } catch (error) {
      const statusCode = error.response?.status || 502;
      const errorDetails = helpers.extractErrorDetails(error);
      logger.error(`[invoice/search] Ошибка: ${error.message}`);
      res.status(statusCode).json({
        error: 'Ошибка при обращении к сервису',
        details: errorDetails,
      });
    }
});

// Обработка POST /soap/invoice/idsearch
router.post('/invoice/idsearch', async (req, res) => {
    const { invoice_id } = req.body;
  
    if (!/^\d{10}$/.test(invoice_id)) {
      logger.error(`[invoice/idsearch] Неверный формат invoice_id: ${invoice_id}`);
      return res.status(400).json({ error: 'invoice_id должен быть строкой из 10 цифр' });
    }
  
    try {
      const endpoint = `${cfg.baseSoapServer}/invoice/idsearch`;
      logger.info(`[invoice/idsearch] Пересылка запроса на ${endpoint} с invoice_id: ${invoice_id}`);
  
      const response = await axios.post(endpoint, { invoice_id }, {
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      });
  
      const data = await helpers.parseSoapResponse(response.data, logger);
      logger.info(`[invoice/idsearch] Статус ответа от SOAP-сервиса: ${response.status}`);

      try {
        // Формируем имя файла напрямую из ID, который мы уже знаем.
        const fileName = `${invoice_id}.json`;
        const savePath = path.join(cfg.invoiceStorageDir, fileName);

        // Записываем ПОЛНЫЙ распарсенный ответ 'data' в файл
        fs.writeFileSync(savePath, JSON.stringify(data, null, 2), 'utf8');
        logger.info(`[invoice/idsearch] Данные для ID ${invoice_id} успешно сохранены в файл: ${savePath}`);

      } catch (fileError) {
        logger.error(`[invoice/idsearch] Не удалось сохранить файл для ID ${invoice_id}: ${fileError.message}`);
        // Не прерываем выполнение, просто логируем ошибку сохранения
      }

      const responseData = {
        status: 'success',
        originalData: req.body,
        response: data,
      };
  
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.json(responseData);
  
    } catch (error) {
      const statusCode = error.response?.status || 502;
      const errorDetails = helpers.extractErrorDetails(error);
      logger.error(`[invoice/idsearch] Ошибка: ${error.message}`);
      res.status(statusCode).json({
        error: 'Ошибка при обращении к сервису',
        details: errorDetails,
      });
    }
});

// Обработка POST /soap/invoice/idsearch-nmtp
router.post('/invoice/idsearch-nmtp', async (req, res) => {
    const { invoice_id } = req.body;
  
    if (!/^\d{10}$/.test(invoice_id)) {
      logger.error(`[invoice/idsearch-nmtp] Неверный формат invoice_id: ${invoice_id}`);
      return res.status(400).json({ error: 'invoice_id должен быть строкой из 10 цифр' });
    }
  
    try {
      const endpoint = `${cfg.baseSoapServer}/invoice/idsearch-nmtp`;
      logger.info(`[invoice/idsearch-nmtp] Пересылка запроса на ${endpoint} с invoice_id: ${invoice_id}`);
  
      const response = await axios.post(endpoint, { invoice_id }, {
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      });
  
      const data = await helpers.parseSoapResponse(response.data, logger);
      logger.info(`[invoice/idsearch-nmtp] Статус ответа от SOAP-сервиса: ${response.status}`);

      try {
        // Формируем имя файла напрямую из ID, который мы уже знаем.
        const fileName = `${invoice_id}.json`;
        const savePath = path.join(cfg.invoiceStorageDir, fileName);

        // Записываем ПОЛНЫЙ распарсенный ответ 'data' в файл
        fs.writeFileSync(savePath, JSON.stringify(data, null, 2), 'utf8');
        logger.info(`[invoice/idsearch-nmtp] Данные для ID ${invoice_id} успешно сохранены в файл: ${savePath}`);

      } catch (fileError) {
        logger.error(`[invoice/idsearch-nmtp] Не удалось сохранить файл для ID ${invoice_id}: ${fileError.message}`);
        // Не прерываем выполнение, просто логируем ошибку сохранения
      }

      const responseData = {
        status: 'success',
        originalData: req.body,
        response: data,
      };
  
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.json(responseData);
  
    } catch (error) {
      const statusCode = error.response?.status || 502;
      const errorDetails = helpers.extractErrorDetails(error);
      logger.error(`[invoice/idsearch-nmtp] Ошибка: ${error.message}`);
      res.status(statusCode).json({
        error: 'Ошибка при обращении к сервису',
        details: errorDetails,
      });
    }
});

// Универсальный обработчик для GET-запросов дислокаций
const handleDislocRequest = async (req, res, logPrefix, jsonFileName) => {
    try {
        const endpoint = `${cfg.baseSoapServer}${req.path}`;
        logger.info(`[${logPrefix}] Пересылка GET на ${endpoint}`);

        const response = await axios.get(endpoint, {
            responseType: 'arraybuffer', // <-- ВМЕСТО 'text'
            headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            timeout: 120000 
        });

        logger.info(`[${logPrefix}] Ответ от бэкенда получен: Статус ${response.status}. Длина ответа: ${response.data.length} байт.`);

        const responseString = Buffer.from(response.data).toString('utf8');
        
        let jsonData;

        // --- УЛУЧШЕННАЯ ПРОВЕРКА JSON ---
        try {
            jsonData = JSON.parse(responseString);
            logger.info(`[${logPrefix}] Ответ от бэкенда успешно распарсен как JSON.`);
        } catch (parseError) {
            logger.error(`[${logPrefix}] КРИТИЧЕСКАЯ ОШИБКА: Не удалось распарсить ответ от бэкенда как JSON.`);
            logger.error(`[${logPrefix}] Ошибка парсинга: ${parseError.message}`);
            logger.error(`[${logPrefix}] Заголовки ответа от бэкенда: ${JSON.stringify(response.headers, null, 2)}`);
            logger.error(`[${logPrefix}] Начало ответа (500 символов):\n---\n${responseString.substring(0, 500)}\n---`);
            
            return res.status(502).json({ 
                status: 'error', 
                error: 'INVALID_OR_INCOMPLETE_RESPONSE_FROM_BACKEND',
                details: 'Failed to parse JSON response from the backend service.'
            });
        }
        
        // --- ЛОГИКА СОХРАНЕНИЯ ФАЙЛА ---
        try {
            if (jsonData.status !== 'error') {
                const filePath = path.join(cfg.jsonSaveDir, jsonFileName);
                // Записываем уже декодированную строку
                fs.writeFileSync(filePath, responseString, { encoding: 'utf-8' });
                logger.info(`[${logPrefix}] JSON успешно сохранен в файл: ${filePath}`);
            } else {
                 logger.info(`[${logPrefix}] Ответ от бэкенда содержит статус 'error', сохранение в файл пропущено.`);
            }
        } catch (fileError) {
            logger.error(`[${logPrefix}] Ошибка при сохранении файла JSON: ${fileError.message}`);
        }

        // Отправляем клиенту исходный, но теперь уже корректно декодированный ответ
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(responseString);

    } catch (error) {
        logger.error(`[${logPrefix}] Ошибка при запросе к бэкенд-серверу: ${error.message}`);
        const statusCode = error.response?.status || 502;
        const errorDetails = helpers.extractErrorDetails(error);
        res.status(statusCode).json({ 
            status: 'error', 
            error: 'REQUEST_TO_BACKEND_FAILED', 
            details: errorDetails 
        });
    }
};

// Используем универсальный обработчик для всех дислокаций
router.get('/disloc/attis', (req, res) => handleDislocRequest(req, res, 'attis/list', cfg.jsonFileNames.attis));
router.get('/disloc/nmtp', (req, res) => handleDislocRequest(req, res, 'nmtp/list', cfg.jsonFileNames.nmtp));
router.get('/disloc/ut_emd', (req, res) => handleDislocRequest(req, res, 'ut_emd/list', cfg.jsonFileNames.ut_emd));
router.get('/disloc/gut_emd', (req, res) => handleDislocRequest(req, res, 'gut_emd/list', cfg.jsonFileNames.gut_emd));
router.get('/disloc/at_emd', (req, res) => handleDislocRequest(req, res, 'at_emd/list', cfg.jsonFileNames.at_emd));

// для заготовок под тем же обработчиком
router.get('/disloc/filed-cars-nmtp', (req, res) => handleDislocRequest(req, res, 'nmtp/zag', cfg.jsonFileNames.zag_nmtp));
router.get('/disloc/filed-cars-at', (req, res) => handleDislocRequest(req, res, 'at/zag', cfg.jsonFileNames.zag_attis));

// и для памяток приемосдатчика (ГУ-45)
router.get('/disloc/pps-status-nmtp', (req, res) => handleDislocRequest(req, res, 'nmtp/pps', cfg.jsonFileNames.pps_nmtp));
router.get('/disloc/pps-status-at', (req, res) => handleDislocRequest(req, res, 'at/pps', cfg.jsonFileNames.pps_attis));

// и ГУ-2б (пока не вывожу сюда, оставила заготовку)

// Обработка POST /soap/invoice_new
router.post('/invoice_new', async (req, res) => {
    const filePath = cfg.newInvoiceResultFile;
    let result;
  
    try {
      const endpoint = `${cfg.baseSoapServer}/invoice_new`;
      logger.info(`[invoice_new] Запрос на ${endpoint}`);
      const { data } = await axios.post(endpoint, req.body, {
        timeout: 15000,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json; charset=utf-8' },
      });
      result = { status: 'success', data, timestamp: new Date().toISOString() };
      res.json({ status: 'success', data });
    } catch (e) {
      logger.error(`[invoice_new] Ошибка: ${e.message}`);
      result = { status: 'error', error: e.message, timestamp: new Date().toISOString() };
      res.status(e.response?.status || 500).json({ status: 'error', message: e.message });
    }
  
    try {
      let existingData = [];
      if (fs.existsSync(filePath)) {
         const fileContent = fs.readFileSync(filePath, { encoding: 'utf8' });
         existingData = JSON.parse(fileContent);
         if (!Array.isArray(existingData)) existingData = [];
      }
      existingData.push(result);
      fs.writeFileSync(filePath, JSON.stringify(existingData, null, 2), { encoding: 'utf8' });
      logger.info(`[invoice_new] Результат сохранен. Всего записей: ${existingData.length}`);
    } catch (e) {
      logger.error(`[invoice_new] Ошибка сохранения файла: ${e.message}`);
    }
});


// Обработка GET /soap/logs
router.get('/logs', (req, res) => {
    const logFilePath = path.join(config.logging.logDir, '50070');
    try {
        if (fs.existsSync(logFilePath)) {
            const since = req.query.since || '5 minutes ago'; // для совместимости, но логика упрощена
            const logs = fs.readFileSync(logFilePath, 'utf-8')
              .split('\n')
              .filter(line => line && new Date(line.substring(0, 19)) > new Date(Date.now() - 300000)); // последние 5 минут
            
            res.json({ status: 'success', logs: logs });
        } else {
            res.status(404).json({status: 'error', message: 'Файл логов не найден.'});
        }
    } catch(error) {
        logger.error(`[logs] Ошибка чтения лог-файла: ${error.message}`);
        res.status(500).json({status: 'error', message: 'Не удалось прочитать логи.'});
    }
});

// Экспортируем роутер, чтобы его можно было подключить в основном файле сервера
module.exports = router;