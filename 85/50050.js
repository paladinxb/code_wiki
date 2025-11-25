const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const axios = require('axios');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const asyncHandler = require ('./utils/catchAsync.js');
const errorHandler = require ('./utils/errorHandler.js')

const { createLogger } = require('./services/logger');
const { updateMarkersData } = require ('./services/getmarkersjson')
const { getLatestPierState } = require('./services/uport/pier_state.js');
const { getLatestShipState } = require('./services/uport/ship_state.js');
const { fetchAndSaveFiledCars } = require ('./services/filedcars.js')
const { getFormattedWagonStats } = require('./services/db-master-book-report');
const { getFilteredMarkers, getLastUpdateTime } = require('./services/marker-generator.js');
const { pirsdata } = require('./services/pirsdata');
const { uportinf } = require('./services/uportinf');
const { getPierInfo }  = require('./services/uport/last_10.js');
const { getPierAnalytics } = require('./services/uport/logic_last10');
const { generatePostReport, generateGutReportFromPy } = require('./services/excel-report');
const wesRoutes = require('./routes/wesRoutes');
const { saveWeatherData, getLatestWeatherData } = require('./services/weather_sql');

const INSTRUCTIONS_BASE_PATH = '/opt/myserver/services/instructions';
const instructionMap = {
  'A': {
    '1': 'post_manual.pdf',         // Инструкция для кода A1
    '2': 'troubleshooting.docx' // Пример для кода A2
  },
  // Код 'B' - для какой-нибудь другой будущей страницы
  'B': {
    '1': 'other_page_guide.pdf'
  }
};

const app = express();
const port = 50050;
const logger = createLogger('50050'); 
const BASE_SOAP_SERVER = 'http://94.125.52.125:55556';
const DB_SERVER_MOVE = 'https://esat1.ru/db/vector/move';
const DB_SERVER_MOVE_MAP = 'https://esat1.ru/db/vector/move_map';
const DB_SERVER_SHIPS = 'https://esat1.ru/db/ship/list';
const JSON_SAVE_DIR = '/opt/myserver/services/jsontoesat';
const FILED_CARS_FILENAME = 'filed_cars_nmtp.json';
const GU2_FILENAME = 'gu2_nmtp.json';
const WEATHER_DATA_DIR = path.join(__dirname, 'services', 'weather_data');
const CLIENT_EXCEL_DIR = path.join(__dirname, 'uploads', 'clientexcel');
const LATEST_FILENAME_TRACKER = path.join(CLIENT_EXCEL_DIR, 'latest.txt'); // Файл, который будет хранить имя последнего загруженного отчета
const REPORTS_FILED_FILE_PATH = '/opt/myserver/services/reports/filed_data.json';
const REPORTS_CLEAN_FILE_PATH = '/opt/myserver/services/reports/clean_data.json';
const FILED_REPORTS_API_URL = 'http://109.71.242.169:50090/api/reports/filed';
const CLEAN_REPORTS_API_URL = 'http://109.71.242.169:50090/api/reports/clean';
const EXTERNAL_REPORTS_API_KEY = 'tF77ljh35@^&1?$*&';

// Ограничение запросов
const limiter = rateLimit({
  windowMs: 1000,
  max: 5,
});
app.set('trust proxy', 1);


if (!fs.existsSync(CLIENT_EXCEL_DIR)) {
  fs.mkdirSync(CLIENT_EXCEL_DIR, { recursive: true });
}
// ВСПОМОГАТЕЛЬНЫЕ ФУКНЦИИ
// Вспомогательная фукнция для вкладки Клиента
const clientExcelStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, CLIENT_EXCEL_DIR);
  },
  filename: (req, file, cb) => {
    // Генерируем уникальное имя: timestamp + оригинальное имя
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const newFilename = uniqueSuffix + '-' + file.originalname;
    // Сохраняем новое имя в замыкании, чтобы использовать его после загрузки
    req.newFilename = newFilename; 
    cb(null, newFilename);
  }
});

const clientExcelUpload = multer({ storage: clientExcelStorage });

