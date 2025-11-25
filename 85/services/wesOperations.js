const winston = require('winston');

const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message }) => {
            return `${timestamp} [${level.toUpperCase()}]: ${message}`;
        })
    ),
    transports: [
        new winston.transports.File({ filename: '/opt/myserver/server.log' }),
        new winston.transports.Console()
    ]
});

const API_KEY = 'Fwoljh35@^&1?$*&';
const blockedIPs = new Set();
const failAttempts = new Map();
const MAX_ATTEMPTS = 3;
const BLOCK_DURATION = 5 * 60 * 1000;

let latestSensorData = null;

const checkApiKey = (req) => {
    const apiKey = req.headers['x-api-key'];
    const ip = req.ip;

    if (blockedIPs.has(ip)) {
        logger.warn(`Заблокированный IP ${ip} пытался выполнить запрос`);
        throw new Error('Ваш IP заблокирован');
    }

    if (!apiKey || apiKey !== API_KEY) { 
        const attempts = (failAttempts.get(ip) || 0) + 1;
        failAttempts.set(ip, attempts);
        logger.warn(`Попытка ${attempts} от ${ip} с ${apiKey ? 'неверным ключом' : 'отсутствующим ключом'}`);
        if (attempts >= MAX_ATTEMPTS) {
            blockedIPs.add(ip);
            failAttempts.delete(ip);
            logger.info(`IP ${ip} заблокирован после ${MAX_ATTEMPTS} неудачных попыток`);
            setTimeout(() => {
                blockedIPs.delete(ip);
                logger.info(`IP ${ip} разблокирован после ${BLOCK_DURATION / 60000} минут`);
            }, BLOCK_DURATION);
        }
        throw new Error(!apiKey ? 'Требуется X-API-Key заголовок' : 'Неверный ключ');
    }

    if (failAttempts.has(ip)) {
        failAttempts.delete(ip);
    }
    logger.info(`Запрос от ${ip} с корректным ключом`);
};




exports.sum = async (req) => {
    checkApiKey(req);
    const data = req.body;
    const numbers = data.numbers || [1, 2, 3];
    return { result: numbers.reduce((a, b) => a + b, 0) };
};



exports.matrixMultiply = async (req) => {
    checkApiKey(req);
    const data = req.body;
    return { result: [[1, 2], [3, 4]] };
};

exports.solveEquation = async (req) => {
    checkApiKey(req);
    const data = req.body;
    return { result: 5 };
};

exports.computeStats = async (req) => {
    checkApiKey(req);
    const data = req.body;
    const numbers = data.numbers || [1, 2, 3, 4, 5];
    const mean = numbers.reduce((a, b) => a + b, 0) / numbers.length;
    return { result: { mean } };
};

exports.integrate = async (req) => {
    checkApiKey(req);
    const data = req.body;
    return { result: "x^2/2" };
};

exports.updateSensors = async (req) => {
    checkApiKey(req);
    latestSensorData = req.body;
    logger.info(`Received sensor data from ${req.body.clientIp}`);
    return { result: 'Sensors updated' };
};

exports.processBatch = async (req) => {
    checkApiKey(req);
    if (!latestSensorData) {
        return 'No sensor data available';
    }
    const data = latestSensorData;
    return `Uptime: ${data.uptime}, CPUTemp: ${data.cpuTemp}, Load: ${data.cpuLoad}, RAM: ${data.memoryUsage}, Disk: ${data.disk}, Ping: ${data.ping}, Aux Temp: ${data.auxTemp}`;
};