const path = require('path');

module.exports = {
  // Конфигурация для сервера 50070
  server50070: {
    port: 50070,
    baseSoapServer: 'http://94.125.52.125:55556',
    jsonSaveDir: '/home/esat/services/jsontoesat',
    invoiceStorageDir: '/home/esat/services/invoice_storage',
    newInvoiceNmtpResultFile: '/home/esat/services/invoice/new_invoice_results_nmtp.json',
    newInvoiceAtResultFile: '/home/esat/services/invoice/new_invoice_results_at.json',
    jsonFileNames: {
      attis: 'responce_disloc_attis.json',
      ut_emd: 'responce_disloc_ut_emd.json',
      gut_emd: 'responce_disloc_gut_emd.json',
      at_emd: 'response_disloc_at_emd.json',
      nmtp: 'responce_disloc_nmtp.json',
      zag_nmtp: 'zag_nmtp.json',
      zag_attis: 'zag_attis.json',
      pps_nmtp: 'pps_nmtp.json',
      pps_attis: 'pps_attis.json'
    },
    newInvoiceResultFile: '/home/esat/services/new_invoice_result.json'
  },

  // Конфигурация для сервера 50080 (DB Service)
  server50080: {
    port: 50080,
    scriptDir: '/home/esat/services/db',
    venvPath: path.join('/home/esat/services/db', '.venv')
  },
  
  // Конфигурация базы данных (используется сервером 50080)
  database: {
    user: 'vectorinn',
    host: 'localhost',
    database: 'esat',
    password: 'Vect@109',
    port: 6432,
    client_encoding: 'utf8'
  },
  
  // Общая конфигурация для логгирования
  logging: {
    logDir: path.join(__dirname, '..', 'logs'), // папка logs в корне проекта
    logLevel: 'info',
    timestampFormat: 'YYYY-MM-DD HH:mm:ss',
    
    // Настройка ротации
    rotation: {
      datePattern: 'YYYY-MM-DD', // Формат даты в имени файла
      maxSize: '5m',             // Макс. размер файла (5 мегабайт), после чего будет создан новый
      maxFiles: '3d',            // Хранить логи за последние 7 дней
      zippedArchive: true        // Сжимать старые логи в .gz архивы
    }
  }
};