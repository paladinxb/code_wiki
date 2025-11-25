// cameraMapping.js

const mapping = {
  // --- Правила для запросов по НОМЕРУ ВАГОНА ---
  number: {
    1: { // Путь 1
      1: { mode: 'base', cameras: [73, 76] },  // Ключ - число 1
      2: { mode: 'add', cameras: [] },        // Ключ - число 2
      3: { mode: 'replace', cameras: [] }     // Ключ - число 3
    },
    2: { // Путь 2
      1: { mode: 'base', cameras: [74] },
      2: { mode: 'add', cameras: [86] },
      3: { mode: 'replace', cameras: [] }
    }
  },

  // --- Правила для запросов по ВРЕМЕНИ ---
  time: {
    1: { // Путь 1
      1: { mode: 'base', cameras: [73, 76] },
      2: { mode: 'add', cameras: [] },
      3: { mode: 'replace', cameras: [] }
    },
    2: { // Путь 2
      1: { mode: 'base', cameras: [74] },
      2: { mode: 'add', cameras: [86] },
      3: { mode: 'replace', cameras: [] }
    }
  }
};

module.exports = mapping;