const fs = require('fs');
const path = require('path');
const lockfile = require('proper-lockfile');
const { createLogger } = require('./logger');
const iconv = require('iconv-lite'); // <-- 1. ДОБАВИТЬ ЭТОТ REQUIRE

const logger = createLogger('analytics-json');
const analyticsFilePath = path.join(__dirname, 'analytics_log.json');
const tempFilePath = path.join(__dirname, 'analytics_log.json.tmp');
const stateFullFilePath = '/opt/myserver/services/wagons_state_full.json';

const TRANSITIONS_TO_TRACK = {
    // === Существующие переходы (без изменений) ===
    filed: { to: { prop2: 11 }, label: 'Подали (ПД)' },
    unloaded: { from: { prop2: 1 }, to: { prop2: 2 }, label: 'Выгрузили (ВГ -> ЗП)' },
    cleaned: { from: { prop2: 2 }, to: { prop2: 3 }, label: 'Зачистили (ЗП -> ОВ)' },
    inspected: { from: { prop2: 3 }, to: { prop2: 4 }, label: 'Осмотрели (ОВ -> ПП)' },
    accepted: { from: { prop2: 4 }, to: { prop2: 5 }, label: 'Приняли (ПП -> УП)' },
    removed: { from: { prop2: 5 }, to: { put: 39 }, label: 'Убрали (УП -> Выбывшие)' },

    // --- Ремонт ---
    repaired: { from: { prop2: 9 }, to: { prop2: 4 }, label: 'Ремонт (Р -> ПП)' },
    removed_defective: { from: { prop2: 10 }, to: { put: 39 }, label: 'Уборка неисправного (УР -> Выбывшие)' },

    // --- Погрузка ---
    loaded: { from: { prop2: 6 }, to: { prop2: 7 }, label: 'Погрузка (ПО -> ПГ)' },
    accepted_loaded: { from: { prop2: 7 }, to: { prop2: 8 }, label: 'Приемка груженого (ПГ -> УГ)' },
    removed_loaded: { from: { prop2: 8 }, to: { put: 39 }, label: 'Уборка груженого (УГ -> Выбывшие)' }
};

const PATH_NAMES_MAP = {
    0: 'По направл 73',
    1: 'По направл 71',
    2: 'рампа 10п',
    3: 'рампа 12п',
    4: '71(32)т 2н',
    5: '71(32)т 1н',
    6: '71(32)п 3н',
    7: '71(32)п 2н',
    8: '71(32)п 1н',
    9: 'косая',
    10: '72(31)т 2н',
    11: '72(31)т 1н',
    12: '72(31)п 3н',
    13: '72(31)п 2н',
    14: '72(31)п 1н',
    15: '73(30)т 2н',
    16: '73(30)т 1н',
    17: '73(30)п 3н',
    18: '73(30)п 2н',
    19: '73(30)п 1н',
    20: '74(29)т 12п',
    21: '74(29)т 20п',
    22: 'Прибытие в порт',
    23: '74(29)п 3н',
    24: '74(29)п 2н',
    25: '74(29)п 1н',
    26: '75(28).2т 6п',
    27: '75(28).2т 8п',
    28: '75(28)п 1н',
    29: 'до переезда',
    30: 'по направл тыл',
    31: 'по направл 21',
    32: 'по направл 1н',
    33: '76-78(27-25)т 2н',
    34: '76-78(27-25)т 1н',
    35: '76-78(27-25) 22н',
    36: '76-78(27-25)п 21н',
    37: '76-78(27-25)п 2н',
    38: '76-78(27-25)п 1н',
    39: 'выбывшие',
    40: 'По напр. 30 тыл',
    41: '76-78(27-25)т нов'
};

// --- ФУНКЦИИ ДЛЯ РАБОТЫ С ФАЙЛОМ (без изменений) ---

const getFullWagonStatesForAnalytics = () => {
    try {
        if (!fs.existsSync(stateFullFilePath)) {
            logger.warn(`(Analytics Helper) Файл состояний ${stateFullFilePath} не найден.`);
            return [];
        }
        
        // Просто читаем файл как UTF-8, как и в других частях вашего кода.
        // Убираем buffer и iconv.decode.
        const content = fs.readFileSync(stateFullFilePath, 'utf8');

        const data = JSON.parse(content);
        return Array.isArray(data.wagons) ? data.wagons : [];
    } catch (error) {
        logger.error(`(Analytics Helper) Ошибка чтения файла состояний ${stateFullFilePath}: ${error.message}`);
        return [];
    }
};