// Настройка CORS
app.use(cors({
  origin: [
    'https://uport1.ru',
    'https://www.uport1.ru',
    'http://localhost:4200'
  ],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-API-Key', 'Cache-Control', 'Pragma', 'Expires'],
  exposedHeaders: ['Content-Disposition'],
  credentials: true,
  maxAge: 86400
}));

app.use(helmet());
app.use(limiter);
app.use(express.json());
app.use('/api/wes', wesRoutes);

// Настройка multer для обработки файлов
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB (должно соответствовать Nginx)
  }
});

// Логирование запросов
app.use((req, res, next) => {
  logger.info(`Запрос: ${req.method} ${req.url}`);
  next();
});

// Жесткие заголовки против кэширования
app.use('/api/wagons/*', (req, res, next) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Surrogate-Control': 'no-store',
    'ETag': `"${Date.now()}"`
  });
  next();
});

// Проверка API-ключа
app.use('/api/*', (req, res, next) => {
  const apiKey = req.get('X-API-Key');
  if (!apiKey || apiKey !== 'Fwoljh35@^&1?$*&') {
    logger.warn(`Некорректный API-ключ: ${apiKey}`);
    return res.status(401).json({ error: 'Некорректный API-ключ' });
  }
  next();
});

// МАРШРУТЫ МАРКЕРОВ
// Обработчик для обновления json повагонной дислокации из базы данных (представление move) с данными вагонов.
app.get('/markers-json', asyncHandler(async (_req, res) => {
    const fullOutputPath = path.join('/opt/myserver/services/markers', 'markers.json');

    const result = await updateMarkersData(DB_SERVER_MOVE_MAP, fullOutputPath, logger);
    res.status(200).json(result);
}));

app.get('/api/markers/ship-list', asyncHandler(async (_req, res) => {
    logger.info('Запрос на получение динамического списка судов для рубрикатора.');

    try {
        // 1. Параллельно запрашиваем оба источника с сервера 109
        const [wagonsResponse, shipsResponse] = await Promise.all([
            axios.get(DB_SERVER_MOVE, { timeout: 20000 }),
            axios.get(DB_SERVER_SHIPS, { timeout: 10000 })
        ]);

        const allRawWagons = wagonsResponse.data;
        const allShipsFromDb = shipsResponse.data.data;

        // 2. Создаем Set из ID судов, у которых реально есть вагоны
        const activeShipIds = new Set();
        allRawWagons.forEach(wagon => {
            if (wagon.id_ship) {
                activeShipIds.add(wagon.id_ship);
            }
        });

        // 3. Фильтруем полный справочник судов, оставляя только активные
        const activeShips = allShipsFromDb.filter(ship => activeShipIds.has(ship.id_ship));

        // 4. Формируем готовый массив `children` для рубрикатора
        const shipChildren = activeShips.map(ship => ({
            // Используем ID судна в коде для удобства фильтрации на фронтенде
            code: `I.${ship.id_ship}`, 
            // Приоритет английскому имени, если оно есть
            label: ship.ship_name_en || ship.ship_name_ru, 
        }));
        
        logger.info(`Сформирован список из ${shipChildren.length} активных судов.`);
        res.status(200).json(shipChildren);

    } catch (error) {
        logger.error(`Ошибка при формировании списка судов: ${error.message}`);
        res.status(502).json({ error: 'Не удалось получить данные с серверов-источников.' });
    }
}));

// Обработчик для маркеров для карты uport1 (с возможностью фильтрации).
app.get('/api/markers', (req, res) => {
  try {
    const filtersQuery = req.query.filters || 'A';
    const filterCodes = filtersQuery.split(',');

    const markers = getFilteredMarkers(filterCodes);
    
    const responseData = {
      markers: markers,
      lastUpdated: getLastUpdateTime() // Получаем актуальное время
    };

    res.json(responseData);

  } catch (error) {
    logger.error(`Ошибка в /api/markers: ${error.message}`);
    res.status(500).json({ error: 'Failed to fetch markers' });
  }
});

