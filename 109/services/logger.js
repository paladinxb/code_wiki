const winston = require('winston');
const path = require('path');
const fs = require('fs');
const config = require('../config/config');

// --- Инициализация ---
const logDir = config.logging.logDir;

// Создаем директорию для логов, если ее нет
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

// --- Форматирование ---
// Общий формат для всех транспортов
const logFormat = winston.format.combine(
  winston.format.timestamp({ format: config.logging.timestampFormat }),
  winston.format.printf(info => `${info.timestamp} [${info.level.toUpperCase()}]: ${info.message}`)
);

const createLogger = (logPrefix) => {
  // Определяем полный путь к единственному файлу лога
  const logFile = path.join(logDir, `${logPrefix}.log`);

  return winston.createLogger({
    level: config.logging.logLevel,
    format: logFormat,

    transports: [
      // Транспорт для удобного вывода в консоль
      new winston.transports.Console({
        format: winston.format.combine(
          winston.format.colorize(),
          logFormat
        )
      }),

      new winston.transports.File({
        filename: logFile
      })
    ]
  });
};

module.exports = { createLogger };