const fs = require('fs');
const { Pool } = require('pg');
const XLSX = require('xlsx');
const { createLogger } = require('./logger');
const lockfile = require('proper-lockfile');
const { logStateToDb } = require('./db-master-book-logger');
const dbConfig = require('./config_db.json').connections.client2;
const { recordTransition, createCargoLookupMap, getAnalyticsSummaryTable } = require('./analytics_json');

// Константы для позиций вагонов
const DEFAULT_POSITION = 22;    // Позиция по умолчанию
const RETIRED_POSITION = 39;    // Позиция для выбывших вагонов
const MAX_POSITION = 40;        // Максимально допустимая позиция
const DEFAULT_STATUS = 'active'; // Статус по умолчанию

const ARRIVAL_BOX_PUT_ID = 22;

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

const logger = createLogger('wagondash');

const filePath = '/opt/myserver/services/wagons_new.json';
const stateFilePath = '/opt/myserver/services/wagons_state_up.json';
const stateFullFilePath = '/opt/myserver/services/wagons_state_full.json';
const tempFilePath = '/opt/myserver/services/wagons_new.json.tmp';

// Функция для группировки вагонов по put и назначения poz_act
function assignPozAct(wagons) {
  const wagonsByPut = {};
  let changesCount = 0; 
  
  wagons.forEach(wagon => {
    const put = wagon.put;
    if (!wagonsByPut[put]) {
      wagonsByPut[put] = [];
    }
    wagonsByPut[put].push(wagon);
  });
  
  // Назначаем poz_act как порядковый номер на put
  Object.values(wagonsByPut).forEach(wagonsOnPut => {
    // Сначала сохраняем старые позиции, чтобы было с чем сравнивать
    const oldPositions = new Map(wagonsOnPut.map(w => [w.id, w.poz_act]));
    
    wagonsOnPut.sort((a, b) => a.poz_act - b.poz_act).forEach((wagon, index) => {
      const newPozAct = index + 1;
      const oldPozAct = oldPositions.get(wagon.id);
      
      // Сравниваем старую и новую позицию
      if (oldPozAct !== newPozAct) {
        changesCount++;
      }
      
      wagon.poz_act = newPozAct; // Присваиваем новую позицию
      if (!wagon.poz_act_timestamp) {
        wagon.poz_act_timestamp = wagon._timestamp || Date.now();
      }
    });
  });
  
  // Возвращаем объект с результатом
  return { updatedWagons: wagons, pozActChanges: changesCount };
}

const readFreshWagonsFile = () => {
  try {
    logger.info(`Чтение файла ${filePath}`);
    const content = fs.readFileSync(filePath, 'utf8');
    let data = content.trim() ? JSON.parse(content) : [];
    
    let wasMigrated = false;

    data = data.map(wagon => {
      // Этот блок отвечает за конвертацию вагонов очень старого формата.
      // Он должен остаться здесь.
      if (wagon.put === undefined || wagon.put === null) {
        wasMigrated = true;
        logger.info(`Миграция старого вагона ID: ${wagon.id}. Переносим poz: ${wagon.poz} в put.`);
        
        return {
          ...wagon,
          put: wagon.poz,
          poz_old: wagon.poz,
          poz_act: 1,
          poz_act_timestamp: wagon._timestamp || Date.now(),
          poz_plan: wagon.poz_plan || 0,
          status: wagon.status || DEFAULT_STATUS,
          prop1: wagon.prop1 || 1,
          prop2: wagon.prop2 || 0,
          prop3: wagon.prop3 || 0,
          prop1_timestamp: wagon.prop1_timestamp || wagon._timestamp || Date.now(),
          prop2_timestamp: wagon.prop2_timestamp || wagon._timestamp || Date.now(),
          prop3_timestamp: wagon.prop3_timestamp || wagon._timestamp || Date.now(),
        };
      }
      return wagon;
    });

    // Если в процессе чтения мы нашли и сконвертировали старые вагоны,
    // нам нужно их сразу сохранить с уже пересчитанными позициями,
    // чтобы избежать повторной миграции.
    if (wasMigrated) {
      logger.info('Обнаружены и сконвертированы вагоны старого формата. Пересчитываем poz_act и перезаписываем файл...');
      // Вызываем writeWagonsFile, чтобы применить assignPozAct и сохранить.
      // Это безопасно, так как readFreshWagonsFile не будет вызван рекурсивно изнутри.
      writeWagonsFile(data);
      // После записи читаем файл заново, чтобы быть уверенными, что работаем с актуальным состоянием.
      return readFreshWagonsFile();
    }
    
    logger.info(`Успешно прочитано ${data.length} вагонов`);
    return data; // Возвращаем "сырые" данные как есть.

  } catch (error) {
    logger.error(`Ошибка чтения файла ${filePath}: ${error.message}`);
    if (error.code === 'ENOENT') {
      logger.info(`Файл ${filePath} не существует, создаем пустой`);
      fs.writeFileSync(filePath, '[]');
      return [];
    }
    throw error;
  }
};