function getAnalyticsSummaryTable(selectedDateString = null) {
    const allAnalytics = readAnalyticsFile();
    const actionKeys = Object.keys(TRANSITIONS_TO_TRACK);
    
    let keyForEvening, keyForMorning;

    if (selectedDateString) {
        keyForEvening = selectedDateString;
        const nextDay = new Date(keyForEvening + 'T12:00:00Z');
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);
        keyForMorning = nextDay.toISOString().split('T')[0];
    } else {
        const mskTime = getMoscowTime();
        const analyticalDayStart = new Date(mskTime);
        if (mskTime.getUTCHours() < 18) {
            analyticalDayStart.setUTCDate(analyticalDayStart.getUTCDate() - 1);
        }
        keyForEvening = analyticalDayStart.toISOString().split('T')[0];
        const nextDay = new Date(analyticalDayStart);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);
        keyForMorning = nextDay.toISOString().split('T')[0];
    }
    
    // --- НАЧАЛО ФИНАЛЬНОГО ИСПРАВЛЕНИЯ (ЛОГИКА СБОРКИ ДАННЫХ) ---
    const summary = new Map();
    const intervalsOrder = ['18-21', '21-00', '00-03', '03-06', '06-09', '09-12', '12-15', '15-18'];

    intervalsOrder.forEach(interval => {
        const hourStart = parseInt(interval.split('-')[0], 10);
        const dateKey = (hourStart >= 18) ? keyForEvening : keyForMorning;
        const intervalData = allAnalytics[dateKey]?.[interval];

        if (!intervalData) return; // Пропускаем, если для этого интервала нет данных

        for (const [action, frontsData] of Object.entries(intervalData)) {
            if (!actionKeys.includes(action)) continue;
            for (const [frontName, cargosData] of Object.entries(frontsData)) {
                for (const [cargoName, count] of Object.entries(cargosData)) {
                    const key = `${frontName}|${cargoName}`;
                    if (!summary.has(key)) {
                        const newEntry = { front: frontName, cargo: cargoName };
                        actionKeys.forEach(actKey => { newEntry[actKey] = 0; });
                        summary.set(key, newEntry);
                    }
                    const entry = summary.get(key);
                    entry[action] += count;
                }
            }
        }
    });
    // --- КОНЕЦ ФИНАЛЬНОГО ИСПРАВЛЕНИЯ ---

    const rows = Array.from(summary.values());
    const totals = { remainder: 0 };
    actionKeys.forEach(key => { totals[key] = 0; });
    rows.forEach(row => {
        const filedCount = row.filed || 0;
        const unloadedCount = row.unloaded || 0;
        row.remainder = filedCount - unloadedCount;
        actionKeys.forEach(key => { totals[key] += row[key] || 0; });
        totals.remainder += row.remainder;
    });
    
    return {
        rows: rows.sort((a, b) => a.front.localeCompare(b.front)),
        totals: totals
    };
}

const createCargoLookupMap = () => {
    const wagonsWithState = getFullWagonStatesForAnalytics();
    const cargoMap = new Map();
    for (const wagon of wagonsWithState) {
        if (wagon.wag_number && wagon.grz) {
            cargoMap.set(String(wagon.wag_number).trim(), wagon.grz);
        }
    }
    return cargoMap;
};

const readAnalyticsFile = () => {
    if (!fs.existsSync(analyticsFilePath)) { return {}; }
    const content = fs.readFileSync(analyticsFilePath, 'utf-8');
    return content.trim() ? JSON.parse(content) : {};
};

const writeAnalyticsFile = (data) => {
    const release = lockfile.lockSync(analyticsFilePath);
    try {
        fs.writeFileSync(tempFilePath, JSON.stringify(data, null, 2));
        fs.renameSync(tempFilePath, analyticsFilePath);
    } finally {
        release();
    }
};

// --- НАЧАЛО ГЛАВНЫХ ИСПРАВЛЕНИЙ (ЛОГИКА ВРЕМЕНИ) ---

/**
 * Возвращает текущее время в виде объекта Date, настроенного на московский часовой пояс (UTC+3).
 */
function getMoscowTime() {
    const now = new Date();
    // Получаем текущее время в UTC и добавляем 3 часа
    const mskTime = new Date(now.getTime() + (3 * 60 * 60 * 1000));
    return mskTime;
}

/**
 * Определяет ключ для ЗАПИСИ (календарную дату по МСК) и 3-часовой интервал по МСК.
 */
