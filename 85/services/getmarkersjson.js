const path = require('path');
const fs = require('fs');
const axios = require('axios');

// Асинхронно запрашивает данные с удаленного сервера и атомарно сохраняет их в JSON-файл.
async function updateMarkersData(dbUrl, outputPath, logger) {
    logger.info(`Начало обновления данных. Источник: ${dbUrl}`);

    // 1. Получение данных от сервера-источника
    let responseData;
    try {
        const response = await axios.get(dbUrl, { timeout: 10000 });
        if (!response.data || !Array.isArray(response.data)) {
            // Проверяем, что данные не пустые и являются массивом
            throw new Error('Получен пустой или некорректный ответ от сервера-источника.');
        }
        responseData = response.data;
        logger.info(`Данные успешно получены. Количество записей: ${responseData.length}`);
    } catch (error) {
        // Добавляем контекст к ошибке и пробрасываем ее дальше
        if (error.request) {
            throw new Error(`Не удалось подключиться к серверу-источнику по адресу: ${dbUrl}`);
        }
        throw error; // Пробрасываем оригинальную ошибку, если она не связана с запросом
    }

    // 2. Подготовка и сохранение данных
    try {
        const outputDir = path.dirname(outputPath);
        const jsonData = JSON.stringify(responseData, null, 4);

        // Гарантируем, что директория существует
        fs.mkdirSync(outputDir, { recursive: true });

        // Реализация атомарной записи
        const tempFilePath = `${outputPath}.tmp`;

        // Запись во временный файл
        fs.writeFileSync(tempFilePath, jsonData, 'utf8');

        // Атомарное переименование
        fs.renameSync(tempFilePath, outputPath);
        
        logger.info(`Файл успешно: ${outputPath}`);

        return {
            message: 'Данные успешно получены и сохранены.',
            filePath: outputPath,
            recordCount: responseData.length
        };
    } catch (fileError) {
        // Ошибка на этапе работы с файловой системой
        throw new Error(`Ошибка при сохранении файла: ${fileError.message}`);
    }
}

// Экспортируем функцию, чтобы ее можно было использовать в других файлах
module.exports = {
    updateMarkersData
};