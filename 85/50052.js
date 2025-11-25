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
const { getFormattedWagonStats } = require('./services/db-master-book-report');
const {
  getWagonsList,
  bulkUpdateWagonPositions,
  updateWagonProperties,
  uploadExcel,
  clearWagons,
  clearRetiredWagons,
  saveToDatabase,
  moveWagonUp,
  moveWagonDown,
  setWagonPosition,
  getWagonsOnPut,
  getWagonCount,
  getWagonPositions,
  getWagonProperties,
  getHistoricalWagons,
  getLatestHistoryPoints,
  getArrivedWagonsList,
  getAllWagonStates,
  bulkUpdateWagonProperties,
  getStatusReports
} = require('./services/wagondash');
const { getWidgetSchema } = require('./servicestest/schema_data');

const { getAnalyticsDataForChart, getAnalyticsSummaryTable, getAvailableAnalyticsDays } = require('./services/analytics_json');

const ATTIS_WAGONS_PATH = path.join(__dirname, 'attis_wagons.json');

const { createTicket, getAllTickets } = require('./services/support-handler');

const NOTES_FILE_PATH = path.join(__dirname, 'services', 'notes.json'); // Путь к файлу с заметками

const { generatePostReport, generateGutReportFromPy } = require('./services/excel-report');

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

const boxInstructionMap = {
  '37': 'front_37.jpg',
  '38': 'front_38.jpg',
  // Добавьте сюда другие пути и имена файлов по мере необходимости
  // '41': 'front_41.pdf' 
};

const app = express();
const port = 50052;
const logger = createLogger('50052'); 

// Ограничение запросов
const limiter = rateLimit({
  windowMs: 1000,
  max: 5,
});
app.set('trust proxy', 1);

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

app.get('/api/wagons/notes', (req, res) => {
    try {
        if (fs.existsSync(NOTES_FILE_PATH)) {
            const content = fs.readFileSync(NOTES_FILE_PATH, 'utf-8');
            res.json(JSON.parse(content));
        } else {
            // Если файла нет, возвращаем пустую заметку
            res.json({ notes: '' });
        }
    } catch (error) {
        console.error('Ошибка при чтении файла заметок:', error);
        res.status(500).json({ error: 'Не удалось прочитать заметки' });
    }
});

// --- ЭНДПОИНТ ДЛЯ СОХРАНЕНИЯ ЗАМЕТОК ---
app.post('/api/wagons/notes', (req, res) => {
    try {
        const { notes } = req.body;
        
        // Проверка, что notes - это строка
        if (typeof notes !== 'string') {
            return res.status(400).json({ error: 'Неверный формат данных' });
        }

        const dataToSave = JSON.stringify({ notes: notes });
        fs.writeFileSync(NOTES_FILE_PATH, dataToSave, 'utf-8');
        
        res.status(200).json({ message: 'Заметки успешно сохранены' });
    } catch (error) {
        console.error('Ошибка при сохранении файла заметок:', error);
        res.status(500).json({ error: 'Не удалось сохранить заметки' });
    }
});

app.get('/api/wagons/analytics-dates', (req, res) => {
  try {
    const dates = getAvailableAnalyticsDays();
    res.json({ success: true, data: dates });
  } catch (error) {
    logger.error(`Ошибка в эндпоинте /api/wagons/analytics-dates: ${error.message}`);
    res.status(500).json({ success: false, error: 'Внутренняя ошибка сервера' });
  }
});

app.get('/api/wagons/analytics', (req, res) => {
  try {
    // 1. Получаем дату из query-параметра (?date=YYYY-MM-DD)
    const selectedDate = req.query.date || null; 
    logger.info(`Запрос аналитики для графика на дату: ${selectedDate || 'текущая'}`);
    
    // 2. Передаем эту дату в вашу логическую функцию
    const analyticsData = getAnalyticsDataForChart(selectedDate); 
    
    res.json({ success: true, data: analyticsData });
  } catch (error) {
    logger.error(`Ошибка в эндпоинте /api/wagons/analytics: ${error.message}`);
    res.status(500).json({ success: false, error: 'Внутренняя ошибка сервера при получении аналитики.' });
  }
});

app.get('/api/wagons/analytics-summary', (req, res) => {
  try {
    // 1. Точно так же получаем дату из query-параметра
    const selectedDate = req.query.date || null;
    logger.info(`Запрос сводки для таблицы на дату: ${selectedDate || 'текущая'}`);

    // 2. И передаем ее в соответствующую функцию
    const summaryData = getAnalyticsSummaryTable(selectedDate);
    
    res.json({ success: true, data: summaryData });
  } catch (error) {
    logger.error(`Ошибка при создании сводки из аналитики: ${error.message}`);
    res.status(500).json({ success: false, error: 'Внутренняя ошибка сервера' });
  }
});