function getIntervalInfo() {
    const mskTime = getMoscowTime();
    
    // Дата для ключа - это всегда текущая календарная дата в Москве (в формате UTC)
    const dateString = mskTime.toISOString().split('T')[0];
    const hours = mskTime.getUTCHours();

    let intervalLabel;
    if (hours >= 18 && hours < 21) intervalLabel = '18-21';
    else if (hours >= 21) intervalLabel = '21-00';
    else if (hours >= 0 && hours < 3) intervalLabel = '00-03';
    else if (hours >= 3 && hours < 6) intervalLabel = '03-06';
    else if (hours >= 6 && hours < 9) intervalLabel = '06-09';
    else if (hours >= 9 && hours < 12) intervalLabel = '09-12';
    else if (hours >= 12 && hours < 15) intervalLabel = '12-15';
    else if (hours >= 15 && hours < 18) intervalLabel = '15-18';
    else intervalLabel = '18-21';

    return { dateString, intervalLabel };
};

/**
 * Функция записи перехода (без изменений в логике сравнения).
 */
function recordTransition(prevState, newState, front = 'unknown', cargoType) {
    if (!prevState || !newState) return;

    // Защита от дублирования, если состояние не изменилось
    if (newState.put === prevState.put && newState.prop2 === prevState.prop2) {
        return;
    }

    const finalCargoType = cargoType || 'Неизвестный груз';

    for (const [key, transition] of Object.entries(TRANSITIONS_TO_TRACK)) {
        
        let isMatch = false;
        let frontNameToUse = front; // По умолчанию используем frontName, который нам передали

        // --- ПРОВЕРКА ПЕРЕХОДА ---
        
        // 1. Переход по статусу (prop2)
        if (transition.from && transition.to.prop2 !== undefined &&
            prevState.prop2 === transition.from.prop2 &&
            newState.prop2 === transition.to.prop2) {
            isMatch = true;
        }

        // 2. Переход по месту (put)
        else if (transition.from && transition.to.put !== undefined &&
            prevState.prop2 === transition.from.prop2 &&
            newState.put === transition.to.put) {
            isMatch = true;
            
            // === КЛЮЧЕВОЕ ИСПРАВЛЕНИЕ ===
            // Если это переход в "Выбывшие", мы НЕ используем `front` по умолчанию.
            // Мы берем имя ИСХОДНОГО фронта из prevState.
            if (newState.put === 39) { // 39 - это RETIRED_POSITION
                frontNameToUse = PATH_NAMES_MAP[prevState.put] || `unknown_put_${prevState.put}`;
                
                // Если по какой-то причине имя не нашлось, ставим "выбывшие", чтобы не потерять запись
                if (!frontNameToUse || frontNameToUse.includes('unknown')) {
                    frontNameToUse = 'выбывшие';
                }
            }
        }
        
        // 3. Особый случай для "Подачи"
        else if (key === 'filed' && prevState.prop2 !== 11 && newState.prop2 === 11) {
            isMatch = true;
        }

        // --- ЗАПИСЬ В ФАЙЛ, ЕСЛИ НАШЛИ СОВПАДЕНИЕ ---
        if (isMatch) {
            const { dateString, intervalLabel } = getIntervalInfo();
            const analyticsData = readAnalyticsFile();

            if (!analyticsData[dateString]) analyticsData[dateString] = {};
            if (!analyticsData[dateString][intervalLabel]) analyticsData[dateString][intervalLabel] = {};
            if (!analyticsData[dateString][intervalLabel][key]) analyticsData[dateString][intervalLabel][key] = {};
            if (!analyticsData[dateString][intervalLabel][key][frontNameToUse]) analyticsData[dateString][intervalLabel][key][frontNameToUse] = {};
            
            const currentCount = analyticsData[dateString][intervalLabel][key][frontNameToUse][finalCargoType] || 0;
            analyticsData[dateString][intervalLabel][key][frontNameToUse][finalCargoType] = currentCount + 1;
            
            writeAnalyticsFile(analyticsData);
            logger.info(`(MSK Time) Зафиксирован переход "${transition.label}" для вагона ${newState.id} на фронте ${frontNameToUse} с грузом "${finalCargoType}"`);
            break; // Выходим после первого совпадения
        }
    }
}

