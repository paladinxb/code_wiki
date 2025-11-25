// getmarkers_db.js
const axios = require('axios');
const path =require('path');
const { createLogger } = require('./logger');
const logger = createLogger('getmarkers_db');

const VECTOR_API_URL = 'http://109.71.242.169:50060/db/vector/move';
const stationsData = require(path.resolve(__dirname, './stations.json'));

function normalizeStationName(name) {
    if (typeof name !== 'string' || !name) return '';
    return name.toLowerCase().replace(/[^a-zа-я0-9]/g, '');
}

const stationsMap = new Map();
if (stationsData && Array.isArray(stationsData.features)) {
    for (const feature of stationsData.features) {
        if (feature.properties && feature.properties.name) {
            const normalizedName = normalizeStationName(feature.properties.name);
            if (normalizedName) stationsMap.set(normalizedName, feature);
        }
    }
    logger.info(`[STATIONS_HELPER] Создана карта для быстрого поиска по ${stationsMap.size} станциям.`);
} else {
    logger.error('[STATIONS_HELPER] Ошибка: файл stations.json не найден или имеет неверную структуру.');
}
// margin-left Для отступа 
function createTrainMarkerHtml({ title, subtitle, color, statusColor }) {
    // На фронтенде у вас iconSize: [120, 36]. Зададим ширину чуть меньше, учитывая паддинги.
    const markerWidth = '110px'; 
    
    // Общий стиль для обрезки текста с троеточием
    const ellipsisStyle = 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';

    return `
      <div style="
        position: relative; 
        width: ${markerWidth}; 
        box-sizing: border-box; 
        background: ${color}; 
        color: white; 
        font-family: Arial, sans-serif; 
        padding: 3px 6px; 
        border-radius: 4px; 
        box-shadow: 1px 1px 5px rgba(0,0,0,0.5); 
        text-align: center; 
        border: 1px solid rgba(0,0,0,0.2);">
        
        <div style="font-weight: bold; font-size: 11px; ${ellipsisStyle}">${title}</div>
        <div style="font-size: 9px; ${ellipsisStyle}">${subtitle}</div>
        
        <div style="position: absolute; right: 2px; top: 2px; width: 10px; height: 10px; background-color: ${statusColor}; border-radius: 50%; border: 1px solid rgba(255,255,255,0.7);"></div>
      </div>`;
}

function formatDate(isoString) {
    if (!isoString) return 'н/д';
    try {
        const date = new Date(isoString); // new Date прекрасно работает с ISO строками
        
        const options = {
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', 
            timeZone: 'Europe/Moscow' // Отображаем время как московское
        };
        return new Intl.DateTimeFormat('ru-RU', options).format(date).replace(',', '');
    } catch (error) {
        logger.error(`Ошибка форматирования даты: ${isoString}`, error);
        return 'ошибка даты';
    }
}

const groupConfigs = {
    attis: { filter: (w, f) => f(w, "Аттис Энтерпрайз", "Мыс Астафьева"), color: '#FFC107' },
    gut2: { filter: (w, f) => f(w, "Находкинский МТП", "Мыс Астафьева"), color: '#2196F3' },
    ut1: { filter: (w, f) => f(w, "Находкинский МТП", "Находка"), color: '#4CAF50' }
};

