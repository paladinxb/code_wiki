const path = require('path');
const fs = require('fs');
const { createLogger } = require('./logger');
const logger = createLogger('marker-generator');

// --- ПУТИ К ФАЙЛАМ ---
const DATA_FILE_PATH = '/opt/myserver/services/markers/markers.json';
const STATIONS_FILE_PATH = path.resolve(__dirname, './stations.json');

// --- КЭШИ ДАННЫХ ---
let stationsMap = new Map(); // Карта для быстрого поиска станций по нормализованному имени
let allWagonsCache = [];

let previousFileContetnt = '';
let lastMeaningfullUpdateTime = new Date().toISOString();


// --- КОНФИГУРАЦИЯ ФИЛЬТРОВ И ЦВЕТОВ ---

// ПРАВИЛА ФИЛЬТРАЦИИ (теперь применяются к обогащенному объекту ПОЕЗДА)
const filterConfig = {
    // --- Категория A: Станция назначения ---
    'A.1': { color: '#FFC107', check: train => checkStation(train, 'находка') },
    'A.2': { color: '#2196F3', check: train => checkStation(train, 'астафьева') },

    // --- Категория B: Грузополучатель ---
    'B.1': { check: train => checkReceiver(train, 'нмтп') || checkReceiver(train, 'мтп') },
    'B.2': { check: train => checkReceiver(train, 'аттис') },

    // --- Категория C: Станция погрузки (ИСПРАВЛЕНО) ---
    // Используем normalizeForSearch для "очистки" данных перед сравнением
    'C.1': { check: train => normalizeForSearch(train.stan_nach).includes('байкаим') },
    'C.2': { check: train => normalizeForSearch(train.stan_nach).includes('бардино') },
    'C.3': { check: train => normalizeForSearch(train.stan_nach).includes('белово') },
    'C.4': { check: train => normalizeForSearch(train.stan_nach).includes('ерунаково') },
    'C.5': { check: train => normalizeForSearch(train.stan_nach).includes('зеньково') },
    'C.6': { check: train => normalizeForSearch(train.stan_nach).includes('ленинск-кузнецкий 1') },
    'C.7': { check: train => normalizeForSearch(train.stan_nach).includes('ленинск-кузнецкий 2') },
    'C.8': { check: train => normalizeForSearch(train.stan_nach).includes('междуреченск') },
    'C.9': { check: train => normalizeForSearch(train.stan_nach).includes('новокузнецк-северный') },
    'C.10': { check: train => normalizeForSearch(train.stan_nach).includes('обнорская') },
    'C.11': { check: train => normalizeForSearch(train.stan_nach).includes('петровский завод') },
    'C.12': { check: train => normalizeForSearch(train.stan_nach).includes('полосухино') },
    'C.13': { check: train => normalizeForSearch(train.stan_nach).includes('сарбала') },
    'C.14': { check: train => normalizeForSearch(train.stan_nach).includes('смычка') },
    'C.15': { check: train => normalizeForSearch(train.stan_nach).includes('терентьевская') },
    'C.16': { check: train => normalizeForSearch(train.stan_nach).includes('улак') },
    'C.17': { check: train => normalizeForSearch(train.stan_nach).includes('чегдомын') },
    'C.18': { check: train => normalizeForSearch(train.stan_nach).includes('челутай') },
    'C.19': { check: train => normalizeForSearch(train.stan_nach).includes('черногорские копи') },

    // --- Категория D: Грузоотправитель (ИСПРАВЛЕНО) ---
    // Также используем новую универсальную функцию normalizeForSearch
    'D.1': { check: train => normalizeForSearch(train.gruzotpr).includes('энерго-атлантик') },
    'D.2': { check: train => normalizeForSearch(train.gruzotpr).includes('суэк-кузбас') },
    'D.3': { check: train => normalizeForSearch(train.gruzotpr).includes('антоновская') },
    'D.4': { check: train => normalizeForSearch(train.gruzotpr).includes('ук сибирская') },
    'D.5': { check: train => normalizeForSearch(train.gruzotpr).includes('ммк-уголь') },
    'D.6': { check: train => normalizeForSearch(train.gruzotpr).includes('рук') },
    'D.7': { check: train => normalizeForSearch(train.gruzotpr).includes('кубейра трейдинг') },
    'D.8': { check: train => normalizeForSearch(train.gruzotpr).includes('евраз зсмк') },
    'D.9': { check: train => normalizeForSearch(train.gruzotpr).includes('карбон про') },
    'D.10': { check: train => normalizeForSearch(train.gruzotpr).includes('щедрухинская') },
    'D.11': { check: train => normalizeForSearch(train.gruzotpr).includes('топпром') },
    'D.12': { check: train => normalizeForSearch(train.gruzotpr).includes('нижнетагильский') },
    'D.13': { check: train => normalizeForSearch(train.gruzotpr).includes('новый мир') },
    'D.14': { check: train => normalizeForSearch(train.gruzotpr).includes('суэк-хакасия') },

    // --- Категория E: Состояние ---
    'E.1': { check: train => !isDelayed(train) },
    'E.2': { check: train => isDelayed(train) },

    // --- Категория F: Род груза ---
    'F.1': { check: train => train.kod_grz?.toLowerCase().includes('уголь') },
    'F.2': { check: train => train.kod_grz?.toLowerCase().includes('металл') || train.kod_grz?.toLowerCase().includes('стальная') },
    'F.3': { check: train => train.kod_grz?.toLowerCase().includes('чугун') },

    // --- Категории H и I (заглушки) ---
    'H.1': { check: train => false }, 'H.2': { check: train => false },
    'I.1': { check: train => false }, 'I.2': { check: train => false }, 'I.3': { check: train => false },

    // --- Цвет по умолчанию ---
    'default': { color: '#303F9F' }
};

