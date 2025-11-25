const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { createLogger } = require('./logger');
const logger = createLogger('weather_rich'); 

const CITIES_FILE_PATH = path.join(__dirname, 'cities.json');
const OUTPUT_DIR = path.join(__dirname, 'weather_data');
const OUTPUT_FILE_PATH = path.join(OUTPUT_DIR, 'weather_rich_result.json');
const API_REQUEST_DELAY_MS = 1000; 

const getWeatherUrl = (latitude, longitude) => {

    //return `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,precipitation,wind_speed_10m,wind_direction_10m,pressure_msl,wave_height,freezing_level_height`;
    return `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true&hourly=temperature_2m,precipitation,wind_speed_10m,snowfall,freezing_level_height`;
};

async function run() {
    logger.info(`Запуск генератора "rich" данных о погоде...`);

    // Проверка наличия файла с городами
    if (!fs.existsSync(CITIES_FILE_PATH)) {
        logger.error(`Критическая ошибка: Файл с городами не найден: ${CITIES_FILE_PATH}`);
        return;
    }

    // Создаем директорию для результатов, если она не существует
    if (!fs.existsSync(OUTPUT_DIR)) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
        logger.info(`Создана директория для результатов: ${OUTPUT_DIR}`);
    }
    
    const cities = JSON.parse(fs.readFileSync(CITIES_FILE_PATH, 'utf8'));
    logger.info(`Найдено ${cities.length} городов для обработки.`);

    const cleanWeatherData = []; // Массив для сбора чистых, отфильтрованных данных

    try {
        for (const cityInfo of cities) {
            const { city, latitude, longitude } = cityInfo;
            try {
                const apiUrl = getWeatherUrl(latitude, longitude);
                const response = await axios.get(apiUrl);
                const rawData = response.data; // Получаем сырой JSON

                const cleanRecord = {
                    city: city,
                    latitude: rawData.latitude,
                    longitude: rawData.longitude,
                    temperature: rawData.current_weather?.temperature ?? null,
                    windspeed: rawData.current_weather?.windspeed ?? null,
                    precipitation: rawData.hourly?.precipitation?.[0] ?? null
                };
                
                cleanWeatherData.push(cleanRecord); // Добавляем в массив чистый объект
                
            } catch (error) {
                logger.error(`Ошибка при получении или обработке погоды для "${city}":`, error.message);
            }
            // Пауза, чтобы не перегружать API
            await new Promise(resolve => setTimeout(resolve, API_REQUEST_DELAY_MS));
        }

        if (cleanWeatherData.length > 0) {
            // Преобразуем массив в красивую JSON-строку и сохраняем
            fs.writeFileSync(OUTPUT_FILE_PATH, JSON.stringify(cleanWeatherData, null, 2), 'utf8');
            logger.info(`Результат из ${cleanWeatherData.length} записей успешно сохранен в файл: ${OUTPUT_FILE_PATH}`);
        } else {
            logger.warn('Не удалось собрать ни одной записи о погоде. Файл не был создан/обновлен.');
        }

    } catch (error) {
        logger.error('Произошла критическая ошибка в процессе выполнения:', error.message);
    } finally {
        logger.info(`Работа генератора "rich" данных завершена.`);
    }
}

run();