// МАРШРУТ ЗАГОТОВОК НАКЛАДНЫХ ДЛЯ КНИГИ СИТУАЦИЙ
// Обработчик запроса json файла о поданных вагонах с SOAP-сервера для НМТП. Нужен для информации о неоформленных вагонах в книге ситуаций ГУТ-2
app.get('/disloc/filed-cars-nmtp', asyncHandler(async (_req, res) => {
    const endpoint = `${BASE_SOAP_SERVER}/disloc/filed-cars-nmtp`;
    const filePath = path.join(JSON_SAVE_DIR, FILED_CARS_FILENAME);
    
    const responseData = await fetchAndSaveFiledCars(endpoint, filePath, logger);
    
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(responseData);
}));

//Обработчик запросов json файла о ГУ-2б с SOAP-сервера для НМТП. Нужен для информации об окончании разгрузочных работ для отчеттности по книге ситуаций ГУТ-2.
app.get('/disloc/gu2-status-nmtp', asyncHandler(async (_req, res) => {
    const endpoint = `${BASE_SOAP_SERVER}/disloc/gu2-status-nmtp`;
    const filePath = path.join(JSON_SAVE_DIR, GU2_FILENAME);
    
    const responseData = await fetchAndSaveFiledCars(endpoint, filePath, logger);
    
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(responseData);
}));

// МАРШРУТЫ ВИЗУАЛИЗАЦИИ
//
app.get('/api/uport/info', asyncHandler(async (req, res) => {
    // Аналитический запрос (при наличии параметра analytics)
    if (req.query.analytics) {
        const period = req.query.analytics || '24h'; // 1h, 24h, 7d, 30d
        const data = await getPierAnalytics(period);
        return res.json({
            period: period,
            data: data
        });
    }
      
    // Стандартный запрос последних записей (поддержка старого параметра last)
    const limit = parseInt(req.query.last) || 10;
    const data = await getPierInfo(limit);
    res.json(data);
}));

// 
app.get('/api/uport/pier', asyncHandler(async (req, res) => {
    const data = await getLatestPierState();
    if (data) {
        res.json(data);
    } else {
        // Если функция вернула null, значит данные не найдены
        res.status(404).json({ error: 'Данные не найдены' });
    }
}));

// 
app.get('/api/uport/ship', asyncHandler(async (req, res) => {
    const data = await getLatestShipState();
    if (data) {
        res.json(data);
    } else {
        // Если функция вернула null, значит данные не найдены
        res.status(404).json({ error: 'Данные не найдены' });
    }
}));

// МАРШРУТЫ ОТЧЕТОВ ИЗ ВЕКТОРА
async function updateReport(reportType, filePath, apiUrl, res) {
    const reportName = reportType === 'filed' ? 'filed_data' : 'clean_data';
    logger.info(`Запущен процесс обновления отчета ${reportName}.`);

    try {
        if (!fs.existsSync(filePath)) {
            logger.warn(`Файл отчета ${filePath} не найден. Будет создан новый.`);
            fs.writeFileSync(filePath, '');
        }

        const fileContent = fs.readFileSync(filePath, 'utf-8');
        const lines = fileContent.trim().split('\n').filter(line => line.trim() !== '');
        
        // Дата по умолчанию, если файл пуст или в нем нет валидных записей
        let lastKnownDateISO = '1970-01-01T00:00:00Z'; 

        if (lines.length > 0) {
            // Идем с конца файла, чтобы найти последнюю валидную дату
            for (let i = lines.length - 1; i >= 0; i--) {
                try {
                    const lastEntry = JSON.parse(lines[i]);
                    const lastWagon = lastEntry[lastEntry.length - 1];
                    if (lastWagon && lastWagon.pps_create) {
                        lastKnownDateISO = lastWagon.pps_create;
                        break; // Нашли, выходим из цикла
                    }
                } catch (e) {
                    // Игнорируем ошибки парсинга и ищем дальше
                    continue;
                }
            }
        }
        
        if (lastKnownDateISO === '1970-01-01T00:00:00Z') {
             logger.info(`В файле ${filePath} не найдено валидных дат. Будет запрошена вся история.`);
        }

        logger.info(`Отправка запроса на ${apiUrl} за данными после ${lastKnownDateISO}`);
        
        const apiResponse = await axios.post(
            apiUrl,
            { last_interval_end: lastKnownDateISO },
            {
                headers: { 'Content-Type': 'application/json', 'X-API-Key': EXTERNAL_REPORTS_API_KEY },
                timeout: 30000 
            }
        );

        const apiData = apiResponse.data;
        if (apiData && apiData.success && Array.isArray(apiData.data)) {
            if (apiData.data.length === 0) {
                logger.info('Внешний API вернул 0 новых записей. Файл не изменен.');
                return res.status(200).json({ message: 'Нет новых данных для добавления.' });
            }

            const newLines = apiData.data.map(entry => JSON.stringify(entry));
            const contentToAppend = (lines.length > 0 ? '\n' : '') + newLines.join('\n');
            fs.appendFileSync(filePath, contentToAppend);

            logger.info(`Успешно добавлено ${newLines.length} новых строк в файл ${filePath}`);
            res.status(200).json({ message: `Отчет успешно обновлен. Добавлено ${newLines.length} записей.` });
        } else {
            logger.warn('Ответ от внешнего API имеет неожиданный формат.', apiData);
            res.status(500).json({ error: 'Некорректный формат ответа от внешнего API.' });
        }
    } catch (error) {
        // ИСПРАВЛЕНО: Используем logger.warn вместо logger.error, чтобы избежать падения
        logger.warn(`Ошибка при обращении к внешнему API или записи файла: ${error.message}`);
        const status = error.response?.status || 502;
        const details = error.response?.data || error.message;
        res.status(status).json({ error: 'Ошибка при обновлении отчета.', details });
    }
}

