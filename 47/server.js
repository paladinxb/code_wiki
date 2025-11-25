const express = require('express');
const path = require('path');
const fs = require('fs');
const morgan = require('morgan');
const axios = require('axios');
const rfs = require('rotating-file-stream'); 

const { executePythonScript } = require('./server_utils/python-exec');
const { executePythonBackground } = require('./server_utils/python-back');
const { handleInvoiceIdSearch } = require('./server_utils/invoice-handler');

const app = express();
const port = 50049;

app.use(express.json());

const logDirectory = path.join('D:', '49', 'logs');
fs.existsSync(logDirectory) || fs.mkdirSync(logDirectory);


const accessLogStream = rfs.createStream('server.log', {
  interval: '1d', // Ротация раз в день
  path: logDirectory,
  maxFiles: 7, // Хранить 7 файлов логов (старые будут удаляться)
});

app.use(morgan('combined', { stream: accessLogStream }));

//МАРШРУТЫ
// Эндопинт по запросу памяток приемосдатчика (ГУ-45) для АТТИС
app.get('/disloc/pps-status-at', (req, res) => {
  const scriptPath = path.join(__dirname, 'pps_status_attis.py');
  executePythonScript(scriptPath, res);
});

// Эндопинт по запросу памяток приемосдатчика (ГУ-45) для НМТП
app.get('/disloc/pps-status-nmtp', (req, res) => {
  const scriptPath = path.join(__dirname, 'pps_status_nmtp.py');
  executePythonScript(scriptPath, res);
});

// Эндопинт по запросу ГУ-2б для АТТИС
app.get('/disloc/gu2-status-at', (req, res) => {
  const scriptPath = path.join(__dirname, 'gu2_status_attis.py');
  executePythonScript(scriptPath, res);
});

// Эндопинт по запросу ГУ-2б для НМТП
app.get('/disloc/gu2-status-nmtp', (req, res) => {
  const scriptPath = path.join(__dirname, 'gu2_status_nmtp.py');
  executePythonScript(scriptPath, res);
});

// Эндпоинт по запросу заготовок на порожние вагоны НМТП
app.get('/disloc/filed-cars-nmtp', (req, res) => {
  const scriptPath = path.join(__dirname, 'etr_zag_nmtp.py');
  executePythonScript(scriptPath, res);
});

// Эндпоинт по запросу заготовок на порожние вагоны АТТИС
app.get('/disloc/filed-cars-at', (req, res) => {
  const scriptPath = path.join(__dirname, 'etr_zag_at.py');
  executePythonScript(scriptPath, res);
});

//Эндпоинт для получения дислокации всех вагонов, идущих в адрес грузополучателя АТТИС ЭТРАН НП
app.get('/disloc/attis', (req, res) => {
  const scriptPath = path.resolve(__dirname, 'etr_disloc_attis.py');
  executePythonScript(scriptPath, res);
});

//Эндпоинт для получения дислокации всех вагонов, идущих в адрес грузополучателя НМТП ЭТРАН НП
app.get('/disloc/nmtp', (req, res) => {
  const scriptPath = path.resolve(__dirname, 'etr_disloc_nmtp.py');
  executePythonScript(scriptPath, res);
});

// Эндпоинт для получения дислокации всех вагонов, идущих в адрес грузополучателя НМТП ГУТ-2 ЕМД ПП
app.get('/disloc/gut_emd', (req, res) => {
  const scriptPath = path.resolve(__dirname, 'etr_disloc_gut_emdpp.py');
  executePythonScript(scriptPath, res); // Функция по умолчанию использует буфер 20МБ
});

// Эндпоинт для получения дислокации всех вагонов, идущих в адрес грузополучателя НМТП УТ-1 ЕМД ПП
app.get('/disloc/ut_emd', (req, res) => {
  const scriptPath = path.resolve(__dirname, 'etr_disloc_ut_emdpp.py');
  executePythonScript(scriptPath, res);
});

// Эндпоинт для получения дислокации всех вагонов, идущих в адрес грузополучателя АТТИС ЕМД ПП
app.get('/disloc/at_emd', (req, res) => {
  const scriptPath = path.resolve(__dirname, 'etr_disloc_at_emdpp.py');
  executePythonScript(scriptPath, res);
});

//Эндпоинт для получения новых накладных каждый час для НМТП 
app.post('/api/soap/invoice-new-nmtp', (req, res) => {
    const pythonScriptPath = 'D:/49/etr_new_inv_nmtp.py';
    executePythonBackground(pythonScriptPath, res);
});

//Эндпоинт для получения новых накладных каждый час для АТТИС
app.post('/api/soap/invoice-new-at', (req, res) => {
    const pythonScriptPath = 'D:/49/etr_new_inv_at.py';
    executePythonBackground(pythonScriptPath, res);
});

//Эндпоинт для поиска по ID накладной (10 цифр) среди накладных Аттис
app.post('/invoice/idsearch', (req, res) => {
    const scriptPath = path.join(__dirname, 'etr_inv_id.py');
    handleInvoiceIdSearch(req, res, scriptPath);
});

//Эндпоинт для поиска по ID накладной (10 цифр) среди накладных НМТП
app.post('/invoice/idsearch-nmtp', (req, res) => {
    const scriptPath = path.join(__dirname, 'etr_inv_id_nmtp.py');
    handleInvoiceIdSearch(req, res, scriptPath);
});

//тестовый эндпоинт fastapi не работает если сервер fastapi выключен, для теста, не проверять его.
app.get('/disloc/etr-attis', async (req, res) => {
  try {
    // Просто меняем URL на новый эндпоинт в FastAPI
    const response = await axios.get('http://localhost:8049/disloc/etr-attis');
    res.json(response.data);
  } catch (error) {
    console.error('Ошибка при вызове Python API (/disloc/etr-attis):', error.message);
    res.status(error.response?.status || 500).json({
      status: 'error',
      message: 'Не удалось получить данные от Python-сервиса',
      details: error.response?.data || error.message
    });
  }
});

// Запуск сервера
app.listen(port, '0.0.0.0', () => {
    console.log(`Server running on port ${port}`);
    console.log(`Logs are written to: ${logDirectory}`);
});