const writeWagonsFile = (data) => {
  try {
    // Перед любой записью в файл мы приводим poz_act в идеальный порядок.
    const { updatedWagons, pozActChanges } = assignPozAct(data);

    if (pozActChanges > 0) {
      logger.info(`Пересчет позиций (poz_act) завершен. Изменено позиций: ${pozActChanges}.`);
    }

    logger.info(`Запись ${updatedWagons.length} вагонов в файл ${filePath}`);
    const release = lockfile.lockSync(filePath);
    try {
      fs.writeFileSync(tempFilePath, JSON.stringify(updatedWagons, null, 2));
      fs.renameSync(tempFilePath, filePath);
      logger.info(`Файл ${filePath} успешно обновлен`);
    } finally {
      release();
    }
  } catch (error) {
    logger.error(`Ошибка записи файла ${filePath}: ${error.message}`);
    try { fs.unlinkSync(tempFilePath); } catch (e) { /* ignore */ }
    throw error;
  }
};

// Новая функция для сохранения данных в базу
const saveToDatabase = () => {
  try {
    const data = readFreshWagonsFile();
    logger.info('Запуск сохранения данных в базу');
    logStateToDb(data);
    logger.info('Данные успешно сохранены в базу');

    return { 
      success: true, 
      message: 'Данные сохранены в базу',
      count: data.length 
    };
  } catch (error) {
    logger.error(`Ошибка сохранения в базу: ${error.message}`);
    
    return { 
      success: false, 
      message: error.message 
    };
  }
};

const validateWagonNumber = (wagon) => {
  return wagon && /^\d{8}$/.test(wagon);
};

const uploadExcel = (fileBuffer, targetPutId, dispatcherId) => {
  logger.info(`Обработка Excel-файла для бокса с ID: ${targetPutId}`);
  
  const workbook = XLSX.read(fileBuffer, { 
    type: 'buffer',
    cellDates: true,
    cellNF: false,
    cellText: false
  });

  const firstSheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[firstSheetName];
  const jsonData = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: null });

  if (jsonData.length <= 1) { // Проверяем, есть ли строки с данными
    logger.warn('Excel-файл пуст или содержит только заголовок.');
    // Возвращаем текущее состояние без изменений
    return { wagons: readFreshWagonsFile(), duplicates: [] };
  }

  const newWagonsFromExcel = jsonData
    .slice(1)
    .map(row => String(row?.[0] || '').trim())
    .filter(validateWagonNumber)
    .map(validWagonId  => {
      const timestamp = Date.now();
      // Создаем вагон сразу со всеми нужными полями
      return {
        id: validWagonId,
        put: targetPutId,
        poz_act: 1, // Временная позиция
        status: DEFAULT_STATUS,
        prop1: 1, 
        prop2: (targetPutId === 22) ? 11 : 0,
        prop3: 0,
        _timestamp: timestamp,

        // Добавляем все пары timestamp + id
        arrival_timestamp: timestamp,
        id_arrival_time: dispatcherId,

        poz_act_timestamp: timestamp,
        id_poz_act_time: dispatcherId,

        prop1_timestamp: timestamp,
        id_prop1_time: dispatcherId,

        prop2_timestamp: timestamp,
        id_prop2_time: dispatcherId,

        prop3_timestamp: timestamp,
        id_prop3_time: dispatcherId
      };
    });
  
  const existingWagons = readFreshWagonsFile();
  const existingWagonIds = new Set(existingWagons.map(wagon => wagon.id));

  const wagonsToAdd = [];
  const duplicateIds = [];

  newWagonsFromExcel.forEach(newWagon => {
    if (existingWagonIds.has(newWagon.id)) {
      duplicateIds.push(newWagon.id);
    } else {
      wagonsToAdd.push(newWagon);
    }
  });
  
  // Если нет новых вагонов для добавления, ничего не делаем и выходим
  if (wagonsToAdd.length === 0) {
    logger.info('Из Excel: нет новых вагонов для добавления.');
    return { wagons: existingWagons, duplicates: duplicateIds };
  }

  // Пересчитываем poz_act для новых вагонов, чтобы они добавились в конец списка
  const wagonsAlreadyInTargetBox = existingWagons.filter(w => w.put === targetPutId);
  let currentPosition = wagonsAlreadyInTargetBox.length + 1;
  wagonsToAdd.forEach(wagon => {
    wagon.poz_act = currentPosition++;
  });

  const updatedWagons = [
    ...existingWagons,
    ...wagonsToAdd
  ];

  // Вызываем единую функцию записи, которая сама вызовет assignPozAct
  writeWagonsFile(updatedWagons);
  
  logger.info(`Из Excel: ${duplicateIds.length} дубликатов, ${wagonsToAdd.length} новых вагонов для бокса ${targetPutId}. Всего вагонов: ${updatedWagons.length}`);

  // Возвращаем самое свежее состояние после записи
  return {
    wagons: readFreshWagonsFile(),
    duplicates: duplicateIds 
  };
};