app.post('/api/reports/filed', asyncHandler((req, res) => updateReport('filed', REPORTS_FILED_FILE_PATH, FILED_REPORTS_API_URL, res)));
app.post('/api/reports/clean', asyncHandler((req, res) => updateReport('clean', REPORTS_CLEAN_FILE_PATH, CLEAN_REPORTS_API_URL, res)));


app.get('/api/img/get', async (req, res) => {
    try {
        const { prefix, name } = req.query;
        
        if (!prefix || !name) {
            return res.status(400).send('Параметры prefix и name обязательны');
        }

        console.log(`[Прокси]: Получен запрос на картинку. prefix=${prefix}, name=${name}. Перенаправляю на 94.125.52.125:55555...`);

        const imageUrl = `http://94.125.52.125:55555/api/img/get`;

        const imageResponse = await axios.get(imageUrl, {
            params: { prefix, name },
            responseType: 'stream',
            validateStatus: status => status >= 200 && status < 300
        });
        
        res.setHeader('Content-Type', imageResponse.headers['content-type']);
        imageResponse.data.pipe(res);

    } catch (error) {
        if (error.response) {
            const status = error.response.status;
            const errorMessage = `Сервер с картинками ответил ошибкой ${status}`;
            console.error(`[Прокси]: ${errorMessage}`);
            res.status(status).send(errorMessage);
        } else {
            const errorMessage = 'Не удалось связаться с сервером картинок.';
            console.error(`[Прокси]: ${errorMessage}`, error.message);
            res.status(502).send(errorMessage);
        }
    }
});

app.get('/api/uport/detect', async (req, res) => {
  try {
    const { hours, wagonNumber, path, view } = req.query;

    const params = {
      hours: hours ? parseFloat(hours) : null,
      wagonNumber: wagonNumber || null,
      path: parseInt(path, 10) || 2,
      // Теперь эта строка работает, так как переменная 'view' существует
      view: parseInt(view, 10) || 1,
    };

    // --- Валидация (остается без изменений) ---
    if (params.wagonNumber && !/^\d{8}$/.test(params.wagonNumber)) {
      return res.status(400).json({ success: false, error: 'Некорректный номер вагона' });
    }
    if (params.hours && (isNaN(params.hours) || params.hours <= 0)) {
        return res.status(400).json({ success: false, error: 'Некорректный параметр hours' });
    }
    if (!params.hours && !params.wagonNumber) {
        return res.status(400).json({ success: false, error: "Необходимо указать 'hours' или 'wagonNumber'" });
    }

    // --- Вызов pirsdata и отправка результата (остается без изменений) ---
    const results = await pirsdata(params);

    if (results.length > 0) {
      return res.json({ success: true, count: results.length, data: results });
    } else {
      return res.json({ success: true, count: 0, data: [] });
    }

  } catch (error) {
    console.error('API Error (/api/uport/detect):', error);
    res.status(500).json({
      success: false,
      error: 'Внутренняя ошибка сервера',
      details: error.message
    });
  }
});