function getAvailableAnalyticsDays() {
    const allAnalytics = readAnalyticsFile();
    const allDates = Object.keys(allAnalytics);
    const validStartDates = new Set();

    for (const dateKey of allDates) {
        const dayData = allAnalytics[dateKey];

        // 1. Если в этом дне есть ВЕЧЕРНИЕ данные (18-21, 21-00),
        // то этот день является началом аналитических суток.
        if (dayData['18-21'] || dayData['21-00']) {
            validStartDates.add(dateKey);
        }

        // 2. Если в этом дне есть УТРЕННИЕ данные (до 18:00),
        // то ПРЕДЫДУЩИЙ день является началом аналитических суток.
        const hasMorningData = Object.keys(dayData).some(interval => 
            !['18-21', '21-00'].includes(interval)
        );

        if (hasMorningData) {
            const prevDay = new Date(dateKey + 'T12:00:00Z');
            prevDay.setUTCDate(prevDay.getUTCDate() - 1);
            const prevDayKey = prevDay.toISOString().split('T')[0];
            
            // Добавляем предыдущий день, только если для него вообще существуют какие-либо данные в файле.
            // Это отсечет "будущие" сутки, для которых нет вечерних данных.
            if (allAnalytics[prevDayKey]) {
                validStartDates.add(prevDayKey);
            }
        }
    }

    return Array.from(validStartDates).sort((a, b) => b.localeCompare(a));
}

/**
 * Собирает данные для ТЕКУЩИХ аналитических суток (с 18 до 18 МСК) для графика.
 */
function getAnalyticsDataForChart(selectedDateString = null) {
    const allAnalytics = readAnalyticsFile();
    const intervalsOrder = ['18-21', '21-00', '00-03', '03-06', '06-09', '09-12', '12-15', '15-18'];
    
    let keyForEvening, keyForMorning;

    if (selectedDateString) {
        keyForEvening = selectedDateString;
        const nextDay = new Date(keyForEvening + 'T12:00:00Z');
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);
        keyForMorning = nextDay.toISOString().split('T')[0];
    } else {
        const mskTime = getMoscowTime();
        const analyticalDayStart = new Date(mskTime);
        if (mskTime.getUTCHours() < 18) {
            analyticalDayStart.setUTCDate(analyticalDayStart.getUTCDate() - 1);
        }
        keyForEvening = analyticalDayStart.toISOString().split('T')[0];
        const nextDay = new Date(analyticalDayStart);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);
        keyForMorning = nextDay.toISOString().split('T')[0];
    }
    
    const dataForEvening = allAnalytics[keyForEvening] || {};
    const dataForMorning = allAnalytics[keyForMorning] || {};
    
    // --- ГЛАВНОЕ ИСПРАВЛЕНИЕ ЛОГИКИ СУММИРОВАНИЯ ---
    const results = {};
    const actionKeys = Object.keys(TRANSITIONS_TO_TRACK);
    actionKeys.forEach(key => {
        intervalsOrder.forEach(interval => {
            if (!results[interval]) results[interval] = {};
            results[interval][key] = 0;
        });
    });

    const processInterval = (intervalData) => {
        if (!intervalData) return;
        for (const [action, frontsData] of Object.entries(intervalData)) {
            if (!actionKeys.includes(action)) continue;
            let sum = 0;
            if (typeof frontsData === 'object' && frontsData !== null) {
                for (const frontOrCargoData of Object.values(frontsData)) {
                    if (typeof frontOrCargoData === 'object' && frontOrCargoData !== null) {
                        sum += Object.values(frontOrCargoData).reduce((acc, val) => acc + (val || 0), 0);
                    } else if (typeof frontOrCargoData === 'number') {
                        sum += frontOrCargoData;
                    }
                }
            }
            // Используем `results[intervalData.intervalName]` если бы он был
            const intervalName = Object.keys(dataForEvening).find(k => dataForEvening[k] === intervalData) || Object.keys(dataForMorning).find(k => dataForMorning[k] === intervalData);
            if(intervalName && results[intervalName]) {
                results[intervalName][action] += sum;
            }
        }
    };
    
    // Перебираем все интервалы для вечерних и утренних данных
    ['18-21', '21-00'].forEach(interval => {
        if(dataForEvening[interval]) processInterval(dataForEvening[interval]);
    });
    ['00-03', '03-06', '06-09', '09-12', '12-15', '15-18'].forEach(interval => {
        if(dataForMorning[interval]) processInterval(dataForMorning[interval]);
    });
    // --- КОНЕЦ ИСПРАВЛЕНИЯ ---

    logger.info(`(MSK Time) Отправка СУММАРНЫХ данных на график для суток: ${keyForEvening} -> ${keyForMorning}`);
    return {
        title: `Аналитика за сутки с ${keyForEvening} 18:00 (МСК)`,
        labels: Object.values(TRANSITIONS_TO_TRACK).map(t => t.label),
        intervals: results
    };
}

module.exports = {
    recordTransition,
    getAnalyticsDataForChart,
    createCargoLookupMap,
    getAnalyticsSummaryTable,
    getAvailableAnalyticsDays
};