const getWagonsList = async () => {
  try {
    // Шаг 1: Читаем основной файл, как и раньше.
    const wagons = readFreshWagonsFile();
    logger.info(`(getWagonsList) Прочитано ${wagons.length} вагонов из файла.`);

    // Шаг 2: Получаем актуальный список номеров вагонов из АСУ.
    // getArrivedWagonsList - это ваша функция, которая ходит в другую БД.
    const asuWagonNumbers = await getArrivedWagonsList();
    const asuWagonIds = new Set(asuWagonNumbers); // Превращаем в Set для быстрой проверки.
    logger.info(`(getWagonsList) Получено ${asuWagonIds.size} уникальных вагонов из АСУ.`);

    // Шаг 3: "Обогащаем" основной список вагонов новым флагом.
    const enrichedWagons = wagons.map(wagon => {
      // Если ID текущего вагона присутствует в списке из АСУ...
      if (asuWagonIds.has(wagon.id)) {
        // ...то мы создаем его копию и добавляем флаг isFromAsu: true.
        return { ...wagon, isFromAsu: true };
      }
      // Иначе просто возвращаем вагон как есть.
      return wagon;
    });

    logger.info(`(getWagonsList) Возвращено ${enrichedWagons.length} вагонов, данные из АСУ применены.`);
    
    // Возвращаем клиенту уже готовый, "умный" список.
    return enrichedWagons;

  } catch (error) {
    logger.error(`(getWagonsList) Произошла критическая ошибка при обогащении данных: ${error.message}`);
    // В случае ошибки с АСУ, лучше вернуть хотя бы основные данные.
    logger.warn(`(getWagonsList) Возвращаем данные только из файла wagons_new.json.`);
    return readFreshWagonsFile();
  }
};

const getWagonCount = () => {
  const wagons = readFreshWagonsFile();
  return wagons.length;
};

const getWagonPositions = () => {
  const wagons = readFreshWagonsFile();
  return wagons.map(wagon => ({ 
    id: wagon.id, 
    put: wagon.put,
    poz_act: wagon.poz_act,
    poz_plan: wagon.poz_plan,
    status: wagon.status
  }));
};

const getWagonProperties = () => {
  const wagons = readFreshWagonsFile();
  return wagons.map(wagon => ({
    id: wagon.id,
    prop1: wagon.prop1,
    prop2: wagon.prop2,
    prop3: wagon.prop3,
    prop4: wagon.prop4,
    prop5: wagon.prop5,
    prop6: wagon.prop6,
    prop7: wagon.prop7,
    prop8: wagon.prop8,
    prop9: wagon.prop9,
    prop10: wagon.prop10,
    prop11: wagon.prop11,
    prop12: wagon.prop12,
    prop13: wagon.prop13,
    prop14: wagon.prop14
  }));
};

const updateWagonPosition = (update) => { // Принимаем один объект 'update'
  const { id, put: newPut, newPosition } = update; // И деструктурируем его

  if (!validateWagonNumber(id) || !Number.isInteger(newPosition) || newPosition < 1) {
    throw new Error('Некорректные параметры');
  }
  
  const wagons = readFreshWagonsFile();
  const wagonIndex = wagons.findIndex(w => w.id === id);
  if (wagonIndex === -1) throw new Error('Вагон не найден');

  const wagonToMove = wagons[wagonIndex];
  
  // Обновляем и путь, и позицию
  if (typeof newPut === 'number') {
    wagonToMove.put = newPut;
  }
  wagonToMove.poz_act = newPosition - 0.5;
  wagonToMove.poz_act_timestamp = Date.now();
  wagonToMove._timestamp = Date.now();
  
  writeWagonsFile(wagons);
  return readFreshWagonsFile();
};


