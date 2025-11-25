const fs = require('fs');
const path = require('path');
const axios = require('axios');
const cron = require('node-cron');
const winston = require('winston');

// Конфигурация
const INPUT_FILE = '/home/esat/services/new_invoice_result.json';
const SERVER_URL = 'http://109.71.242.169:50060/soap/invoice/idsearch';
const CHECK_HOURS_BACK = 4; // Проверять записи за последние N часов
const OUTPUT_DIR = '/home/esat/services/invoice_storage'; // Директория для сохранения обработанных накладных

// Настройка логгирования
const logDir = '/home/esat/logs';
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

// Создаем директорию для сохранения обработанных накладных, если ее нет
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.printf(info => `${info.timestamp} ${info.level}: ${info.message}`)
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(info => `${info.timestamp} ${info.level}: ${info.message}`)
      )
    }),
    new winston.transports.File({ 
      filename: path.join(logDir, 'soap_invoice.log'),
      maxsize: 10485760, // 10MB
      maxFiles: 5,
      tailable: true
    })
  ]
});

// Функция для сохранения ответа сервера
async function saveResponse(invoiceID, responseData) {
  const filename = path.join(OUTPUT_DIR, `${invoiceID}.json`);
  fs.writeFileSync(filename, JSON.stringify(responseData, null, 2));
  logger.info(`Ответ сохранен в файл: ${filename}`);
}

// Функция для чтения и обработки JSON файла
async function processInvoices() {
    try {
        logger.info(`Начало обработки файла ${INPUT_FILE}`);
        
        // Чтение файла
        const rawData = fs.readFileSync(INPUT_FILE);
        const data = JSON.parse(rawData);
        
        // Получаем текущее время и время N часов назад
        const now = new Date();
        const timeThreshold = new Date(now.getTime() - CHECK_HOURS_BACK * 60 * 60 * 1000);

        // Собираем все накладные со статусом 35 или 31 за указанный период
        const invoicesToProcess = [];
        
        for (const record of data) {
            const recordDate = new Date(record.timestamp);
            if (recordDate < timeThreshold) continue;
            
            if (record.response?.results) {
                for (const result of record.response.results) {
                    if (result.invoices) {
                        for (const invoice of result.invoices) {
                            if (invoice.invoiceStateID === "35" || invoice.invoiceStateID === "31") {
                                invoicesToProcess.push(invoice);
                            }
                        }
                    }
                }
            }
        }

        if (invoicesToProcess.length === 0) {
            logger.info(`Нет накладных со статусом "35" или "31" за последние ${CHECK_HOURS_BACK} часов`);
            return;
        }

        logger.info(`Найдено ${invoicesToProcess.length} накладных для обработки`);

        // Обработка каждой накладной
        for (const invoice of invoicesToProcess) {
            const requestData = { invoice_id: invoice.invoiceID };
            
            logger.info(`Отправка запроса для invoice_id: ${invoice.invoiceID} (статус: ${invoice.invoiceStateID})`);

            try {
                const response = await axios.post(SERVER_URL, requestData, {
                    headers: { 'Content-Type': 'application/json' }
                });
                logger.info(`Ответ получен для ${invoice.invoiceID}: ${response.status}`);
                
                // Сохраняем ответ с именем файла = ID накладной
                await saveResponse(invoice.invoiceID, response.data);
            } catch (error) {
                logger.error(`Ошибка при отправке накладной ${invoice.invoiceID}: ${error.message}`);
                if (error.response) {
                    logger.error(`Детали ошибки: ${JSON.stringify(error.response.data)}`);
                    // Сохраняем ошибку с именем файла = ID накладной
                    await saveResponse(invoice.invoiceID, error.response.data);
                }
            }
        }

        logger.info('Обработка завершена');

    } catch (error) {
        logger.error(`Ошибка при обработке файла: ${error.message}`);
    }
}

// Настройка cron-задачи (каждый час в 13 минут)
cron.schedule('30 12 * * * *', () => {
    logger.info('Запуск по расписанию');
    processInvoices();
});

// Первый запуск при старте скрипта
logger.info('Скрипт запущен. Ожидание выполнения по расписанию...');
processInvoices();