app.get('/api/uport/inf/:hours?/:indices?', async (req, res) => {      //doc+
    try {
        const hours = req.params.hours ? parseInt(req.params.hours) : 24;
        if (isNaN(hours) || hours < 1) {
            return res.status(400).json({ error: 'Неверный формат параметра часов' });
        }

        const result = await uportinf(hours, req.params.indices || null);
        
        if (result.data.length > 0) {
            res.json(result);
        } else {
            res.status(404).json({ 
                error: 'Данные не найдены',
                hours: hours,
                filters: result.filters || {}
            });
        }
    } catch (error) {
        console.error('Ошибка в /api/uport/inf:', error);
        res.status(500).json({ 
            error: 'Внутренняя ошибка сервера',
            details: error.message 
        });
    }
});

//Обработка запроса json файла дислокации с SOAP-сервера doc+
app.get('/disloc/attis', async (req, res) => {
    try {
        const endpoint = `${BASE_SOAP_SERVER}/disloc/attis`; // BASE_SOAP_SERVER = 'http://94.125.52.125:55556'
        logger.info(`[attis/list] Пересылка GET на ${endpoint}`);

        // Запрашиваем как текст, так как сервер 55556 теперь отдает пред-отформатированную JSON-строку
        const response = await axios.get(endpoint, {
            responseType: 'text', // Получаем ответ как СТРОКУ
            headers: { 
                'Accept': 'application/json', // Мы все еще хотим JSON, но он будет строкой
                'X-Requested-With': 'XMLHttpRequest' 
            },
            timeout: 30000
        });

        logger.info(`[attis/list] Ответ от SOAP сервера (55556): Статус ${response.status}, Content-Type: ${response.headers['content-type'] || 'не указан'}`);

        // response.data теперь это JSON-СТРОКА с форматированием от Python
        const customFormattedJsonString = response.data; 

        if (typeof customFormattedJsonString !== 'string' || !customFormattedJsonString.startsWith('{') || !customFormattedJsonString.endsWith('}')) {
            logger.error(`[attis/list] Ответ от сервера 55556 не является ожидаемой JSON строкой. Получено: ${String(customFormattedJsonString).substring(0,200)}`);
            return res.status(500).json({ status: 'error', error: 'INVALID_RESPONSE_FROM_BACKEND', message: 'Внутренний сервер вернул не JSON строку' });
        }
        
        logger.info(`[attis/list] JSON строка успешно получена. Длина: ${customFormattedJsonString.length}`);

        // Сохраняем эту СТРОКУ в файл
        try {
            const filePath = path.join(JSON_SAVE_DIR, JSON_FILENAME); // JSON_FILENAME = 'responce_disloc_attis.json'
            fs.writeFileSync(filePath, customFormattedJsonString, { encoding: 'utf-8' });
            logger.info(`JSON (горизонтально отформатированная строка) сохранен в файл: ${filePath}`);
        } catch (error) {
            logger.error(`[attis/list] Ошибка сохранения JSON строки в файл: ${error.message}`);
            // Продолжаем, но логируем ошибку сохранения
        }

        // Устанавливаем Content-Type
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(customFormattedJsonString);

    } catch (error) {
        logger.error(`[attis/list] Ошибка при запросе к SOAP серверу (55556): ${error.message}`);
        const statusCode = error.response?.status || 502; // Статус от axios запроса
        let errorDetails = error.message;
        if(error.response && error.response.data){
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

//doc+
app.post('/api/client/upload', clientExcelUpload.single('excelFile'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Файл не предоставлен' });
  }

  // Записываем имя нового файла в наш "трекер"
  fs.writeFileSync(LATEST_FILENAME_TRACKER, req.newFilename);
  
  logger.info(`Файл ${req.file.originalname} успешно загружен и сохранен как ${req.newFilename}`);
  res.status(200).json({ message: 'Файл успешно загружен', filename: req.newFilename });
});

// Маршрут для получения последнего файла doc+
app.get('/api/client/latest', (req, res) => {
  try {
    if (fs.existsSync(LATEST_FILENAME_TRACKER)) {
      // Читаем имя последнего файла
      const latestFilename = fs.readFileSync(LATEST_FILENAME_TRACKER, 'utf-8');
      const filePath = path.join(CLIENT_EXCEL_DIR, latestFilename);

      if (fs.existsSync(filePath)) {
        logger.info(`Отправка файла клиенту: ${latestFilename}`);
        res.download(filePath, 'latest_report.xlsx', (err) => { // Отправляем с красивым именем
          if (err) {
            logger.error(`Ошибка при отправке файла: ${err.message}`);
          }
        });
      } else {
        logger.warn(`Файл-трекер указывает на несуществующий файл: ${latestFilename}`);
        res.status(404).json({ error: 'Файл не найден' });
      }
    } else {
      logger.warn('Запрос последнего Excel-файла, но файл-трекер не найден');
      res.status(404).json({ error: 'Файл не найден' });
    }
  } catch (error) {
    logger.error(`Критическая ошибка при получении последнего файла: ${error.message}`);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  }
});

app.get('/api/instruct', (req, res) => {
  const code = req.query.instruct; // Код параметра, например А1

  if (!code || code.length !== 2){
    return res.status(400).json({error: 'Некоректный или отсутствующий код инструкции'});
  }

  const pageCode = code.charAt(0).toUpperCase();
  const docCode = code.charAt(1);

  const filename = instructionMap[pageCode]?.[docCode];

  if (!filename){
    logger.warn(`Запрошена несуществующая инструкция с кодом: ${code}`)
    return res.status(404).json({error: 'Инструкция с таким кодом не найдена.'});
  }

  const safeFilePath = path.join(INSTRUCTIONS_BASE_PATH, filename)

  if (fs.existsSync(safeFilePath)) {
    logger.info(`Отправка файла инструкции: ${filename}`)

    res.download(safeFilePath, filename, (err) => {
      if (err){
        logger.error(`Ошибка при отправке файла: ${filename}: ${err.message}`);
      }
    });
  } else {
    logger.error(`Критическая ошибкаЖ Файл интрукции ${filename} указан в справочнике, но не найден по пути ${safeFilePath}`);
    res.status(500).json({error: 'Файл инструкции не найден на сервере'})
  }
});

//doc+
app.post('/weatherin', async (req, res) => {
    logger.info('Получен запрос на /api/weather/in для сохранения данных о погоде.');

    const richFilePath = path.join(WEATHER_DATA_DIR, 'weather_rich_result.json');
    const poorFilePath = path.join(WEATHER_DATA_DIR, 'weather_poor_result.json');

    const richExists = fs.existsSync(richFilePath);
    const poorExists = fs.existsSync(poorFilePath);

    // Если не найдено НИ ОДНОГО файла, обработка невозможна.
    if (!richExists && !poorExists) {
        logger.error('ОШИБКА: Не найдено ни одного файла погоды ("rich" или "poor"). Обработка прервана.');
        return res.status(404).json({ error: 'Не найдены файлы данных о погоде для обработки.' });
    }

    if (richExists && poorExists) {
        logger.info('Статус: Обнаружено 2 файла ("rich" и "poor").');
    } else if (richExists) {
        logger.info("Статус: Обнаружен только файл 'rich'.");
    } else {
        logger.info("Статус: Обнаружен только файл 'poor'.");
    }

    try {
        let richData = null;
        let poorData = null;

        if (richExists) {
            richData = JSON.parse(fs.readFileSync(richFilePath, 'utf8'));
            logger.info('Файл "rich" успешно прочитан и распарсен.');
        }
        if (poorExists) {
            poorData = JSON.parse(fs.readFileSync(poorFilePath, 'utf8'));
            logger.info('Файл "poor" успешно прочитан и распарсен.');
        }

        const newId = await saveWeatherData(richData, poorData);
        logger.info(`Данные успешно сохранены в БД. ID новой записи: ${newId}`);

        // Удаляем те файлы, которые были обработаны.
        try {
            const deletedFiles = [];
            if (richExists) {
                fs.unlinkSync(richFilePath);
                deletedFiles.push('weather_rich_result.json');
            }
            if (poorExists) {
                fs.unlinkSync(poorFilePath);
                deletedFiles.push('weather_poor_result.json');
            }
            logger.info(`Обработанные файлы успешно удалены: [${deletedFiles.join(', ')}]`);
        } catch (unlinkError) {
            logger.error(`Критическое предупреждение: не удалось удалить файлы (${unlinkError.message}) после сохранения в БД.`);
        }

        res.status(201).json({ message: 'Данные погоды успешно сохранены и файлы очищены.', id: newId });

    } catch (error) {
        logger.error(`Критическая ошибка при обработке файлов или сохранении в БД: ${error.message}`, { stack: error.stack });
        
        if (error instanceof SyntaxError) {
            return res.status(400).json({ error: 'Ошибка парсинга JSON. Один из файлов поврежден или имеет неверный формат.' });
        }
        
        res.status(500).json({ error: 'Внутренняя ошибка сервера при обработке данных.' });
    }
});

app.get('/weatherout', async (req, res) => {
    try {
        const latestWeather = await getLatestWeatherData();
        if (latestWeather === null) {
            logger.warn('Запрос к /api/weather/out, но данных пока нет.');
            return res.status(200).json({}); // Отдаем пустой объект
        }
        // latestWeather уже содержит оба поля: weather1 и weather2
        res.json(latestWeather);
    } catch (error) {
        logger.error(`Ошибка в /weatherout: ${error.message}`);
        res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
    }
});

// api который сделал 19.08
// он с валидацией
app.get('/api/report', async (req, res) => {
  const reportType = req.query.report;

  if (!reportType){
    logger.warn('Попытка запроса отчета без параметра "report".')
    return res.status(400).json({error: 'Параметр "report" Обязателен'})
  }
  
  if (typeof reportType !== 'string') {
    logger.warn('Параметр "report". имеет тип не равный строке')
    return res.status(400).json({error: 'Ошибка параметра'})
  }

  const validPattern = /^[a-zA-Z]+$/;

  if (!validPattern.test(reportType)) {
    logger.warn(`Недопустимые символы в параметре "report": ${reportType}`);
    return res.status(400).json({error: 'Ошибка параметра'})
  }

  if (reportType.length < 2 || reportType.length > 20 ){
    logger.warn(`Недопустимая длина параметра "report": ${reportType.length}`);
    return res.status(400).json({error: 'Ошибка параметра'})
  }

  logger.info(`Запрос на скачивание отчета типа: ${reportType}`);

  try {
    let reportBuffer;
    let filename = `report_${Date.now()}.xlsx`;

    if (reportType === 'post') {
            reportBuffer = await generatePostReport();
            filename = `post_report_${Date.now()}.xlsx`;
        } else if (reportType === 'gut') {
            // Эта строка теперь вызывает импортированную функцию, всё корректно
            reportBuffer = await generateGutReportFromPy(); 
            filename = `gut_report_${Date.now()}.xlsx`;
        } else {
      logger.warn(`Запрошен неизвестный тип отчета: ${reportType}`);
      return res.status(404).json({ error: 'Указанный тип отчета не найден.' });
    }
    // 1. Устанавливаем заголовок, говорящий браузеру, что это Excel-файл
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    // 2. Устанавливаем заголовок, который предлагает скачать файл с указанным именем
    res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
    // 3. Отправляем сам буфер с данными файла
    res.send(reportBuffer);

  } catch (error) {
    logger.error(`Критическая ошибка при генерации отчета "${reportType}": ${error.message}`);
    res.status(500).json({ error: 'Внутренняя ошибка сервера при создании отчета.' });
  }
});

// Одинокий обработчик для отчета в бота на 109 с отчетом по книге ситуаций, вытащить надо по человечески, сделано через...
app.get('/gutreport', async (req, res) => {
  const { status, response } = await getFormattedWagonStats();
  res.status(status).json(response);
});

app.use(errorHandler);

app.listen(port, () => {
  console.log(`Сервер запущен на порту ${port}`);
}).on('error', (err) => {
  console.error('Ошибка запуска сервера:', err);
});