// ПРАВИЛА ОКРАСКИ МАРКЕРОВ (в порядке приоритета)
const colorPriorities = [
    { name: 'АТТИС', color: '#FFC107', check: w => checkStation(w, 'астафьева') && checkReceiver(w, 'аттис') },
    { name: 'УТ-1', color: '#303F9F', check: w => checkStation(w, 'находка') && checkReceiver(w, 'мтп') },
    { name: 'ГУТ-2', color: '#1976D2', check: w => checkStation(w, 'астафьева') && checkReceiver(w, 'мтп') },
    { name: 'Находка (общий)', color: filterConfig['A.1'].color, check: w => checkStation(w, 'находка') },
    { name: 'Мыс Астафьева (общий)', color: filterConfig['A.2'].color, check: w => checkStation(w, 'астафьева') }
];

// --- ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ---

/**
 * Универсальная функция нормализации строк для надежного поиска.
 * Приводит к нижнему регистру, удаляет кавычки, формы юр. лиц,
 * конвертирует римские цифры I/II в арабские, убирает лишние пробелы.
 * @param {string | null | undefined} text - Исходная строка.
 * @returns {string} - "Очищенная" строка.
 */
function normalizeForSearch(text) {
    if (!text) return '';
    return text
        .toLowerCase()
        .replace(/['"«»]|(ао|ооо|пао|зао)\s/g, '')
        .replace(/\s*-\s*/g, '-')
        // Corrected regular expressions for Roman numerals
        .replace(/\bii\b/g, '2')
        .replace(/\bi\b/g, '1')
        .trim()
        .replace(/\s+/g, ' ');
}

function normalizeStationName(name) {
    if (!name) return '';
    return name.toLowerCase().replace(/\s*\(рзд\)\s*/g, '').replace(/\s+/g, ' ').trim();
}

function isDelayed(train) {
    return train.kop_vmd?.toLowerCase().includes('задержка поезда на станции');
}

function checkStation(train, substring) {
    const target = (train.stan_nazn_pere || train.stan_nazn || '').toLowerCase();
    return target.includes(substring);
}

function checkReceiver(train, substring) {
    const target = (train.gruzpol_pere || train.gruzpol || '').toLowerCase();
    return target.includes(substring);
}

function formatISODate(isoString) {
    if (!isoString) return 'н/д';
    if (typeof isoString !== 'string') return 'н/д';
    
    const str = isoString.trim();
    if (!str) return 'н/д';

    // Обработка странных 8-значных чисел (формат YYYYMMDD без разделителей)
    if (str.length === 8 && !str.includes('-') && !str.includes(':')) {
         return `${str.slice(6,8)}.${str.slice(4,6)}.${str.slice(0,4)}`;
    }

    try {
        // Исправление для формата "2025-11-30T00:17:00+03" -> добавляем :00 к таймзоне
        // Если уже есть :00, replace ничего не сломает
        let compliantIsoString = str.replace(/([+-]\d{2})$/, '$1:00');
        const date = new Date(compliantIsoString);
        
        if (isNaN(date.getTime())) {
            return str; // Возвращаем как есть, если не распарсилось
        }
        
        const day = String(date.getUTCDate()).padStart(2, '0');
        const month = String(date.getUTCMonth() + 1).padStart(2, '0');
        const year = date.getUTCFullYear();
        const hours = String(date.getUTCHours()).padStart(2, '0');
        const minutes = String(date.getUTCMinutes()).padStart(2, '0');
        return `${day}.${month}.${year} ${hours}:${minutes}`;
    } catch (error) {
        return str;
    }
}

// --- ФУНКЦИИ ГЕНЕРАЦИИ HTML 
function createMarkerHtml({ title, subtitle, color, statusColor, hasVisibleStatus }) {
    const markerWidth = '80px';
    const markerHeight = '32px';
    const ellipsisStyle = 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
    // Если полоска статуса видима, делаем отступ справа больше.
    // Если нет - делаем отступ симметричным (4px), чтобы текст был по центру.
    const paddingRight = hasVisibleStatus ? '10px' : '4px';

    return `
      <div style="
        position: relative; 
        width: ${markerWidth}; 
        height: ${markerHeight}; 
        box-sizing: border-box; 
        background: ${color}; 
        color: white; 
        font-family: Arial, sans-serif; 
        /* Используем нашу новую переменную для правого отступа */
        padding: 0 ${paddingRight} 0 4px;
        border-radius: 3px; 
        box-shadow: 1px 1px 5px rgba(0,0,0,0.5); 
        text-align: center; 
        border: 1px solid rgba(0,0,0,0.2);
        display: flex;
        flex-direction: column;
        justify-content: center;
      ">
        
        <!-- Полоска статуса -->
        <div style="position: absolute; right: 0; top: 0; width: 5px; height: 100%; background-color: ${statusColor}; border-top-right-radius: 3px; border-bottom-right-radius: 3px;"></div>

        <div style="font-weight: bold; font-size: 11px; ${ellipsisStyle}">${title}</div>
        <div style="font-size: 9px; ${ellipsisStyle}">${subtitle}</div>
        
      </div>`;
}

function createPopupContent(stationName, trainsOnStation) {
    let popupTrainsHtml = trainsOnStation.map(train => {
        const originalIndex = train.index_poezd || 'индекс н/д';
        const trimedIndex = typeof originalIndex === 'string' && originalIndex.length >= 13
            ? `${originalIndex.slice(0, 4)}-${originalIndex.slice(6, 9)}-${originalIndex.slice(9, 13)}`
            : originalIndex;

        const destinationHtml = train.stan_nazn_pere && train.gruzpol_pere
            ? `
                <div style="background: #f0f0f0; border-radius: 3px; padding: 3px; margin-top: 4px; border: 1px solid #e0e0e0;">
                    <p style="margin: 2px 0; font-size: 11px; color: #555;"><i>Исходный маршрут:</i></p>
                    <p style="margin: 2px 0;"><b>Назначение:</b> ${train.stan_nazn}</p>
                    <p style="margin: 2px 0;"><b>Получатель:</b> ${train.gruzpol}</p>
                </div>
                <hr style="margin: 6px 0; border: 0; border-top: 1px dashed #ccc;">
                <p style="margin: 2px 0;"><b>Новое назначение:</b> ${train.stan_nazn_pere}</p>
                <p style="margin: 2px 0;"><b>Новый получатель:</b> ${train.gruzpol_pere}</p>`
            : `
                <p style="margin: 2px 0;"><b>Назначение:</b> ${train.stan_nazn}</p>
                <p style="margin: 2px 0;"><b>Получатель:</b> ${train.gruzpol}</p>`;

        const formattedDate = formatISODate(train.date_op);
        const formattedDate2 = formatISODate(train.date_prognoz);
        return `
            <div style="border-top: 1px solid #ccc; padding-top: 5px; margin-top: 5px;">
                <strong style="font-size: 13px;">Поезд № ${trimedIndex}</strong>
                ${destinationHtml}
                <p style="margin: 2px 0;"><b>Вагонов:</b> ${train.wagon_count} | <b>Вес:</b> ${(train.total_weight / 1000).toFixed(2)} т.</p>
                <p style="margin: 2px 0;"><b>Операция:</b> ${train.kop_vmd || 'н/д'}</p>
                <p style="margin: 2px 0;"><b>Дата операции:</b> ${formattedDate}</p>
                <p style="margin: 2px 0;"><b>Прогноз прибытия:</b> ${formattedDate2}</p>  

            </div>`;
    }).join('');

    return `
      <div style="font-family: Arial, sans-serif; padding: 5px; min-width: 280px; max-height: 400px; overflow-y: auto;">
        <strong style="font-size: 14px;">Станция: ${stationName}</strong>
        ${popupTrainsHtml}
      </div>`;
}


// --- ЗАГРУЗКА ДАННЫХ ---

function loadWagonData() {
    try {
        const newFileContent = fs.readFileSync(DATA_FILE_PATH, 'utf-8');

        if (newFileContent === previousFileContetnt){
            logger.info(`Файл ${DATA_FILE_PATH} обновлен, но его содержимое не изменилось. Время обновления не меняем`);
            return;
        }

        logger.info(`Обноружено содержательное изменение в ${DATA_FILE_PATH}. Обновляем кеш и время`);
        previousFileContetnt = newFileContent;
        lastMeaningfullUpdateTime = new Date().toISOString();

        allWagonsCache = JSON.parse(newFileContent);
        if (!Array.isArray(allWagonsCache)) throw new Error('Data is not an array');

        logger.info(`Кэш вагонов успешно обновлен. Загружено ${allWagonsCache.length} записей.`);
    } catch (error) {
        logger.error(`Ошибка при загрузке/парсинге ${DATA_FILE_PATH}: ${error.message}`);
        allWagonsCache = [];
    }
}

function getLastUpdateTime() {
    return lastMeaningfullUpdateTime;
}

function loadStationData() {
    try {
        const stationsData = JSON.parse(fs.readFileSync(STATIONS_FILE_PATH, 'utf-8'));
        const newStationsMap = new Map();
        for (const feature of stationsData.features) {
            const originalName = feature.properties?.name;
            if (originalName) {
                newStationsMap.set(normalizeStationName(originalName), feature);
            }
        }
        stationsMap = newStationsMap;
        logger.info(`Данные по станциям успешно загружены (${stationsMap.size} станций).`);
    } catch (e) {
        logger.error('Не удалось загрузить stations.json!', e);
    }
}

// --- ИНИЦИАЛИЗАЦИЯ И НАБЛЮДЕНИЕ ЗА ФАЙЛОМ ---

const CACHE_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

// Загружаем станции ОДИН РАЗ при старте
loadStationData();
// Загружаем вагоны и ставим на наблюдение
loadWagonData();

fs.watch(DATA_FILE_PATH, (eventType) => {
    if (eventType === 'change') {
        logger.info(`Файл ${DATA_FILE_PATH} изменен. Обновляем кэш вагонов.`);
        loadWagonData();
    }
});

setInterval(() => {
    logger.info(`Плановое обновление кэша вагонов.`);
    loadWagonData();
}, CACHE_REFRESH_INTERVAL_MS);


// --- НОВАЯ АРХИТЕКТУРА ОБРАБОТКИ ---

/**
 * [ШАГ 1] Группирует вагоны по поездам и "обогащает" данные каждого поезда,
 * собирая самую полную информацию со всех его вагонов.
 * @param {Array} wagons - Массив всех вагонов из кэша.
 * @returns {Array} Массив обогащенных объектов поездов.
 */
function groupAndEnrichTrains(wagons) {
    const trainsMap = new Map();

    for (const wagon of wagons) {
        const trainIndex = wagon.index_poezd;
        const stationOp = wagon.stan_op;

        if (!trainIndex || !stationOp) continue;

        const groupKey = `${trainIndex}_${stationOp}`;

        if (!trainsMap.has(groupKey)) {
            trainsMap.set(groupKey, {
                ...wagon,
                wagon_count: 1,
                total_weight: wagon.ves_grz || 0,
                // Инициализация: если в первом вагоне есть kop_v, берем его, иначе ищем kop_vmd или ставим 'н/д'
                kop_vmd: wagon.kop_v || wagon.kop_vmd || 'н/д',
                // Если нет date_op, берем date_nach как временную замену
                date_op: wagon.date_op || wagon.date_nach
            });
        } else {
            const trainData = trainsMap.get(groupKey);
            trainData.wagon_count++;
            trainData.total_weight += (wagon.ves_grz || 0);

            if (!trainData.id_ship && wagon.id_ship) {
                trainData.id_ship = wagon.id_ship;
            }

            // --- ЛОГИКА ДОЗАПОЛНЕНИЯ ПРОПУСКОВ ---
            // Если у поезда еще нет прогноза, а у текущего вагона есть - берем его
            if (!trainData.date_prognoz && wagon.date_prognoz) trainData.date_prognoz = wagon.date_prognoz;
            
            // То же самое для даты операции и назначения
            if (!trainData.date_op && wagon.date_op) trainData.date_op = wagon.date_op;
            if (!trainData.date_op && wagon.date_nach) trainData.date_op = wagon.date_nach;
            if (!trainData.stan_nazn && wagon.stan_nazn) trainData.stan_nazn = wagon.stan_nazn;
            
            // Если операция была "н/д", а тут нашлась нормальная - берем
            if ((!trainData.kop_vmd || trainData.kop_vmd === 'н/д') && wagon.kop_v) {
                trainData.kop_vmd = wagon.kop_v;
            }
        }
    }
    return Array.from(trainsMap.values());
}


/**
 * [ШАГ 2] Фильтрует массив обогащенных поездов согласно кодам.
 * @param {Array} allTrains - Массив всех поездов.
 * @param {Array<string>} filterCodes - Массив кодов фильтров.
 * @returns {Array} Отфильтрованный массив поездов.
 */
function filterEnrichedTrains(allTrains, filterCodes) {
    const effectiveFilterCodes = (filterCodes.length === 1 && filterCodes[0] === 'all')
        ? ['A.1', 'A.2', 'B.1', 'B.2']
        : filterCodes;

    const filtersByCategory = {};
    effectiveFilterCodes.forEach(code => {
        const category = code.split('.')[0];
        if (category === 'A' && code.length === 1) return;
        if (!filtersByCategory[category]) filtersByCategory[category] = [];
        filtersByCategory[category].push(code);
    });
    
    // Предварительные вычисления для дат (остаются без изменений)
    const precomputedDateStrings = {};
    if (filtersByCategory['G']) {
        const today = new Date();
        precomputedDateStrings['G.1'] = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-${String(today.getUTCDate()).padStart(2, '0')}`;
        const tomorrow = new Date();
        tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
        precomputedDateStrings['G.2'] = `${tomorrow.getUTCFullYear()}-${String(tomorrow.getUTCMonth() + 1).padStart(2, '0')}-${String(tomorrow.getUTCDate()).padStart(2, '0')}`;
        filtersByCategory['G'].forEach(code => {
            if (code.startsWith('G.DATE.')) {
                precomputedDateStrings[code] = code.substring(7);
            }
        });
    }

    let filteredTrains = allTrains;
    for (const category in filtersByCategory) {
        const codes = filtersByCategory[category];
        if (codes.length === 0) continue;

        filteredTrains = filteredTrains.filter(train => {
            return codes.some(code => {
                // --- НАЧАЛО ИЗМЕНЕНИЙ В ЛОГИКЕ ---

                if (category === 'I') {
                    // 1. Получаем номер судовой партии из кода фильтра (например, 'I.2' -> '2')
                    const shipIdToFind = parseInt(code.split('.')[1], 10);

                    // 2. Проверяем, что номер корректный и сравниваем его со значением в данных поезда.
                    // Используем `==` (нестрогое равенство), т.к. `id_ship` может быть и строкой "2", и числом 2.
                    return !isNaN(shipIdToFind) && train.id_ship == shipIdToFind;
                
                } else if (category === 'G') {
                    // Логика для дат остается без изменений
                    if (!train.date_prognoz) return false;
                    try {
                        let compliantIsoString = train.date_prognoz.replace(/([+-]\d{2})$/, '$1:00');
                        const forecastDate = new Date(compliantIsoString);
                        if (isNaN(forecastDate.getTime())) return false;
                        const forecastDateString = `${forecastDate.getUTCFullYear()}-${String(forecastDate.getUTCMonth() + 1).padStart(2, '0')}-${String(forecastDate.getUTCDate()).padStart(2, '0')}`;
                        return forecastDateString === precomputedDateStrings[code];
                    } catch (e) { 
                        logger.error(`Ошибка при обработке date_prognoz: ${train.date_prognoz}`);
                        return false; 
                    }
                } else {
                    // Стандартная логика для всех остальных фильтров
                    return filterConfig[code]?.check(train);
                }
                // --- КОНЕЦ ИЗМЕНЕНИЙ В ЛОГИКЕ ---
            });
        });
    }
    return filteredTrains;
}


/**
 * [ШАГ 3] Превращает отфильтрованные поезда в маркеры, группируя их по станциям.
 * @param {Array} filteredTrains - Массив отфильтрованных поездов.
 * @returns {Array} Готовый массив объектов-маркеров.
 */
function createMarkersFromTrains(filteredTrains) {
    if (stationsMap.size === 0) {
        logger.error('Данные о станциях не загружены, невозможно создать маркеры.');
        return [];
    }

    const determineColor = (train) => {
        for (const rule of colorPriorities) {
            if (rule.check(train)) return rule.color;
        }
        return filterConfig.default.color;
    };

    // Перегруппировываем отфильтрованные поезда обратно по станциям
    const stationsWithFilteredTrains = new Map();
    for (const train of filteredTrains) {
        const stationName = train.stan_op;
        if (!stationsWithFilteredTrains.has(stationName)) {
            stationsWithFilteredTrains.set(stationName, []);
        }
        stationsWithFilteredTrains.get(stationName).push(train);
    }
    
    const markers = [];
    const missingStationsLog = new Set();
    
    for (const [stationName, trainsOnThisStation] of stationsWithFilteredTrains.entries()) {
        const normalizedName = normalizeStationName(stationName);
        const stationFeature = stationsMap.get(normalizedName);

        if (!stationFeature) {
            missingStationsLog.add(stationName);
            continue;
        }

        const firstTrain = trainsOnThisStation[0];
        let markerTitle, markerSubtitle;

        if (trainsOnThisStation.length === 1) {
            const originalIndex = firstTrain.index_poezd || '';
            const shortTrainIndex = originalIndex.length >= 9 ? originalIndex.substring(6, 9) : originalIndex;
            markerTitle = `Поезд ${shortTrainIndex}`;
            markerSubtitle = stationName;
        } else {
            markerTitle = stationName;
            markerSubtitle = `Поездов: ${trainsOnThisStation.length}`;
        }
        
        const searchableIndices = trainsOnThisStation
            .map(train => (train.index_poezd || '').length >= 9 ? train.index_poezd.substring(6, 9) : null)
            .filter(Boolean);

        markers.push({
            latlng: [stationFeature.geometry.coordinates[1], stationFeature.geometry.coordinates[0]],
            html: createMarkerHtml({
                title: markerTitle,
                subtitle: markerSubtitle,
                color: determineColor(firstTrain),
                hasVisibleStatus: trainsOnThisStation.some(isDelayed),
                statusColor: trainsOnThisStation.some(isDelayed) ? 'red' : 'transparent'
            }),
            popupContent: createPopupContent(stationName, trainsOnThisStation),
            searchableIndices: searchableIndices
        });
    }

    if (missingStationsLog.size > 0) {
        logger.warn(`Координаты не найдены для станций: ${Array.from(missingStationsLog).join(', ')}`);
    }

    return markers;
}


/**
 * ГЛАВНАЯ ФУНКЦИЯ-ОРКЕСТРАТОР.
 * @param {Array<string>} filterCodes - Массив кодов фильтров.
 * @returns {Array} Массив объектов-маркеров.
 */
function getFilteredMarkers(filterCodes) {
    logger.info(`Запрос на генерацию маркеров с фильтрами: ${filterCodes.join(', ')}`);
    try {
        // Шаг 1: Сгруппировать все вагоны в "обогащенные" поезда
        const allEnrichedTrains = groupAndEnrichTrains(allWagonsCache);

        // Шаг 2: Отфильтровать эти поезда
        const filteredTrains = filterEnrichedTrains(allEnrichedTrains, filterCodes);

        // Шаг 3: Создать маркеры из отфильтрованных поездов
        const markers = createMarkersFromTrains(filteredTrains);
        
        logger.info(`Сформировано ${markers.length} маркеров.`);
        return markers;

    } catch (error) {
        logger.error(`Критическая ошибка при генерации маркеров: ${error.message}`, error);
        return [];
    }
}

// Экспортируем только одну, главную функцию
module.exports = { getFilteredMarkers, getLastUpdateTime };