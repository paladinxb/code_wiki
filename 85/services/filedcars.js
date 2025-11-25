const path = require('path');
const fs = require('fs');
const axios = require('axios');

//Асинхронно запрашивает данные о поданных вагонах с SOAP-сервера и атомарно сохраняет их в файл.
async function fetchAndSaveFiledCars(endpoint, outputPath, logger) {
    logger.info(`[Service] Запрос данных о поданных вагонах с: ${endpoint}`);

    // 1. Получение данных от сервера-источника
    let responseData;
    try {
        const response = await axios.get(endpoint, {
            responseType: 'text', // Важно: запрашиваем как обычный текст
            timeout: 30000
        });

        logger.info(`[Service] Ответ от SOAP сервера получен. Статус: ${response.status}`);
        responseData = response.data;

        if (!responseData) {
            //logger.warn('[Service] Сервер-источник вернул пустой ответ.');
            throw new Error('Сервер-источник вернул пустой ответ');
        }
    } catch (error) {
        let errorMessage = `Ошибка при запросе к SOAP-серверу: ${error.message}`;
        if (error.request) {
            errorMessage = `Не удалось подключиться к SOAP-серверу по адресу: ${endpoint}`;
        }
        // Пробрасываем ошибку с более понятным сообщением
        throw new Error(errorMessage);
    }

    // 2. Атомарное сохранение данных в файл
    try {
        const outputDir = path.dirname(outputPath);
        const tempFilePath = `${outputPath}.tmp`;

        // Убедимся, что директория для сохранения существует
        fs.mkdirSync(outputDir, { recursive: true });

        // Записываем полученный текст во временный файл
        fs.writeFileSync(tempFilePath, responseData, { encoding: 'utf-8' });

        // Атомарно переименовываем временный файл в основной
        fs.renameSync(tempFilePath, outputPath);

        logger.info(`[Service] Данные успешно и атомарно сохранены в: ${outputPath}`);
    } catch (fileError) {
        throw new Error(`Ошибка при сохранении файла: ${fileError.message}`);
    }

    // 3. Возвращаем полученные данные для отправки клиенту
    return responseData;
}

// Экспортируем функцию для использования в других модулях
module.exports = {
    fetchAndSaveFiledCars
};