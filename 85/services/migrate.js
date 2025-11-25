const fs = require('fs');

const filePath = './wagons_new.json';
const backupFilePath = './wagons_new.json.bak';

console.log('Запуск миграции данных...');

if (!fs.existsSync(filePath)) {
  console.error('Файл wagons_new.json не найден. Нечего мигрировать.');
  process.exit(1);
}

try {
  // 1. Создаем резервную копию
  fs.copyFileSync(filePath, backupFilePath);
  console.log(`Резервная копия создана: ${backupFilePath}`);

  // 2. Читаем данные
  const rawData = fs.readFileSync(filePath, 'utf-8');
  const wagons = JSON.parse(rawData);
  console.log(`Загружено ${wagons.length} вагонов для конвертации.`);

  const convertedWagons = wagons.map(wagon => {
    // --- Конвертация ---
    const newWagon = {
      // Сохраняем все существующие поля, кроме старых пропов
      id: wagon.id,
      put: wagon.put,
      poz: wagon.poz,
      poz_old: wagon.poz_old,
      poz_act: wagon.poz_act,
      poz_act_timestamp: wagon.poz_act_timestamp,
      poz_plan: wagon.poz_plan,
      status: wagon.status,
      _timestamp: wagon._timestamp,
    };

    // prop1
    if (wagon.prop1) newWagon.prop1 = 1; // ПВ
    else if (wagon.prop7) newWagon.prop1 = 2; // ПЛ
    else newWagon.prop1 = 0;

    // prop3 (Ремонт) - имеет приоритет
    if (wagon.prop4 || wagon.prop2) newWagon.prop3 = 1; // Р
    else if (wagon.prop5 || wagon.prop6) newWagon.prop3 = 2; // УР
    else newWagon.prop3 = 0;

    // prop2 (Операции) - только если не в ремонте
    if (newWagon.prop3 !== 0) {
        newWagon.prop2 = 0; // Если в ремонте, операция сбрасывается
    } else {
        if (wagon.prop10) newWagon.prop2 = 1;      // ВГ
        else if (wagon.prop8) newWagon.prop2 = 2;  // ЗП
        else if (wagon.prop14) newWagon.prop2 = 3; // ОВ
        else if (wagon.prop3) newWagon.prop2 = 4;  // ПП
        else if (wagon.prop9) newWagon.prop2 = 5;  // УП
        else if (wagon.prop11) newWagon.prop2 = 6; // ПО
        else if (wagon.prop12) newWagon.prop2 = 7; // ПГ
        else if (wagon.prop13) newWagon.prop2 = 8; // УГ
        else newWagon.prop2 = 0;
    }
    
    // Добавляем таймстемпы для новых пропов
    newWagon.prop1_timestamp = wagon.prop1_timestamp || wagon.prop7_timestamp || Date.now();
    newWagon.prop2_timestamp = wagon.prop2_timestamp || Date.now();
    newWagon.prop3_timestamp = wagon.prop3_timestamp || Date.now();

    return newWagon;
  });

  // 3. Сохраняем конвертированный файл
  fs.writeFileSync(filePath, JSON.stringify(convertedWagons, null, 2), 'utf-8');
  console.log(`Миграция завершена! ${convertedWagons.length} вагонов успешно конвертированы и сохранены в ${filePath}.`);

} catch (error) {
  console.error('Ошибка во время миграции:', error);
  // В случае ошибки восстанавливаем из бэкапа
  fs.copyFileSync(backupFilePath, filePath);
  console.log('Файл восстановлен из резервной копии.');
}