const bulkUpdateWagonPositions = (updates, dispatcherId) => {
  if (!dispatcherId) { throw new Error('Не указан ID диспетчера для операции'); }

  const cargoLookup = createCargoLookupMap();
  const wagons = readFreshWagonsFile();
  const wagonsMap = new Map(wagons.map(w => [w.id, w]));
  const timestamp = Date.now();
  
  // Используем глубокое копирование, это хорошая практика
  const oldStates = new Map(wagons.map(w => [w.id, JSON.parse(JSON.stringify(w))]));

  updates.forEach(update => {
    const { id, put: newPut, newPosition, isNew, prop2 } = update;
    const existingWagon = wagonsMap.get(id);

    if (existingWagon) {
        const oldState = oldStates.get(id);
        
        // --- СОЗДАЕМ РЕАЛЬНОЕ НОВОЕ СОСТОЯНИЕ ---
        const newState = { ...existingWagon }; // Копируем текущее
        Object.assign(newState, update);      // Применяем все изменения из update
        newState.put = newPut;
        
        const cargoType = cargoLookup.get(id) || 'Неизвестный груз';
        
        // --- ПРОСТО ВЫЗЫВАЕМ АНАЛИТИКУ С РЕАЛЬНЫМИ ДАННЫМИ ---
        // `front` можно передать как имя целевого пути, `recordTransition` сама разберется
        const frontName = PATH_NAMES_MAP[newPut] || `unknown_put_${newPut}`;
        recordTransition(oldState, newState, frontName, cargoType);

        // --- ПРИМЕНЯЕМ ИЗМЕНЕНИЯ К ОБЪЕКТУ ВАГОНА ---
        Object.assign(existingWagon, update);
        existingWagon.put = newPut;
        existingWagon.poz_act = newPosition - 0.5;
        existingWagon._timestamp = timestamp;
        existingWagon.poz_act_timestamp = timestamp;
        existingWagon.id_poz_act_time = dispatcherId;
        if (prop2 !== undefined) {
          existingWagon.prop2 = prop2;
          existingWagon.prop2_timestamp = timestamp;
          existingWagon.id_prop2_time = dispatcherId;
        }

    } else if (isNew) {
      // --- НАЧАЛО ИСПРАВЛЕНИЙ ДЛЯ НОВЫХ ВАГОНОВ ---
      logger.info(`Добавление нового вагона с АСУ. ID: ${id}, Диспетчер: ${dispatcherId}`);
      
      // 1. Создаем базовый шаблон
      const newWagon = {
        id: id,
        put: newPut,
        poz_act: newPosition - 0.5,
        poz: newPut,
        poz_old: newPut,
        poz_plan: 0,
        status: DEFAULT_STATUS,
        prop1: 1,
        prop2: 0, // Статус по умолчанию, будет перезаписан
        prop3: 0,
        _timestamp: timestamp,
        arrival_timestamp: timestamp,
        id_arrival_time: dispatcherId,
        poz_act_timestamp: timestamp,
        id_poz_act_time: dispatcherId,
        prop1_timestamp: timestamp,
        id_prop1_time: dispatcherId,
        prop2_timestamp: timestamp,
        id_prop2_time: dispatcherId,
        prop3_timestamp: timestamp,
        id_prop3_time: dispatcherId,
      };

      // 2. ГЛАВНОЕ: Копируем все свойства из объекта `update` поверх шаблона.
      // Это перезапишет `prop2: 0` на `prop2: 11`, если он пришел с фронта.
      Object.assign(newWagon, update);
      newWagon.poz_act = newPosition - 0.5;
      
      // 3. Добавляем вагон
      wagons.push(newWagon);
      wagonsMap.set(id, newWagon);
      
      // 4. Для нового вагона "старого состояния" не было, поэтому для аналитики
      // мы создаем фиктивное старое состояние с prop2 = 0
      const fakeOldState = { prop2: 0, put: null }; 
      const cargoType = cargoLookup.get(id) || 'Неизвестный груз';
      const frontName = PATH_NAMES_MAP[newWagon.put] || `unknown_put_${newWagon.put}`;
      recordTransition(fakeOldState, newWagon, frontName, cargoType);
      // --- КОНЕЦ ИСПРАВЛЕНИЙ ---
    }
  });

  writeWagonsFile(wagons);
  return { wagons: readFreshWagonsFile(), updatedCount: updates.length };
};

