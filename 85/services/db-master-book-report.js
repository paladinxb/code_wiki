// для отчета бота на 109 по книге ситуаций ГУТ-2
const { Pool } = require('pg');
const { connections: { client2 } } = require('./config_db.json');

const pool = new Pool(client2);

async function getFormattedWagonStats() {
  try {
    const { rows } = await pool.query(`
      SELECT data, created_at FROM client2.json_data 
      ORDER BY created_at DESC LIMIT 1
    `);

    if (!rows.length) {
      return {
        status: 404,
        response: { error: 'Нет данных' }
      };
    }

    const createdAt = rows[0].created_at;
    const formattedDate = formatDateTime(createdAt);
    
    let wagons = rows[0].data || [];

    // Гарантируем, что работаем с массивом
    if (!Array.isArray(wagons)) {
        wagons = [wagons];
    }

    const filteredWagons = wagons.filter(wagon => wagon.poz !== 39); //убираем вагоны из поля "выбывшие"

    const stats = {
      last_update: formattedDate,
      total_wagons: 0,
      loaded_inn: 0,
      loaded_out: 0,
      empty_clean: 0,
      empty_vagonnik: 0,
      empty_priem: 0,
      empty_exit: 0,
      load: 0,
      load_priem: 0,
      repair_soft: 0,
      repair_hard: 0,
    };

    // Теперь итерация идёт по отфильтрованному массиву.
    filteredWagons.forEach(wagon => {
      stats.total_wagons++;
      if (wagon.prop2 === 1) stats.loaded_inn++; //ГР - груженый вагон заехал на трриторию предприятия
      if (wagon.prop2 === 2) stats.empty_clean++ // ЗП - зачистка порожнего
      if (wagon.prop2 === 3) stats.empty_vagonnik++ // ОВ осмотр вагонником
      if (wagon.prop2 === 4) stats.empty_priem++ // ПП - приемка порожнего
      if (wagon.prop2 === 5) stats.empty_exit++ // УП - уборка порожнего
      if (wagon.prop2 === 6) stats.load++ // ПО - погрузка
      if (wagon.prop2 === 7) stats.load_priem++ // ПГ - приемка груженого
      if (wagon.prop2 === 8) stats.loaded_out++ // УГ - уборка груженого
      if (wagon.prop2 === 9) stats.repair_soft++; //желтый ремонт
      if (wagon.prop2 === 10) stats.repair_hard++; // красный ремонт
      if (wagon.prop2 === 98) stats.repair_hard++; //чужой порожний
      if (wagon.prop2 === 99) stats.repair_hard++; //чужой груженый
    });

    return {
      status: 200,
      response: stats
    };
  } catch (err) {
    // В блок finally больше нет необходимости, так как мы не закрываем пул.
    return {
      status: 500,
      response: { error: err.message }
    };
  }
}

// Функция для форматирования даты и времени (без изменений)
function formatDateTime(date) {
  if (!date) return 'дата неизвестна';
  
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return 'некорректная дата';
    
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    
    return `${day}.${month}.${year} ${hours}:${minutes}`;
  } catch (e) {
    console.error('Ошибка форматирования даты:', e);
    return 'ошибка даты';
  }
}

module.exports = { getFormattedWagonStats };