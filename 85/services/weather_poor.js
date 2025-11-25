const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { createLogger } = require('./logger'); // Предполагается, что у вас есть этот файл
const logger = createLogger('weather_poor'); 

// --- 1. Настройки ---
const CITIES_FILE_PATH = path.join(__dirname, 'cities.json');
const OUTPUT_DIR = path.join(__dirname, 'weather_data');
const OUTPUT_FILE_PATH = path.join(OUTPUT_DIR, 'weather_poor_result.json');
const API_REQUEST_DELAY_MS = 1000; // Пауза между запросами

// Получаем API-ключ из переменных окружения. ЭТО ВАЖНО!
const API_KEY = "be29af075365b513f7595e459591e27b";

/**
 * Генерирует URL для запроса к API OpenWeatherMap.
 * @param {number} latitude - Широта
 * @param {number} longitude - Долгота
 * @param {string} apiKey - Ваш API ключ
 * @returns {string} - Готовый URL для запроса
 */
const getWeatherUrl = (latitude, longitude, apiKey) => {
    // units=metric - для получения градусов в Цельсиях и скорости ветра в м/с
    return `https://api.openweathermap.org/data/2.5/weather?lat=${latitude}&lon=${longitude}&appid=${apiKey}&units=metric`;
};

async function run() {
    logger.info(`Запуск генератора данных о погоде через OpenWeatherMap...`);

    // --- 2. Проверки перед запуском ---

    // Ключевая проверка: есть ли API ключ?
    if (!API_KEY) {
        logger.error(`Критическая ошибка: Переменная окружения OPENWEATHERMAP_API_KEY не установлена.`);
        logger.info(`Инструкция: Перед запуском выполните команду 'export OPENWEATHERMAP_API_KEY="ваш_ключ"'`);
        return;
    }

    if (!fs.existsSync(CITIES_FILE_PATH)) {
        logger.error(`Критическая ошибка: Файл с городами не найден: ${CITIES_FILE_PATH}`);
        return;
    }

    if (!fs.existsSync(OUTPUT_DIR)) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        logger.info(`Создана директория для результатов: ${OUTPUT_DIR}`);
    }
    
    // --- 3. Основная логика ---

    const cities = JSON.parse(fs.readFileSync(CITIES_FILE_PATH, 'utf8'));
    logger.info(`Найдено ${cities.length} городов для обработки.`);

    const cleanWeatherData = [];

    try {
        for (const cityInfo of cities) {
            const { city, latitude, longitude } = cityInfo;
            try {
                const apiUrl = getWeatherUrl(latitude, longitude, API_KEY);
                const response = await axios.get(apiUrl);
                const rawData = response.data;

                // Обработка осадков: OpenWeatherMap возвращает объем за последний час ('1h')
                // и только если осадки есть. Если объекта 'rain' или 'snow' нет, значит их 0.
                const precipitation = (rawData.rain?.['1h'] || 0) + (rawData.snow?.['1h'] || 0);

                const cleanRecord = {
                    city: city,
                    latitude: rawData.coord?.lat ?? null,
                    longitude: rawData.coord?.lon ?? null,
                    temperature: rawData.main?.temp ?? null,
                    windspeed: rawData.wind?.speed ?? null, // в метрах/секунду
                    precipitation: precipitation, // в мм за последний час
                };
                
                cleanWeatherData.push(cleanRecord);
                
            } catch (error) {
                // Если ошибка связана с API (например, неверный ключ или превышен лимит)
                if (error.response) {
                    logger.error(`Ошибка API для "${city}": [${error.response.status}] ${error.response.data.message}`);
                } else {
                    logger.error(`Ошибка при получении или обработке погоды для "${city}":`, error.message);
                }
            }
            // Пауза, чтобы не перегружать API
            await new Promise(resolve => setTimeout(resolve, API_REQUEST_DELAY_MS));
        }

        // --- 4. Сохранение результата ---

        if (cleanWeatherData.length > 0) {
            fs.writeFileSync(OUTPUT_FILE_PATH, JSON.stringify(cleanWeatherData, null, 2), 'utf8');
            logger.info(`Результат из ${cleanWeatherData.length} записей успешно сохранен в файл: ${OUTPUT_FILE_PATH}`);
        } else {
            logger.warn('Не удалось собрать ни одной записи о погоде. Файл не был создан/обновлен.');
        }

    } catch (error) {
        logger.error('Произошла критическая ошибка в процессе выполнения:', error.message);
    } finally {
        logger.info(`Работа генератора данных OpenWeatherMap завершена.`);
    }
}

run();