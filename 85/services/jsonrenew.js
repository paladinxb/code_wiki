const fs = require('fs');
const path = require('path');

// Конфигурация
const INPUT_FILE = 'wagons.json'; // исходный файл
const OUTPUT_FILE = 'wagons_new.json'; // новый файл
const BACKUP_FILE = 'wagons_old.json'; // резервная копия старого файла

// Функция для генерации текущего timestamp
function getCurrentTimestamp() {
    return Date.now();
}

// Функция для преобразования данных
function transformWagonsData(data) {
    // Сначала группируем вагоны по put (бывшему poz)
    const wagonsByPut = {};
    
    data.forEach(wagon => {
        const put = wagon.poz;
        if (!wagonsByPut[put]) {
            wagonsByPut[put] = [];
        }
        wagonsByPut[put].push(wagon);
    });
    
    // Затем преобразуем каждый вагон
    return data.map(wagon => {
        const put = wagon.poz;
        const wagonsOnSamePut = wagonsByPut[put] || [];
        const indexOnPut = wagonsOnSamePut.findIndex(w => w.id === wagon.id) + 1;
        
        // Создаем объект с новыми полями
        const transformed = {
            id: wagon.id,
            put: put, // переносим poz в put
            poz_old: wagon.poz, // сохраняем старое значение poz
            poz_act: indexOnPut, // порядковый номер на put
            poz_act_timestamp: wagon._timestamp, // время для poz_act
            poz_plan: 0, // по умолчанию 0
            status: 'active', // по умолчанию 'active'
            // Переносим старые свойства prop1-prop9
            prop1: wagon.prop1,
            prop2: wagon.prop2,
            prop3: wagon.prop3,
            prop4: wagon.prop4,
            prop5: wagon.prop5,
            prop6: wagon.prop6,
            prop7: wagon.prop7,
            prop8: wagon.prop8,
            prop9: wagon.prop9,
            // Добавляем новые свойства prop10-prop14
            prop10: 0,
            prop11: 0,
            prop12: 0,
            prop13: 0,
            prop14: 0,
            // Добавляем timestamp для каждого prop
            prop1_timestamp: wagon._timestamp,
            prop2_timestamp: wagon._timestamp,
            prop3_timestamp: wagon._timestamp,
            prop4_timestamp: wagon._timestamp,
            prop5_timestamp: wagon._timestamp,
            prop6_timestamp: wagon._timestamp,
            prop7_timestamp: wagon._timestamp,
            prop8_timestamp: wagon._timestamp,
            prop9_timestamp: wagon._timestamp,
            prop10_timestamp: getCurrentTimestamp(),
            prop11_timestamp: getCurrentTimestamp(),
            prop12_timestamp: getCurrentTimestamp(),
            prop13_timestamp: getCurrentTimestamp(),
            prop14_timestamp: getCurrentTimestamp(),
            // Сохраняем оригинальный timestamp
            _timestamp: wagon._timestamp
        };
        
        return transformed;
    });
}

// Основная функция
function main() {
    try {
        // Чтение исходного файла
        const inputPath = path.join(__dirname, INPUT_FILE);
        const data = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
        
        // Преобразование данных
        const transformedData = transformWagonsData(data);
        
        // Создание резервной копии
        const backupPath = path.join(__dirname, BACKUP_FILE);
        fs.writeFileSync(backupPath, JSON.stringify(data, null, 2));
        console.log(`Резервная копия сохранена в ${BACKUP_FILE}`);
        
        // Сохранение нового файла
        const outputPath = path.join(__dirname, OUTPUT_FILE);
        fs.writeFileSync(outputPath, JSON.stringify(transformedData, null, 2));
        console.log(`Новые данные сохранены в ${OUTPUT_FILE}`);
        
        console.log('Конвертация завершена успешно!');
    } catch (error) {
        console.error('Ошибка при конвертации:', error);
        process.exit(1);
    }
}

// Запуск
main();