async function getTrainMarkersFromDB(group, minWagonCount = 25) { 
    try {
        const response = await axios.get(VECTOR_API_URL, { timeout: 30000 });
        const allWagons = response.data;
        if (!Array.isArray(allWagons)) throw new Error("API не вернул массив");

        const safeIncludes = (text, substring) => text && typeof text === 'string' && text.includes(substring);
        const filterLogic = (w, gruzpolTarget, stanNaznTarget) => {
            if (w.gruzpol_pere && w.stan_nazn_pere) {
                return safeIncludes(w.gruzpol_pere, gruzpolTarget) && safeIncludes(w.stan_nazn_pere, stanNaznTarget);
            }
            return safeIncludes(w.gruzpol, gruzpolTarget) && safeIncludes(w.stan_nazn, stanNaznTarget);
        };
        
        let groupsToProcess;
        if (group === 'all') groupsToProcess = Object.keys(groupConfigs);
        else if (groupConfigs[group]) groupsToProcess = [group];
        else {
            logger.warn(`[DB_MARKERS] Запрошена неизвестная группа: ${group}`);
            return [];
        }

        const allMarkers = [];

        for (const groupName of groupsToProcess) {
            const config = groupConfigs[groupName];
            const markerColor = config.color;
            
            const filteredWagons = allWagons.filter(w => config.filter(w, filterLogic));

            const stationsWithTrains = new Map();
            for (const wagon of filteredWagons) {
                const stationName = wagon.stan_op;
                const trainIndex = wagon.index_poezd;
                if (!trainIndex || !stationName) continue;

                if (!stationsWithTrains.has(stationName)) {
                    stationsWithTrains.set(stationName, new Map());
                }
                
                const trainsOnStation = stationsWithTrains.get(stationName);

                if (!trainsOnStation.has(trainIndex)) {
                    trainsOnStation.set(trainIndex, {
                        index_poezd: trainIndex, status: wagon.kop_vmd,
                        stan_nazn: wagon.stan_nazn, gruzpol: wagon.gruzpol,
                        stan_nazn_pere: wagon.stan_nazn_pere, gruzpol_pere: wagon.gruzpol_pere,
                        wagon_count: 0, total_weight: 0,
                        kod_grz: wagon.kod_grz, date_op: wagon.date_op
                    });
                }
                const trainData = trainsOnStation.get(trainIndex);
                trainData.wagon_count++;
                trainData.total_weight += (wagon.ves_grz || 0);
            }

            for (const [stationName, trainsOnStation] of stationsWithTrains.entries()) {
                
                const validTrains = Array.from(trainsOnStation.values())
                    .filter(train => train.wagon_count >= minWagonCount);

                if (validTrains.length === 0) {
                    continue;
                }
                
                const normalizedStationName = normalizeStationName(stationName);
                const stationFeature = stationsMap.get(normalizedStationName);

                if (!stationFeature) {
                    logger.warn(`[DB_MARKERS] Координаты для станции "${stationName}" не найдены.`);
                    continue;
                }
                
                const coordinates = [stationFeature.geometry.coordinates[1], stationFeature.geometry.coordinates[0]];
                const prettyStationName = stationFeature.properties.name;
                
                let hasRedStatus = false;
                let popupTrainsHtml = '';

                for (const train of validTrains) {
                    const statusText = train.status?.toLowerCase() || '';
                    if (statusText === 'задержка поезда на станции') {
                        hasRedStatus = true;
                    }

                    const originalIndex = train.index_poezd;
                    let trimedIndex = 'индекс н/д'; // Значение по умолчанию на случай ошибки

                    // Проверяем, что индекс - это строка и имеет достаточную длину для нарезки
                    if (typeof originalIndex === 'string' && originalIndex.length >= 13) {
                        const part1 = originalIndex.slice(0, 4);
                        const part2 = originalIndex.slice(6, 9);
                        const part3 = originalIndex.slice(9, 13);
                        trimedIndex = `${part1}-${part2}-${part3}`;
                    } else {
                        // Если индекс некорректный, логируем это для отладки
                        // и используем исходное значение (если оно есть) или значение по умолчанию.
                        logger.warn(`[DB_MARKERS] Обнаружен некорректный или отсутствующий index_poezd: "${originalIndex}"`);
                        if (originalIndex) {
                            trimedIndex = originalIndex;
                        }
                    }

                    // --- ИСПРАВЛЕНИЕ ЗДЕСЬ: Возвращаем полную логику для destinationHtml ---
                    let destinationHtml;
                    if (train.stan_nazn_pere && train.gruzpol_pere) {
                        destinationHtml = `
                            <div style="background: #f0f0f0; border-radius: 3px; padding: 3px; margin-top: 4px; border: 1px solid #e0e0e0;">
                                <p style="margin: 2px 0; font-size: 11px; color: #555;"><i>Исходный маршрут:</i></p>
                                <p style="margin: 2px 0;"><b>Назначение:</b> ${train.stan_nazn}</p>
                                <p style="margin: 2px 0;"><b>Получатель:</b> ${train.gruzpol}</p>
                            </div>
                            <hr style="margin: 6px 0; border: 0; border-top: 1px dashed #ccc;">
                            <p style="margin: 2px 0;"><b>Новое назначение:</b> ${train.stan_nazn_pere}</p>
                            <p style="margin: 2px 0;"><b>Новый получатель:</b> ${train.gruzpol_pere}</p>`;
                    } else {
                        destinationHtml = `
                            <p style="margin: 2px 0;"><b>Назначение:</b> ${train.stan_nazn}</p>
                            <p style="margin: 2px 0;"><b>Получатель:</b> ${train.gruzpol}</p>`;
                    }
                    
                    popupTrainsHtml += `
                        <div style="border-top: 1px solid #ccc; padding-top: 5px; margin-top: 5px;">
                            <strong style="font-size: 13px;">Поезд № ${trimedIndex}</strong>
                            ${destinationHtml}
                            <p style="margin: 2px 0;"><b>Вагонов:</b> ${train.wagon_count} | <b>Вес:</b> ${(train.total_weight / 1000).toFixed(2)} т.</p>
                            <p style="margin: 2px 0;"><b>Операция:</b> ${train.status || 'н/д'}</p>
                            <p style="margin: 2px 0;"><b>Дата:</b> ${formatDate(train.date_op)}</p>
                        </div>
                    `;
                }

                const finalStatusColor = hasRedStatus ? 'red' : 'green';

                let markerTitle;
                let markerSubtitle;

                if (validTrains.length === 1) {
                    const singleTrain = validTrains[0];
                    const shortTrainIndex = singleTrain.index_poezd && singleTrain.index_poezd.length === 15 
                        ? singleTrain.index_poezd.substring(6, 9) 
                        : singleTrain.index_poezd;
                    
                    markerTitle = `Поезд ${shortTrainIndex}`;
                    markerSubtitle = prettyStationName;
                } else {
                    markerTitle = prettyStationName;
                    markerSubtitle = `Поездов: ${validTrains.length}`;
                }
                
                allMarkers.push({
                    latlng: coordinates,
                    html: createTrainMarkerHtml({
                        title: markerTitle,
                        subtitle: markerSubtitle,
                        color: markerColor,
                        statusColor: finalStatusColor
                    }),
                    popupContent: `
                      <div style="font-family: Arial, sans-serif; padding: 5px; min-width: 280px; max-height: 400px; overflow-y: auto;">
                        <strong style="font-size: 14px;">Станция: ${prettyStationName}</strong>
                        ${popupTrainsHtml}
                      </div>`
                });
            }
        } 

        logger.info(`[DB_MARKERS] Сформировано ${allMarkers.length} маркеров станций для группы "${group}" с фильтром >= ${minWagonCount} ваг.`);
        return allMarkers;

    } catch (error) {
        logger.error(`[DB_MARKERS] НЕ УДАЛОСЬ ПОЛУЧИТЬ ДАННЫЕ С VECTOR_API: ${error.message}`);
        
        // Вместо того чтобы "ронять" весь запрос, возвращаем пустой массив.
        // Фронтенд получит пустой массив и просто не отобразит никаких маркеров.
        return []; 
    }
}

module.exports = {
    getTrainMarkersFromDB
};