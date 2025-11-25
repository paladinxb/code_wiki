const winston = require('winston');
const path = require('path');
const fs = require('fs');

// 1. Создаем единый объект конфигурации
const config = {
  logging: {
    logDir: path.join(__dirname, '..', 'logs'), // папка logs в корне проекта
    logLevel: 'info',
    timestampFormat: 'YYYY-MM-DD HH:mm:ss'
  }
};

// 2. Извлекаем путь к директории логов
const logDir = config.logging.logDir;

// Создаем директорию для логов, если ее нет
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

// 3. --- Форматирование ---
const logFormat = winston.format.combine(
  winston.format.timestamp({ format: config.logging.timestampFormat }),
  winston.format.printf(info => `${info.timestamp} [${info.level.toUpperCase()}]: ${info.message}`)
);

const createLogger = (scriptName) => {
  if (!scriptName) {
    throw new Error('Необходимо указать имя скрипта для логгера.');
  }

  return winston.createLogger({
    level: config.logging.logLevel,
    format: logFormat,
    transports: [
      // Консольный вывод
      new winston.transports.Console({
        format: winston.format.combine(
          winston.format.colorize(),
          logFormat
        )
      }),
      
      // Запись в файл (без ротации)
      new winston.transports.File({
        filename: path.join(logDir, `${scriptName}.log`),
      })
    ]
  });
};

module.exports = { createLogger };