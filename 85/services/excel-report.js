const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs').promises; 
const fsSync = require('fs'); // Обычный fs для синхронных операций, если понадобятся

const { Pool } = require('pg');
const XLSX = require('xlsx');
const dbConfig = require('./config_db.json').connections.client2;
const { createLogger } = require('./logger');

const logger = createLogger('excel-report');

async function generatePostReport() {
    logger.info('Запрос на генерацию Excel-отчета "post"');
    const pool = new Pool(dbConfig);
    let client;
    let wagonsData = [];
    try {
        client = await pool.connect();
        const query = `SELECT data FROM client2.json_data ORDER BY created_at DESC LIMIT 1;`;
        const result = await client.query(query);
        if (result.rows.length > 0) {
            wagonsData = result.rows[0].data;
            logger.info(`Найдено ${wagonsData.length} вагонов в последнем сохранении.`);
        } else {
            logger.warn('В базе данных нет сохраненных состояний для отчета.');
        }
    } catch (dbError) {
        logger.error(`Ошибка при получении данных из БД для отчета: ${dbError.message}`);
        throw new Error('Ошибка базы данных при формировании отчета.');
    } finally {
        if (client) client.release();
        await pool.end();
    }
    const reportData = wagonsData.map(wagon => ({
        'Номер вагона': wagon.id, 'Путь (ID)': wagon.put, 'Позиция': wagon.poz_act,
        'Тип ПВ': wagon.prop1 ? 'Да' : 'Нет', 'Тип ПЛ': wagon.prop7 ? 'Да' : 'Нет',
        'Статус': wagon.status || 'active'
    }));
    const worksheet = XLSX.utils.json_to_sheet(reportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'WagonsReport');
    worksheet['!cols'] = [
        { wch: 15 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 15 }
    ];
    const excelBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' });
    logger.info('Excel-буфер для отчета "post" успешно создан.');
    return excelBuffer;
}


// --- НАЧАЛО ОБНОВЛЕННОЙ ФУНКЦИИ ---
/**
 * Запускает Python-скрипт, дожидается создания файла, читает его и возвращает как буфер.
 * @returns {Promise<Buffer>}
 */
function generateGutReportFromPy() {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join('/opt/myserver', 'scripts', 'gut_report.py');
    const outputDir = path.join('/opt/myserver', 'scripts', 'output');
    logger.info(`Запуск Python-скрипта: ${scriptPath}`);

    const pythonProcess = spawn('python3', [scriptPath]);
    
    // Собираем выводы ошибок из stderr, чтобы было что показать в случае проблемы
    let stderrOutput = '';
    pythonProcess.stderr.on('data', (data) => {
      const errorLine = data.toString();
      stderrOutput += errorLine;
      logger.error(`Ошибка из gut_report.py: ${errorLine}`);
    });

    // Когда скрипт завершает работу
    pythonProcess.on('close', async (code) => {
      if (code === 0) {
        logger.info('Скрипт gut_report.py успешно выполнен.');
        
        try {
          
          // 1. Читаем все файлы в директории output
          const files = await fs.readdir(outputDir);

          // 2. Находим самый новый .xlsx файл, созданный скриптом
          const xlsxFiles = files
            .filter(file => file.endsWith('.xlsx') && file.startsWith('Отчет_по_ГУТ-2'))
            .map(file => ({
              name: file,
              // Используем синхронный stat, так как это происходит внутри одного async потока
              time: fsSync.statSync(path.join(outputDir, file)).mtime.getTime()
            }))
            .sort((a, b) => b.time - a.time); // Сортируем по времени изменения (самый новый - первый)
            
          if (xlsxFiles.length === 0) {
            throw new Error('Python-скрипт выполнился, но не создал Excel-файл в папке output.');
          }
          
          const latestFile = xlsxFiles[0].name;
          const reportPath = path.join(outputDir, latestFile);
          
          // 3. Читаем найденный файл в буфер
          logger.info(`Чтение сгенерированного отчета: ${reportPath}`);
          const reportBuffer = await fs.readFile(reportPath);
          
          // 4. (Опционально) Удаляем файл после прочтения
          // await fs.unlink(reportPath);
          // logger.info(`Временный файл отчета удален: ${reportPath}`);
          
          // 5. Возвращаем буфер
          resolve(reportBuffer);

        } catch (fileError) {
          logger.error(`Ошибка обработки файла после выполнения скрипта: ${fileError.message}`);
          reject(fileError);
        }

      } else {
        const errorMessage = `Скрипт gut_report.py завершился с кодом ошибки: ${code}. Лог: ${stderrOutput}`;
        logger.error(errorMessage);
        reject(new Error(errorMessage));
      }
    });

    // Обработка ошибок самого запуска процесса
    pythonProcess.on('error', (err) => {
      logger.error(`Не удалось запустить процесс gut_report.py: ${err.message}`);
      reject(err);
    });
  });
}


module.exports = {
    generatePostReport,
    generateGutReportFromPy
};