const clearWagons = () => {
  const wagons = readFreshWagonsFile();
  const remainingWagons = wagons.filter(wagon => wagon.put !== DEFAULT_POSITION);
  const removedCount = wagons.length - remainingWagons.length;
  if (removedCount > 0) {
    writeWagonsFile(remainingWagons);
  }
  return { wagons: remainingWagons, removedCount };
};

const clearRetiredWagons = () => {
  const wagons = readFreshWagonsFile();
  const remainingWagons = wagons.filter(wagon => wagon.put !== RETIRED_POSITION);
  const removedCount = wagons.length - remainingWagons.length;
  if (removedCount > 0) {
    writeWagonsFile(remainingWagons);
  }
  return { wagons: remainingWagons, removedCount };
};

const updateWagonProperties = (id, properties) => {
  logger.info(`Обновление свойств: id=${id}, properties=${JSON.stringify(properties)}`);
  if (!validateWagonNumber(id)) {
    throw new Error('Некорректный ID вагона');
  }
  const wagons = readFreshWagonsFile();
  const wagonIndex = wagons.findIndex(wagon => wagon.id === id);
  if (wagonIndex === -1) {
    throw new Error('Вагон не найден');
  }

  const prevState = { ...wagons[wagonIndex] };
  
  const timestamp = Date.now();
  // Оставляем только разрешенные для обновления свойства
  const validProperties = ['prop1', 'prop2', 'prop3', 'poz_plan', 'status'];
  
  const invalidProps = Object.keys(properties).filter(prop => !validProperties.includes(prop));
  if (invalidProps.length > 0) {
    throw new Error(`Некорректные свойства: ${invalidProps.join(', ')}`);
  }
  
  // Обновляем свойства и их timestamp
  Object.assign(wagons[wagonIndex], properties);

  // Обновляем timestamp для измененных пропов
  if (properties.hasOwnProperty('prop1')) wagons[wagonIndex]['prop1_timestamp'] = timestamp;
  if (properties.hasOwnProperty('prop2')) wagons[wagonIndex]['prop2_timestamp'] = timestamp;
  if (properties.hasOwnProperty('prop3')) wagons[wagonIndex]['prop3_timestamp'] = timestamp;
  
  wagons[wagonIndex]._timestamp = timestamp;

  const newState = wagons[wagonIndex];

  const frontName = PATH_NAMES_MAP[newState.put] || `unknown_put_${newState.put}`;
  recordTransition(prevState, newState, frontName);

  writeWagonsFile(wagons);
  logger.info(`Свойства вагона ${id} успешно записаны`);
  return wagons;
};

