// /home/esat/services/workflow-definition.js

const WORKFLOW = {
    schedule: '*/10 * * * *', // Запуск каждые 10 минут
    stateFile: '/home/esat/services/orchestrator-state.json',
    pythonScriptsPath: '/home/esat/services/db',

    tasks: {
        // === ЭТАП 1: Скачивание данных (Запуск Python напрямую) ===
        // Раньше это пытались делать через API, но скрипты лежат тут же, 
        // поэтому запускаем их напрямую. Это надежнее.
        
        'db_process_attis': { 
            type: 'script', 
            path: 'vect_etr_att.py', 
            pythonExecutable: '/home/esat/services/db/.venv/bin/python', 
            dependencies: [] 
        },
        'db_process_nmtp': { 
            type: 'script', 
            path: 'vect_etr_nmtp.py', 
            pythonExecutable: '/home/esat/services/db/.venv/bin/python', 
            dependencies: [] 
        },
        'db_process_emd_at': { 
            type: 'script', 
            path: 'vect_emd_at.py', 
            pythonExecutable: '/home/esat/services/db/.venv/bin/python', 
            dependencies: [] 
        },
        'db_process_emd_ut': { 
            type: 'script', 
            path: 'vect_emd_ut.py', 
            pythonExecutable: '/home/esat/services/db/.venv/bin/python', 
            dependencies: [] 
        },
        'db_process_emd_gut': { 
            type: 'script', 
            path: 'vect_emd_gut.py', 
            pythonExecutable: '/home/esat/services/db/.venv/bin/python', 
            dependencies: [] 
        },

        // === ЭТАП 2: Обновление справочников ===
        'update_sp_vector': { 
            type: 'script', 
            path: 'update_sp.py', 
            pythonExecutable: '/home/esat/services/db/.venv/bin/python', 
            dependencies: [
                'db_process_attis', 'db_process_nmtp', 'db_process_emd_at', 
                'db_process_emd_ut', 'db_process_emd_gut'
            ] 
        },

        // === ЭТАП 3: Перенос данных в чистовик (d_data) ===
        'VECTOR_D_DATA': {
            type: 'script',
            path: 'vect_d_data.py',
            pythonExecutable: '/home/esat/services/db/.venv/bin/python',
            dependencies: ['update_sp_vector']
        },

        // === ЭТАП 4: Отчеты ===
        'report_filed': {
            type: 'script',
            path: 'up_filed_pps.py',
            pythonExecutable: '/home/esat/services/db/.venv/bin/python',
            dependencies: ['VECTOR_D_DATA']
        },
        'report_clean': {
            type: 'script',
            path: 'up_clean_pps.py',
            pythonExecutable: '/home/esat/services/db/.venv/bin/python',
            dependencies: ['report_filed']
        }
    }
};

module.exports = WORKFLOW;