app.post('/api/wagons/help', (req, res) => {
    try {
        const { username, message, pageUrl } = req.body;
        if (!message || !username) {
            return res.status(400).json({ success: false, error: 'Сообщение и имя пользователя обязательны.' });
        }

        // Просто вызываем синхронную функцию
        const newTicket = createTicket(username, message, pageUrl);
        
        // И сразу отправляем ответ
        res.status(201).json({ success: true, data: newTicket });

    } catch (error) {
        // Обработка ошибок (например, длины сообщения)
        if (error.message.includes('Сообщение слишком длинное')) {
            return res.status(400).json({ success: false, error: error.message });
        }
        console.error("Ошибка при создании тикета:", error);
        res.status(500).json({ success: false, error: 'Внутренняя ошибка сервера.' });
    }
});

// --- ИЗМЕНЕНИЕ: Убираем async/await и отсюда ---
app.get('/api/wagons/help', (req, res) => {
    try {
        const allTickets = getAllTickets();
        res.json({ success: true, data: allTickets });
    } catch (error) {
        console.error("Ошибка при получении тикетов:", error);
        res.status(500).json({ success: false, error: 'Внутренняя ошибка сервера.' });
    }
});

// добавить attis в nginx
app.get('/api/attis/list', (req, res) => {
  logger.info('Запрос данных о вагонах для страницы "Аттис"');
  
  try {
    // 1. Проверяем, существует ли файл
    if (!fs.existsSync(ATTIS_WAGONS_PATH)) {
      logger.warn(`Файл с данными для "Аттис" не найден по пути: ${ATTIS_WAGONS_PATH}`);
      // Если файла нет, возвращаем пустой массив, чтобы фронтенд не сломался
      return res.json({
        success: true,
        wagons: []
      });
    }

    // 2. Читаем содержимое файла
    const fileContent = fs.readFileSync(ATTIS_WAGONS_PATH, 'utf8');

    // 3. Парсим JSON
    const wagonsData = JSON.parse(fileContent);

    // 4. Отправляем успешный ответ с данными
    res.json({
      success: true,
      wagons: wagonsData
    });

  } catch (error) {
    // 5. Обрабатываем возможные ошибки (например, если JSON некорректный)
    logger.error(`Ошибка при чтении или парсинге файла ${ATTIS_WAGONS_PATH}: ${error.message}`);
    res.status(500).json({ 
      success: false,
      error: 'Ошибка на сервере при получении данных о вагонах.' 
    });
  }
});

// --- МАРШРУТЫ WAGONDASH
// Запрос получает количество вагонов из json
app.get('/api/wagons/count', async (req, res) => {
  try {
    logger.info('Получение количества вагонов');
    const count = await getWagonCount();
    res.json({ count, _sync: Date.now() });
  } catch (error) {
    logger.error(`Ошибка получения количества вагонов: ${error.message}`);
    res.status(500).json({ error: 'Ошибка сервера', count: 0, _sync: Date.now() });
  }
});

//
app.get('/api/wagons/arrived', asyncHandler (async (req, res) => {
    const wagonNumbers = await getArrivedWagonsList();
    
    res.json({
      success: true,
      data: wagonNumbers
    });
}));

// Запрос позиции вагона, это и его фронт (путь) и его порядковое положение на фронте (1-32)
app.get('/api/wagons/positions', async (req, res) => {      
  try {
    logger.info('Получение позиций вагонов');
    const positions = await getWagonPositions();
    res.json({ positions, _sync: Date.now() });
  } catch (error) {
    logger.error(`Ошибка получения позиций вагонов: ${error.message}`);
    res.status(500).json({ error: 'Ошибка сервера', positions: [], _sync: Date.now() });
  }
});

// Запрос свойств вагона (prop1-prop14)
app.get('/api/wagons/properties', async (req, res) => {     
  try {
    logger.info('Получение свойств вагонов');
    const properties = await getWagonProperties();
    res.json({ properties, _sync: Date.now() });
  } catch (error) {
    logger.error(`Ошибка получения свойств вагонов: ${error.message}`);
    res.status(500).json({ error: 'Ошибка сервера', properties: [], _sync: Date.now() });
  }
});