const bulkUpdateWagonProperties = (updates, dispatcherId) => {
  logger.info(`Пакетное обновление свойств. Диспетчер ID: ${dispatcherId}`);
  if (!dispatcherId) {
    throw new Error('Не указан ID диспетчера для операции');
  }

  const cargoLookup = createCargoLookupMap();

  const wagons = readFreshWagonsFile();
  const wagonsMap = new Map(wagons.map(w => [w.id, w]));
  // Запоминаем старые состояния ДО изменений
  const oldStates = new Map(wagons.map(w => [w.id, { ...w }]));
  const timestamp = Date.now();

  updates.forEach(update => {
    const id = update.wagonId || update.id;
    const properties = update.updates;

    if (!validateWagonNumber(id) || !wagonsMap.has(id)) {
      logger.warn(`Пропущен неверный ID в пакетном обновлении: ${id}`);
      return;
    }

    const wagonToUpdate = wagonsMap.get(id);
    // Получаем старое состояние вагона
    const oldState = oldStates.get(id); 
    const validProperties = ['prop1', 'prop2', 'prop3', 'poz_plan', 'status'];
    const validUpdates = {};

    for (const key of validProperties) {
      if (properties.hasOwnProperty(key)) {
        validUpdates[key] = properties[key];
      }
    }

    // Применяем изменения к объекту вагона
    Object.assign(wagonToUpdate, validUpdates);

    // Весь ваш код для обновления timestamp'ов (он правильный и остается)
    if (validUpdates.hasOwnProperty('prop1')) {
      wagonToUpdate['prop1_timestamp'] = timestamp;
      wagonToUpdate['id_prop1_time'] = dispatcherId;
    }
    if (validUpdates.hasOwnProperty('prop2')) {
      wagonToUpdate['prop2_timestamp'] = timestamp;
      wagonToUpdate['id_prop2_time'] = dispatcherId;
      const newProp2Value = validUpdates['prop2'];
      if (newProp2Value === 1) {
        wagonToUpdate['Grz_start_timestamp'] = timestamp;
        wagonToUpdate['id_grz_start_time'] = dispatcherId;
        logger.info(`Для вагона ${id} установлен статус ВГ. Записан Grz_start_timestamp.`);
      } else if (newProp2Value === 3) {
        wagonToUpdate['Grz_finish_timestamp'] = timestamp;
        wagonToUpdate['id_grz_finish_time'] = dispatcherId;
        logger.info(`Для вагона ${id} установлен статус ОВ. Записан Grz_finish_timestamp.`);
      }
    }
    if (validUpdates.hasOwnProperty('prop3')) {
      wagonToUpdate['prop3_timestamp'] = timestamp;
      wagonToUpdate['id_prop3_time'] = dispatcherId;
    }
    wagonToUpdate._timestamp = timestamp;

    // Вызываем функцию записи аналитики, сравнивая старое состояние с обновленным
    const cargoType = cargoLookup.get(id) || 'Неизвестный груз';

    // ШАГ 3: Передаем найденный cargoType в функцию
    const frontName = PATH_NAMES_MAP[wagonToUpdate.put] || `unknown_put_${wagonToUpdate.put}`;
    recordTransition(oldState, wagonToUpdate, frontName, cargoType);
  });

  writeWagonsFile(wagons);
  return readFreshWagonsFile();
};

const getAllWagonStates = () => {
  try {
    logger.info(`(State) Чтение файла состояния ${stateFilePath}`);
    // Проверяем, существует ли файл
    if (!fs.existsSync(stateFilePath)) {
        logger.warn(`(State) Файл ${stateFilePath} не найден. Возвращается пустой объект.`);
        return { update_token: new Date().toISOString(), wagons: [] };
    }
    const content = fs.readFileSync(stateFilePath, 'utf8');
    // Если файл пуст, возвращаем корректную пустую структуру
    const data = content.trim() ? JSON.parse(content) : { update_token: new Date().toISOString(), wagons: [] };
    
    return data;

  } catch (error) {
    logger.error(`(State) Ошибка чтения файла ${stateFilePath}: ${error.message}`);
    // В случае ошибки парсинга или другой проблемы, возвращаем пустую структуру с ошибкой
    return { update_token: new Date().toISOString(), wagons: [], error: error.message };
  }
};

const getFullWagonStates = () => {
  try {
    logger.info(`(State Full) Чтение полного файла состояния ${stateFullFilePath}`);
    if (!fs.existsSync(stateFullFilePath)) {
        logger.warn(`(State Full) Файл ${stateFullFilePath} не найден.`);
        return { update_token: new Date().toISOString(), wagons: [] };
    }
    const content = fs.readFileSync(stateFullFilePath, 'utf8');
    const data = content.trim() ? JSON.parse(content) : { update_token: new Date().toISOString(), wagons: [] };
    
    return data;

  } catch (error) {
    logger.error(`(State Full) Ошибка чтения файла ${stateFullFilePath}: ${error.message}`);
    return { update_token: new Date().toISOString(), wagons: [], error: error.message };
  }
};

const getStatusReports = () => {
    try {
        logger.info(`(Status Reports) Обработка полного файла ${stateFullFilePath}`);
        
        const stateData = getFullWagonStates();

        if (!stateData || !Array.isArray(stateData.wagons)) {
            logger.error(`(Status Reports) Некорректная структура данных из файла ${stateFullFilePath}`);
            return { filedData: [], cleanData: [] };
        }

        const filedData = [];
        const cleanData = [];

        // --- ИЗМЕНЕННАЯ ЛОГИКА ---
        // Теперь мы используем два независимых 'if' вместо 'if/else if'
        for (const wagon of stateData.wagons) {
            
            // 1. Если у вагона есть памятка на ПОДАЧУ, добавляем его в список поданных.
            if (wagon.pps_filed) {
                filedData.push(wagon);
            }

            // 2. Если у вагона есть памятка на УБОРКУ, добавляем его в список убранных.
            if (wagon.pps_clean) {
                cleanData.push(wagon);
            }
        }
        
        logger.info(`(Status Reports) Обработано: ${filedData.length} поданных, ${cleanData.length} убранных.`);
        return { filedData, cleanData };

    } catch (error) {
        logger.error(`(Status Reports) Критическая ошибка при генерации отчетов: ${error.message}`);
        return { filedData: [], cleanData: [] };
    }
};


