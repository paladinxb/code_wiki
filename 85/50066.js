// 50066.js

const express = require('express');
const multer = require('multer');
const { handlePirs1 } = require('./function/pirs1/pirs1'); 
const { handleCam72 } = require('./function/72/72');
const { handleCam73 } = require('./function/73/73');
const { handleCam74 } = require('./function/74/74');
const { handleCam75 } = require('./function/75/75');
const { handleCam76 } = require('./function/76/76');
const { createLogger } = require('./services/logger');

const app = express();
const PORT = 50066;
const logger = createLogger('imgserv'); 

// Настройка multer (остается без изменений)
const storage = multer.memoryStorage();
const upload = multer({ storage });

// Роутинг (все роуты, кроме /cam74, остаются без изменений)
app.post('/api/img/pirs1', upload.fields([
    { name: 'image', maxCount: 1 }, 
    { name: 'metadata', maxCount: 1 }
]), (req, res) => {
  const sourceIp = req.get('X-Real-IP') || req.ip;
  logger.info(`Источник: ${sourceIp} | Запрос принят и направлен на маршрут /api/img/pirs1`);
  handlePirs1(req, res);
});

app.post('/api/img/cam72', upload.fields([
    { name: 'image', maxCount: 1 }, 
    { name: 'metadata', maxCount: 1 }
]), (req, res) => {
  const sourceIp = req.get('X-Real-IP') || req.ip;
  logger.info(`Источник: ${sourceIp} | Запрос принят и направлен на маршрут /api/img/cam72`);
  handleCam72(req, res);
});

app.post('/api/img/cam73', upload.fields([
    { name: 'image', maxCount: 1 }, 
    { name: 'metadata', maxCount: 1 }
]), (req, res) => {
  const sourceIp = req.get('X-Real-IP') || req.ip;
  logger.info(`Источник: ${sourceIp} | Запрос принят и направлен на маршрут /api/img/cam73`);
  handleCam73(req, res);
});

app.post('/api/img/cam74', upload.fields([
    { name: 'image', maxCount: 1 }, 
    { name: 'metadata', maxCount: 1 }
]), (req, res) => {
  const sourceIp = req.get('X-Real-IP') || req.ip;
  logger.info(`Источник: ${sourceIp} | Запрос принят и направлен на маршрут /api/img/cam74`);
  handleCam74(req, res);
});

app.post('/api/img/cam75', upload.fields([
    { name: 'image', maxCount: 1 }, 
    { name: 'metadata', maxCount: 1 }
]), (req, res) => {
  const sourceIp = req.get('X-Real-IP') || req.ip;
  logger.info(`Источник: ${sourceIp} | Запрос принят и направлен на маршрут /api/img/cam74`);
  handleCam75(req, res);
});

app.post('/api/img/cam76', upload.fields([{ name: 'metadata', maxCount: 1 }]), (req, res) => {
  const sourceIp = req.get('X-Real-IP') || req.ip;
  logger.info(`Источник: ${sourceIp} | Запрос принят и направлен на маршрут /api/img/cam76`);
  handleCam76(req, res);
});


app.listen(PORT, () => logger.info(`Сервер запущен на порту ${PORT}`));