app.get('/api/wagons/state', (req, res) => {
  try {
    const allStates = getAllWagonStates(); // Вызываем новую функцию
    res.json(allStates);
  } catch (error) {
    logger.error(`Ошибка на эндпоинте /api/wagons/state: ${error.message}`);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  }
});

// Обработчик загрузки документа с номерами вагонов, которые попадут в Прибытие (22 поле)
app.post('/api/wagons/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      logger.warn('Файл не предоставлен');
      return res.status(400).json({ error: 'Файл не предоставлен' });
    }

    // Получаем ID целевого бокса из тела запроса
    const targetPutId = Number(req.body.targetPutId);
    
    // === НОВАЯ ЧАСТЬ: ПОЛУЧАЕМ ID ДИСПЕТЧЕРА ===
    const dispatcherId = req.body.dispatcherId;
    
    // Проверяем, что ID пришли и являются числами/строками
    if (isNaN(targetPutId)) {
        return res.status(400).json({ error: 'Не указан ID целевого бокса (targetPutId)' });
    }
    // Проверяем, что dispatcherId вообще пришел
    if (!dispatcherId) {
        return res.status(400).json({ error: 'Не указан ID диспетчера (dispatcherId)' });
    }

    // === ИЗМЕНЕНИЕ: Передаем dispatcherId в функцию-обработчик ===
    const result = await uploadExcel(req.file.buffer, targetPutId, dispatcherId);
    
    res.json({
      wagons: result.wagons,
      duplicates: result.duplicates, 
      _sync: Date.now()
    });
  } catch (error) {
    logger.error(`Ошибка загрузки Excel: ${error.message}`);
    res.status(500).json({ error: 'Ошибка сервера при загрузке файла', wagons: [], _sync: Date.now() });
  }
});

app.get('/api/wagons/all-view', async (req, res) => {
    const monitorBaseUrl = 'http://94.125.52.125:50056';
    //logger.info(`[MONITOR PROXY] Запрос всех данных с ${monitorBaseUrl}`); убрала он заспамил все логи, читать невозможно, оставила только ошибки, не надо так.

    try {
        // 1. Параллельно запрашиваем ЧЕТЫРЕ ресурса
        const [dataPromise, imagePromise, chartPromise, historyPromise] = await Promise.all([
            axios.get(`${monitorBaseUrl}/api/data`, { timeout: 5000 }),
            axios.get(`${monitorBaseUrl}/frames/annotated_frame.jpg`, { responseType: 'arraybuffer', timeout: 5000 }),
            axios.get(`${monitorBaseUrl}/frames/detections_chart.png`, { responseType: 'arraybuffer', timeout: 5000 }),
            axios.get(`${monitorBaseUrl}/api/history`, { timeout: 5000 }) // <-- Добавлен запрос истории
        ]);

        // 2. Кодируем бинарные данные (картинки) в Base64
        const imageBase64 = Buffer.from(imagePromise.data, 'binary').toString('base64');
        const chartBase64 = Buffer.from(chartPromise.data, 'binary').toString('base64');
        
        // 3. Собираем все в один JSON-ответ
        const responseData = {
            jsonData: dataPromise.data,
            historyData: historyPromise.data, // <-- Добавлены данные истории
            imageData: `data:image/jpeg;base64,${imageBase64}`,
            chartData: `data:image/png;base64,${chartBase64}`
        };

        res.json(responseData);

    } catch (error) {
        logger.error(`[MONITOR PROXY] Ошибка: ${error.message}`);
        res.status(502).json({ error: 'Сервис мониторинга недоступен' });
    }
});