// Новые методы для управления позициями внутри путей
const moveWagonUp = (id) => {
  const wagons = readFreshWagonsFile();
  const wagonIndex = wagons.findIndex(w => w.id === id);
  if (wagonIndex === -1) throw new Error('Вагон не найден');
  
  const currentPut = wagons[wagonIndex].put;
  const wagonsOnSamePut = wagons.filter(w => w.put === currentPut)
                                .sort((a, b) => a.poz_act - b.poz_act);
  
  const currentPosIndex = wagonsOnSamePut.findIndex(w => w.id === id);
  if (currentPosIndex > 0) {  // Если не первый в списке
    // Меняем местами poz_act с предыдущим вагоном
    const prevWagonId = wagonsOnSamePut[currentPosIndex - 1].id;
    const prevWagonIndex = wagons.findIndex(w => w.id === prevWagonId);
    
    const temp = wagons[wagonIndex].poz_act;
    wagons[wagonIndex].poz_act = wagons[prevWagonIndex].poz_act;
    wagons[prevWagonIndex].poz_act = temp;
    
    // Обновляем timestamp
    const timestamp = Date.now();
    wagons[wagonIndex].poz_act_timestamp = timestamp;
    wagons[prevWagonIndex].poz_act_timestamp = timestamp;
    wagons[wagonIndex]._timestamp = timestamp;
    wagons[prevWagonIndex]._timestamp = timestamp;
    
    writeWagonsFile(wagons);
  }
  return wagons;
};

const moveWagonDown = (id) => {
  const wagons = readFreshWagonsFile();
  const wagonIndex = wagons.findIndex(w => w.id === id);
  if (wagonIndex === -1) throw new Error('Вагон не найден');
  
  const currentPut = wagons[wagonIndex].put;
  const wagonsOnSamePut = wagons.filter(w => w.put === currentPut)
                                .sort((a, b) => a.poz_act - b.poz_act);
  
  const currentPosIndex = wagonsOnSamePut.findIndex(w => w.id === id);
  if (currentPosIndex < wagonsOnSamePut.length - 1) {  // Если не последний в списке
    // Меняем местами poz_act со следующим вагоном
    const nextWagonId = wagonsOnSamePut[currentPosIndex + 1].id;
    const nextWagonIndex = wagons.findIndex(w => w.id === nextWagonId);
    
    const temp = wagons[wagonIndex].poz_act;
    wagons[wagonIndex].poz_act = wagons[nextWagonIndex].poz_act;
    wagons[nextWagonIndex].poz_act = temp;
    
    // Обновляем timestamp
    const timestamp = Date.now();
    wagons[wagonIndex].poz_act_timestamp = timestamp;
    wagons[nextWagonIndex].poz_act_timestamp = timestamp;
    wagons[wagonIndex]._timestamp = timestamp;
    wagons[nextWagonIndex]._timestamp = timestamp;
    
    writeWagonsFile(wagons);
  }
  return wagons;
};

const setWagonPosition = (id, newPosition) => {
  if (!validateWagonNumber(id) || !Number.isInteger(newPosition) || newPosition < 1) {
    throw new Error('Некорректные параметры');
  }
  const wagons = readFreshWagonsFile();
  const wagonIndex = wagons.findIndex(w => w.id === id);
  if (wagonIndex === -1) throw new Error('Вагон не найден');

  const wagonToMove = wagons[wagonIndex];
  
  // Просто ставим дробную позицию. assignPozAct сделает все остальное.
  wagonToMove.poz_act = newPosition - 0.5;
  wagonToMove.poz_act_timestamp = Date.now();
  wagonToMove._timestamp = Date.now();
  
  writeWagonsFile(wagons);
  return readFreshWagonsFile();
};

const getWagonsOnPut = (put) => {
  if (!Number.isInteger(put) || put < 0 || put > MAX_POSITION) {
    throw new Error('Некорректный путь');
  }
  const wagons = readFreshWagonsFile();
  return wagons
    .filter(w => w.put === put)
    .sort((a, b) => a.poz_act - b.poz_act)
    .map(w => ({
      id: w.id,
      poz_act: w.poz_act,
      status: w.status,
      _timestamp: w._timestamp
    }));
};

