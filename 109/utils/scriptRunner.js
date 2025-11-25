const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const util = require('util');
const config = require('../config/config');

const execPromise = util.promisify(exec); 

// Выполнение python скриптов в виртуальном окружении .venv
const executePythonScript = (scriptName, logger) => {
    return new Promise((resolve, reject) => {
        const { scriptDir, venvPath } = config.server50080;
        const scriptPath = path.join(scriptDir, scriptName);

        if (!fs.existsSync(scriptPath)) {
            const errorMsg = `Скрипт не найден: ${scriptPath}`;
            logger.error(errorMsg);
            // Создаем новый объект Error для консистентности
            return reject(new Error(errorMsg));
        }

        logger.info(`Запуск скрипта: ${scriptPath}`);

        const command = `
            cd ${scriptDir} && 
            source ${venvPath}/bin/activate && 
            python ${scriptPath} && 
            deactivate
        `;

        exec(command, { shell: '/bin/bash', maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
            if (error) {
                logger.error(`Ошибка выполнения скрипта ${scriptName}: ${error.message}`, { stderr });
                // Node.js автоматически добавляет к нему stdout и stderr, 
                return reject(error);
            }
            if (stderr) {
                logger.warn(`Скрипт ${scriptName} выполнен с предупреждениями.`, { stderr });
            } else {
                logger.info(`Скрипт ${scriptName} успешно выполнен.`);
            }
            resolve({ stdout, stderr });
        });
    });
};

module.exports = { executePythonScript };