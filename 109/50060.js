const express = require('express');
const cors = require('cors');
const axios = require('axios');
const winston = require('winston');
const iconv = require('iconv-lite');
const path = require('path');
const fs = require('fs');
const { createProxyMiddleware } = require('http-proxy-middleware');

const app = express();
const PORT = 50060;
const SOAP_SERVER = 'http://109.71.242.169:50070'; // Сервер на том же облаке, но на порту 50070 для работы с SOAP запросами
const DB_SERVER = 'http://109.71.242.169:50080'; // Сервер на том же облаке, но на порту 50080 для обработки api базы данных

// CORS для локальной разработки и облака
app.use(cors({
  origin: ['http://localhost:4300', 'http://109.71.242.169:50055'],
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-API-Key'],
  credentials: true
}));

// Создаем папку logs, если ее нет
const logDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir);
}

// Формат логов с timestamp
const logFormat = winston.format.combine(
  winston.format.timestamp({
    format: 'YYYY-MM-DD HH:mm:ss'
  }),
  winston.format.printf(info => {
    return `${info.timestamp} ${info.level}: ${info.message}`;
  })
);

// Логирование
const logger = winston.createLogger({
  level: 'info',
  format: logFormat,
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        logFormat
      )
    }),
    new winston.transports.File({
      filename: path.join(logDir, '50060.log'),
      format: logFormat
    })
  ]
});

// Проксирование всех запросов /soap/*
app.use(
  '/soap',
  createProxyMiddleware({
    target: SOAP_SERVER,
    changeOrigin: true,
    pathRewrite: {
      '^/soap': '/soap' // Сохраняет путь /soap/*
    },
    proxyTimeout: 60000, // 60 секунд
    timeout: 60000,
    onError: (err, req, res) => {
      logger.error(`Ошибка проксирования на ${SOAP_SERVER}: ${err.message}`);
      res.status(502).json({ error: 'Ошибка проксирования', details: err.message });
    },
    onProxyReq: (proxyReq, req, res) => {
      logger.info(`Проксирование запроса: ${req.method} ${req.url} -> ${SOAP_SERVER}`);
    }
  })
);

// Проксирование всех запросов /db/*
app.use(
  '/db',
  createProxyMiddleware({
    target: DB_SERVER,
    changeOrigin: true,
    pathRewrite: {
      '^/db': '/db' // Сохраняет путь /db/*
    },
    onError: (err, req, res) => {
      logger.error(`Ошибка проксирования на ${DB_SERVER}: ${err.message}`);
      res.status(502).json({ error: 'Ошибка проксирования', details: err.message });
    },
    onProxyReq: (proxyReq, req, res) => {
      logger.info(`Проксирование запроса: ${req.method} ${req.url} -> ${DB_SERVER}`);
    }
  })
);

//обработка GET api/logs
app.get('/api/logs', (req, res) => {
  const since = req.query.since || '5 minutes ago';
  // Фильтрация логов по времени
  const logs = fs.readFileSync('/home/esat/logs/50060.log', 'utf-8')
    .split('\n')
    .filter(line => new Date(line.substring(0, 19)) > new Date(Date.now() - 300000));
  
  res.json({
    status: 'success',
    logs: logs
  });
});

app.listen(PORT, '0.0.0.0', () => {
  logger.info(`Сервер 50060 запущен. CORS разрешен для localhost:4300`);
});