const getHistoricalWagons = async (isoTimestamp) => {
  if (!isoTimestamp) throw new Error('Временная метка не предоставлена');
  
  const pool = new Pool(dbConfig);
  let client;

  try {
    logger.info(`(Wagondash) Поиск состояния в БД по времени: ${isoTimestamp}`);
    client = await pool.connect();

    const query = `
      SELECT data, created_at FROM client2.json_data
      ORDER BY abs(extract(epoch from created_at) - extract(epoch from $1::timestamptz))
      LIMIT 1;
    `;

    const result = await client.query(query, [isoTimestamp]);

    if (result.rows.length === 0) {
      logger.warn(`(Wagondash) Данные для времени ${isoTimestamp} не найдены.`);
      return null;
    }

    const foundTimestamp = result.rows[0].created_at;
    const historicalWagons = result.rows[0].data;
    logger.info(`(Wagondash) Найдена запись от ${foundTimestamp.toISOString()} с ${historicalWagons.length} вагонами.`);

    return { wagons: historicalWagons, timestamp: foundTimestamp.toISOString() };

  } catch (error) {
    logger.error(`(Wagondash) Ошибка при получении исторических данных из БД: ${error.message}`);
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }
};

const getLatestHistoryPoints = async (count = 5) => {
  const limit = parseInt(count, 10);
  if (isNaN(limit) || limit <= 0) {
    throw new Error('Параметр "count" должен быть положительным числом.');
  }

  const pool = new Pool(dbConfig);
  let client;

  try {
    logger.info(`(Wagondash) Запрос последних ${limit} сохранений из БД...`);
    client = await pool.connect();

    const query = `
      SELECT id_data, created_at 
      FROM client2.json_data
      ORDER BY created_at DESC
      LIMIT $1;
    `;

    const result = await client.query(query, [limit]);

    if (result.rows.length === 0) {
      logger.warn(`(Wagondash) В базе нет ни одного сохранения.`);
      return [];
    }
    
    const historyPoints = result.rows.map(row => ({
      id: row.id_data,
      timestamp: row.created_at.toISOString()
    }));
    
    logger.info(`(Wagondash) Найдено ${historyPoints.length} последних сохранений.`);
    return historyPoints;

  } catch (error) {
    logger.error(`(Wagondash) Ошибка при получении списка последних сохранений из БД: ${error.message}`);
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }
};

const getArrivedWagonsList = async () => {
  // 1. Загружаем конфигурацию ПОЛНОСТЬЮ
  const dbConnections = require('./config_db.json').connections;
  // 2. Создаем пул подключения, используя данные ИМЕННО для client1
  const pool = new Pool(dbConnections.client1); 
  
  let client;

  try {
    logger.info(`(Wagondash) Запрос списка наличных вагонов из 'client1.t_data_rinf'`);
    client = await pool.connect();

    const queryText = `
      SELECT DISTINCT wagon_number 
      FROM client1.t_data_put1_76 
      WHERE wagon_number IS NOT NULL
    `;
    
    const { rows } = await client.query(queryText);
    
    const wagonNumbers = rows.map(row => String(row.wagon_number));
    
    logger.info(`(Wagondash) Из 'client1.t_data_rinf' получено ${wagonNumbers.length} уникальных номеров вагонов.`);
    return wagonNumbers;

  } catch (error) {
    logger.error(`(Wagondash) Ошибка при получении списка вагонов из 'client1.t_data_rinf': ${error.message}`);
    throw error;
  } finally {
    if (client) client.release();
    // Важно закрывать пул, который мы создали локально в этой функции
    await pool.end();
  }
};

module.exports = {
  uploadExcel,
  getWagonsList,
  updateWagonPosition,
  bulkUpdateWagonPositions,
  clearWagons,
  clearRetiredWagons,
  updateWagonProperties,
  getWagonCount,
  getWagonPositions,
  getWagonProperties,
  moveWagonUp,
  moveWagonDown,
  setWagonPosition,
  getWagonsOnPut,
  saveToDatabase,
  getHistoricalWagons,
  getLatestHistoryPoints,
  getArrivedWagonsList,
  getAllWagonStates,
  bulkUpdateWagonProperties,
  getStatusReports
};