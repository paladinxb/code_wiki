// services/per-dash.js

const fs = require('fs').promises;

// --- НАША СОБСТВЕННАЯ РЕАЛИЗАЦИЯ БЛОКИРОВКИ (МЬЮТЕКСА) ---
let isLocked = false;
const queue = [];

/**
 * Обертка, которая гарантирует эксклюзивное выполнение асинхронной функции.
 * Все вызовы будут выстраиваться в очередь и выполняться строго последовательно.
 * @param {Function} asyncFn - Асинхронная функция, которую нужно выполнить эксклюзивно.
 */
function runExclusive(asyncFn) {
    return new Promise((resolve, reject) => {
        // Добавляем функцию в очередь
        queue.push({ asyncFn, resolve, reject });
        // Запускаем обработчик очереди, если он еще не запущен
        processQueue();
    });
}

async function processQueue() {
    // Если файл уже заблокирован или очередь пуста, ничего не делаем
    if (isLocked || queue.length === 0) {
        return;
    }

    // Блокируем
    isLocked = true;
    
    // Берем первую задачу из очереди
    const { asyncFn, resolve, reject } = queue.shift();

    try {
        // Выполняем асинхронную задачу
        const result = await asyncFn();
        // Возвращаем результат через промис
        resolve(result);
    } catch (error) {
        // В случае ошибки возвращаем ее
        reject(error);
    } finally {
        // Снимаем блокировку ВНЕ ЗАВИСИМОСТИ от результата
        isLocked = false;
        // Сразу же пытаемся обработать следующую задачу в очереди
        processQueue();
    }
}
// --- КОНЕЦ РЕАЛИЗАЦИИ БЛОКИРОВКИ ---


/**
 * Читает и возвращает все поезда из файла состояния.
 * ВАЖНО: Эта функция не блокируется, т.к. должна вызываться внутри runExclusive.
 */
async function getTrainsList(stateFilePath) {
    try {
        await fs.access(stateFilePath);
        const data = await fs.readFile(stateFilePath, 'utf-8');
        return data.trim() ? JSON.parse(data) : [];
    } catch (error) {
        if (error.code === 'ENOENT') {
            return [];
        }
        // Чтобы не падать, если JSON битый, логируем и возвращаем пустой массив
        console.error(`Ошибка чтения или парсинга файла ${stateFilePath}:`, error);
        return [];
    }
}

/**
 * Перезаписывает файл состояния. Безопасная версия с блокировкой.
 * @param {Array} trains - Полный массив поездов для сохранения.
 * @param {string} stateFilePath - Путь к файлу состояния.
 */
async function saveTrainsList(trains, stateFilePath) {
    return runExclusive(async () => {
        await fs.writeFile(stateFilePath, JSON.stringify(trains, null, 2), 'utf-8');
    });
}

/**
 * Массово обновляет позиции поездов. Безопасная версия с блокировкой.
 */
async function bulkUpdateTrainPositions(updates, stateFilePath) {
    return runExclusive(async () => {
        let trains = await getTrainsList(stateFilePath);
        let updatedCount = 0;

        const updatesMap = new Map(updates.map(u => [u.index, u]));

        trains.forEach(train => {
            if (updatesMap.has(train.index)) {
                const updateData = updatesMap.get(train.index);
                
                // --- КЛЮЧЕВОЕ ИЗМЕНЕНИЕ ---
                // Object.assign безопасно "накатывает" все поля из updateData
                // на существующий объект train.
                // Если в updateData есть shipId, он запишется.
                // Если есть poz, он перезапишется. И так далее.
                Object.assign(train, updateData);
                
                updatedCount++;
            }
        });

        if (updatedCount > 0) {
            await fs.writeFile(stateFilePath, JSON.stringify(trains, null, 2), 'utf-8');
            console.log(`Массовое обновление: обработано ${updatedCount} поездов.`);
        }
        
        return { trains, updatedCount };
    });
}

/**
 * Находит один поезд по индексу и обновляет его свойства. Безопасная версия с блокировкой.
 */
async function updateTrainProperties(trainIndex, updates, stateFilePath) {
    return runExclusive(async () => {
        let trains = await getTrainsList(stateFilePath);
        const trainToUpdate = trains.find(t => t.index === trainIndex);
        let updated = false;

        if (trainToUpdate) {
            console.log(`Найден поезд ${trainIndex} для обновления свойств.`);
            Object.assign(trainToUpdate, updates);
            updated = true;
            await fs.writeFile(stateFilePath, JSON.stringify(trains, null, 2), 'utf-8');
        } else {
            console.warn(`Поезд с индексом ${trainIndex} не найден для обновления свойств.`);
        }
        
        return { trains, updated };
    });
}

/**
 * Полностью очищает файл состояния. Безопасная версия с блокировкой.
 */
async function clearTrains(stateFilePath) {
    return runExclusive(async () => {
        await fs.writeFile(stateFilePath, JSON.stringify([], null, 2), 'utf-8');
    });
}

// ЭКСПОРТИРУЕМ ВСЕ ФУНКЦИИ
module.exports = {
    getTrainsList, // Оставляем на всякий случай, хотя лучше его не вызывать напрямую
    saveTrainsList,
    bulkUpdateTrainPositions,
    updateTrainProperties,
    clearTrains
};