// Обработчик загружающий список вагонов из /opt/myserver/services/wagons_new.json на странице post uport
app.get('/api/wagons/list', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    const wagons = await getWagonsList();
    res.json({ wagons, _sync: Date.now() });
  } catch (error) {
    logger.error(`Ошибка в /list: ${error.message}`);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// Обновление нескольких вагонов
app.put('/api/wagons/bulk-update', (req, res) => {
  try {
    // 1. Извлекаем ОБА поля из тела запроса
    const { updates, dispatcherId } = req.body; 
    
    // Эта проверка остается полезной
    if (!Array.isArray(updates)) {
      return res.status(400).json({ error: 'Некорректный формат: ожидался массив в свойстве "updates"' });
    }

    // 2. Передаем ОБА аргумента в функцию
    const result = bulkUpdateWagonPositions(updates, dispatcherId);

    res.json({
      wagons: result.wagons,
      updatedCount: result.updatedCount,
      _sync: Date.now()
    });
  } catch (error) {
    logger.error(`Ошибка в /bulk-update: ${error.message}`);
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/wagons/log-reorder', (req, res) => {
  try {
    const { wagonId, put, fromPosition, toPosition } = req.body;

    // Простая валидация
    if (!wagonId || typeof put !== 'number' || typeof fromPosition !== 'number' || typeof toPosition !== 'number') {
      console.log(`[Reorder Log] Получены некорректные данные: ${JSON.stringify(req.body)}`);
      logger.warn(`[Reorder Log] Получены некорректные данные: ${JSON.stringify(req.body)}`);
      return res.status(400).json({ error: 'Не предоставлены все необходимые данные для логирования.' });
    }
    
    // Записываем информацию в лог с помощью вашего существующего логгера
    logger.info(`[Wagon Reorder] Вагон ${wagonId} на пути ${put} перемещен с позиции ${fromPosition} на ${toPosition}.`);
    console.log(`[Wagon Reorder] Вагон ${wagonId} на пути ${put} перемещен с позиции ${fromPosition} на ${toPosition}.`);

    res.status(200).json({ success: true, message: 'Перемещение залогировано.' });

  } catch (error) {
    logger.error(`Ошибка в /log-reorder: ${error.message}`);
    console.log(`Ошибка в /log-reorder: ${error.message}`);
    res.status(500).json({ error: 'Внутренняя ошибка сервера при логировании.' });
  }
});

// Обработчик сохранения /opt/myserver/services/wagons_new.json в базу данных
app.post('/api/wagons/savedb', async (req, res) => {
  try {
    const result = saveToDatabase();
    if (result.success) {
      const currentWagons = await getWagonsList();
      res.json({
        message: result.message,
        wagons: currentWagons,
        _sync: Date.now()
      });
    } else {
      res.status(500).json({ error: result.message });
    }
  } catch (error) {
    logger.error(`Ошибка в /savedb: ${error.message}`);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  }
});

app.get('/api/wagons/schema', (req, res) => {
  try {
    // Добавляем заголовки для предотвращения кэширования
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // Вызываем нашу новую функцию из отдельного файла
    const schemaData = getWidgetSchema();

    res.json(schemaData);
  } catch (error) {
    // Логирование уже происходит внутри getWidgetSchema, но мы добавим и здесь
    logger.error(`Критическая ошибка на эндпоинте /api/wagons/schema: ${error.message}`);
    res.status(500).json({ error: 'Внутренняя ошибка сервера при сборке схемы' });
  }
});

// Позиция вагона в книге ситуаций ГУТ-2
app.put('/api/wagons/move-up/:id', (req, res) => {
  try {
    const { id } = req.params;
    const wagons = moveWagonUp(id);
    res.json({ wagons, _sync: Date.now() });
  } catch (error) {
    logger.error(`Ошибка в /move-up: ${error.message}`);
    res.status(400).json({ error: error.message });
  }
});

// Позиция вагона в книге ситуаций ГУТ-2
app.put('/api/wagons/move-down/:id', (req, res) => {
  try {
    const { id } = req.params;
    const wagons = moveWagonDown(id);
    res.json({ wagons, _sync: Date.now() });
  } catch (error) {
    logger.error(`Ошибка в /move-down: ${error.message}`);
    res.status(400).json({ error: error.message });
  }
});

// Позиция вагона в книге ситуаций ГУТ-2
app.put('/api/wagons/set-position', (req, res) => {
  try {
    const { id, newPosition } = req.body;
    if (!id || typeof newPosition !== 'number') return res.status(400).json({ error: 'Некорректные параметры' });
    const wagons = setWagonPosition(id, newPosition);
    res.json({ wagons, _sync: Date.now() });
  } catch (error) { res.status(400).json({ error: error.message }); }
});

// Позиция вагона в книге ситуаций ГУТ-2
app.get('/api/wagons/on-put/:put', (req, res) => {
  try {
    const put = parseInt(req.params.put, 10);
    if (isNaN(put)) return res.status(400).json({ error: 'Некорректный номер пути' });
    const wagonsOnPut = getWagonsOnPut(put);
    res.json({ wagons: wagonsOnPut, _sync: Date.now() });
  } catch (error) {
    logger.error(`Ошибка в /on-put: ${error.message}`);
    res.status(400).json({ error: error.message });
  }
});

// Обработчик удалить все вагоны
app.post('/api/wagons/clear', async (req, res) => {    
  try {
    const result = await clearWagons(); // Должен возвращать { wagons: [...] }, а не просто удалять
    res.status(200).json({
      wagons: result.wagons, // Возвращаем обновлённый список вагонов
      removedCount: result.removedCount,
      _sync: Date.now()
    });
  } catch (error) {
    logger.error(`Ошибка очистки списка: ${error.message}`);
    res.status(500).json({ 
      error: 'Ошибка сервера при очистке списка',
      wagons: [], // В случае ошибки можно оставить пустой массив
      _sync: Date.now() 
    });
  }
});

// ОБработчик удалить вагоны из поля Выбывшие (39 поле)
app.post('/api/wagons/clear-retired', async (req, res) => {   
  try {
    const result = await clearRetiredWagons();
    res.json({
      wagons: result.wagons,
      removedCount: result.removedCount,
      _sync: Date.now()
    });
  } catch (error) {
    logger.error(`Ошибка очистки выбывших: ${error.message}`);
    res.status(500).json({ error: 'Ошибка сервера при очистке выбывших вагонов', wagons: [], _sync: Date.now() });
  }
});

//
app.put('/api/wagons/update-properties', async (req, res) => {    
  try {
    const { id, ...properties } = req.body;
    logger.info(`Обновление свойств вагона: id=${id}, properties=${JSON.stringify(properties)}`);
    
    if (!id || Object.keys(properties).length === 0) {
      logger.warn('ID вагона или свойства не указаны');
      return res.status(400).json({ error: 'ID вагона или свойства не указаны', wagons: [], _sync: Date.now() });
    }
    
    // Обновляем свойства вагона
    const wagons = await updateWagonProperties(id, properties);
    
    logger.info(`Свойства вагона ${id} успешно обновлены`);

    // Немедленный ответ клиенту
    res.json({
      wagons,
      _sync: Date.now()
    });
    
  } catch (error) {
    logger.error(`Ошибка обновления свойств: ${error.message}`);
    res.status(error.message === 'Вагон не найден' ? 404 : 500)
       .json({ error: error.message, wagons: [], _sync: Date.now() });
  }
});
// новый эндпоинт
app.put('/api/wagons/bulk-update-properties', (req, res) => {
  try {
    // 1. Извлекаем из тела запроса ОБА поля: и updates, и dispatcherId
    const { updates, dispatcherId } = req.body;

    // 2. Передаем в функцию ОБА аргумента
    const resultWagons = bulkUpdateWagonProperties(updates, dispatcherId); 
    
    res.json({ wagons: resultWagons, _sync: Date.now() });
  } catch (error) {
    logger.error(`Ошибка в /bulk-update-properties: ${error.message}`); // Используем ваш логгер
    res.status(400).json({ error: error.message });
  }
});

app.get('/api/wagons/state', (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    const allStates = getAllWagonStates();
    res.json(allStates);
  } catch (error) {
    logger.error(`Ошибка на эндпоинте /api/wagons/state: ${error.message}`);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  }
});

app.get('/api/wagons/status-reports', (req, res) => {
  logger.info('Запрос данных о подаче/уборке (/api/wagons/status-reports)');
  try {
    const { filedData, cleanData } = getStatusReports();
    
    res.json({
      success: true,
      filedData: filedData,
      cleanData: cleanData
    });

  } catch (error) {
    logger.error(`Ошибка на эндпоинте /api/wagons/status-reports: ${error.message}`);
    res.status(500).json({ 
      success: false,
      error: 'Ошибка обработки файлов данных на сервере.' 
    });
  }
});

// app.get('/api/wagons/status-reports', (req, res) => {
//   logger.info('Запрос данных о подаче/уборке (/api/wagons/status-reports)');
  
//   const filedDataPath = '/opt/myserver/services/reports/filed_data.json';
//   const cleanDataPath = '/opt/myserver/services/reports/clean_data.json';

//   // Вспомогательная функция для "ремонта" JSON-строки
//   const fixMultiJsonString = (rawString) => {
//     if (!rawString || rawString.trim() === '') {
//       return '[]'; // Если файл пустой, возвращаем пустой массив
//     }
//     // 1. Превращаем ][ в ],[ (справляется с пробелами между ними)
//     const withCommas = rawString.trim().replace(/\]\s*\[/g, '],[');
//     // 2. Оборачиваем всё в один большой массив
//     return `[${withCommas}]`;
//   };

//   try {
//     // Читаем файлы как обычный текст
//     const filedDataRaw = fs.readFileSync(filedDataPath, 'utf8');
//     const cleanDataRaw = fs.readFileSync(cleanDataPath, 'utf8');
    
//     // "Чиним" текстовое содержимое
//     const fixedFiledJson = fixMultiJsonString(filedDataRaw);
//     const fixedCleanJson = fixMultiJsonString(cleanDataRaw);
    
//     // Парсим уже исправленные строки
//     const filedData = JSON.parse(fixedFiledJson);
//     const cleanData = JSON.parse(fixedCleanJson);
    
//     // Отправляем успешный ответ
//     res.json({
//       success: true,
//       filedData: filedData,
//       cleanData: cleanData
//     });

//   } catch (error) {
//     logger.error(`Ошибка при чтении или парсинге файлов отчетов: ${error.message}`);
//     res.status(500).json({ 
//       success: false,
//       error: 'Ошибка обработки файлов данных на сервере.' 
//     });
//   }
// });

// Книга ситуаций, вкладка История
app.get('/api/wagons/history', async (req, res) => {
  // Получаем оба возможных параметра из строки запроса
  const { time, latest } = req.query;

  try {
    // Сценарий 1: Запрос конкретного состояния по времени
    if (time) {
      const requestedDate = new Date(time);
      const now = new Date();
      const earliestDate = new Date('2025-01-01'); // Та же дата, что и на фронте

      // Проверка 1: Является ли дата валидной вообще?
      if (isNaN(requestedDate.getTime())) {
        return res.status(400).json({ error: 'Некорректный формат даты.' });
      }
      // Проверка 2: Не из будущего ли дата?
      if (requestedDate > now) {
        return res.status(400).json({ error: 'Запрос времени из будущего невозможен.' });
      }
      // Проверка 3: Не слишком ли старая дата?
      if (requestedDate < earliestDate) {
        return res.status(400).json({ error: 'Запрос для слишком далекого прошлого невозможен.' });
      }

      // Если все проверки пройдены, продолжаем выполнение
      const result = await getHistoricalWagons(time);
      
      if (!result) {
        return res.json({ wagons: [], message: 'На указанное время данных не найдено.' });
      }

      // Если данные найдены, возвращаем их вместе с мета-информацией
      return res.json({
        wagons: result.wagons,
        message: `Загружено состояние, ближайшее к ${new Date(result.timestamp).toLocaleString()}`,
        _sync: new Date(result.timestamp).getTime()
      });
    }

    // --- Сценарий 2: Запрос списка последних N сохранений ---
    if (latest !== undefined) { 
      // Вызываем функцию, передавая ей значение параметра 'latest'
      const historyPoints = await getLatestHistoryPoints(latest);
      
      // Возвращаем массив точек истории
      return res.json({ historyPoints });
    }
    
    // --- Если не подошел ни один сценарий ---
    // Это значит, что клиент обратился к эндпоинту без обязательных параметров.
    return res.status(400).json({ error: 'Необходимо указать параметр "time" или "latest".' });

  } catch (error) {
    logger.error(`Ошибка в эндпоинте /history: ${error.message}`);
    
    // Специально обрабатываем ошибку валидации, если 'latest' не является числом
    if (error.message.includes('должен быть положительным числом')) {
      return res.status(400).json({ error: error.message });
    }
    
    // Для всех других непредвиденных ошибок возвращаем 500
    res.status(500).json({ error: 'Внутренняя ошибка сервера при обработке запроса истории' });
  }
});

/**
 * Эндпоинт-прокси для получения данных о поданных вагонах с внешнего сервиса.
 * Это решает проблемы с CORS, так как запрос делает сервер, а не браузер.
 */
app.get('/api/wagons/arrival-asu', async (req, res) => {
  try {
    // URL внешнего API
    const externalApiUrl = 'http://109.71.242.169:50060/db/vector/filed/nmtp';
    
    logger.info(`Прокси-запрос на ${externalApiUrl}`);

    // Делаем GET-запрос к внешнему API
    const response = await axios.get(externalApiUrl, {
      timeout: 10000 // Установим таймаут в 10 секунд на всякий случай
    });

    // Если запрос успешен, отправляем полученные данные клиенту
    res.json(response.data);

  } catch (error) {
    // Если произошла ошибка при запросе к внешнему API
    logger.error(`Ошибка при запросе к внешнему API (/arrival-asu): ${error.message}`);
    
    // Отправляем клиенту ошибку сервера
    res.status(502).json({ 
      error: 'Bad Gateway',
      message: 'Не удалось получить данные о прибытии с внешнего источника.' 
    });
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