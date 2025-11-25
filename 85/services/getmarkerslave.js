// getmarkerslave.js
const path = require('path');
const fs = require('fs');
const stationsData = require(path.resolve(__dirname, './stations.json'));

// Function to read the most recent valid JSON file
function readJsonFile() {
  const directoryPath = path.resolve(__dirname, './jsontoesatm');
  try {
    const files = fs.readdirSync(directoryPath).filter(file => file.match(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.json$/));

    if (files.length === 0) {
      throw new Error('No JSON files found in jsontoesatm directory');
    }

    const fileTimestamps = files.map(file => {
      const match = file.match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})\.json$/);
      if (!match) return { file, timestamp: new Date(0) };
      const [, year, month, day, hour, minute, second] = match;
      const timestamp = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
      return { file, timestamp: isNaN(timestamp.getTime()) ? new Date(0) : timestamp };
    });

    const sortedFiles = fileTimestamps.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

    console.log('Last 4 JSON files and timestamps:');
    sortedFiles.slice(0, 4).forEach(({ file, timestamp }) => {
      const minutesAgo = Math.round((Date.now() - timestamp.getTime()) / 1000 / 60);
      console.log(`File: ${file}, Timestamp: ${timestamp.toISOString()} (approx. ${minutesAgo} minutes ago)`);
    });

    let validFile = null;
    let validFilePath = null;
    let validFileTimestamp = null;
    const maxAttempts = 6;

    for (let i = 0; i < Math.min(maxAttempts, sortedFiles.length); i++) {
      const { file, timestamp } = sortedFiles[i];
      const filePath = path.join(directoryPath, file);

      console.log(`Checking file: ${file}`);
      try {
        const rawData = fs.readFileSync(filePath);
        const jsonData = JSON.parse(rawData);

        if (jsonData.status === 'success' && jsonData.data?.getReferenceSPV4664Response && 
            Array.isArray(jsonData.data.getReferenceSPV4664Response.vagons)) {
          validFile = file;
          validFilePath = filePath;
          validFileTimestamp = timestamp;
          break;
        } else {
          console.log(`Invalid file: ${file}, Error: ${jsonData.message || 'Missing or invalid vagons array'}`);
        }
      } catch (error) {
        console.log(`Invalid file: ${file}, Error: Failed to read or parse JSON (${error.message})`);
      }
    }

    if (!validFile) {
      throw new Error(`No valid JSON file found in the last ${maxAttempts} files`);
    }

    const minutesAgo = Math.round((Date.now() - validFileTimestamp.getTime()) / 1000 / 60);
    console.log(`Selected latest valid JSON file: ${validFile}`);
    console.log(`File timestamp: ${validFileTimestamp.toISOString()} (approx. ${minutesAgo} minutes ago)`);

    const rawData = fs.readFileSync(validFilePath);
    const jsonData = JSON.parse(rawData);
    return jsonData.data.getReferenceSPV4664Response.vagons;
  } catch (error) {
    console.error(`Error reading JSON file: ${error.message}`);
    throw new Error('Failed to read or parse JSON file');
  }
}

// Collapse duplicates by STAN_OP and INDEX_POEZD (NOM_POEZD был)
function getUniqueWagons(wagons) {
    const uniqueMap = new Map();
    wagons.forEach(wagon => {
        const key = `${wagon.STAN_OP}_${wagon.INDEX_POEZD}`;
        if (!uniqueMap.has(key)) {
            let displayIndex = wagon.INDEX_POEZD;
            // Обрезаем только если строка имеет ровно 15 символов
            if (displayIndex.length === 15) {
                displayIndex = displayIndex.substring(6, 9); // 6-8 символы (3 символа)
            }
            uniqueMap.set(key, {
                name: wagon.STAN_OP,
                index: displayIndex,
                info: [wagon.VES_GRZ, wagon.KOL_ZPU, wagon.KOD_GRZ_UCH],
                status: wagon.KOP_VMD || '0'
            });
        }
    });
    return Array.from(uniqueMap.values());
}

// Filter stations by station code (esr:user)
function filterStationsByCodes(codes) {
  return stationsData.features.filter((feature) =>
    codes.some(codeInfo => codeInfo.name === feature.properties['esr:user'])
  );
}

// Create HTML for marker
function createMarkerHtml(marker) {
  return `
    <div style="position: relative; background: #3367D6; color: white; font-family: Arial, sans-serif; padding: 2px; border-radius: 3px;">
      <div style="position: absolute; left: 0; bottom: -4px; width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-top: 5px solid #3367D6;"></div>
      ${marker.title}
      <div style="position: absolute; right: 0; top: 0; width: 10px; height: 10px; background-color: ${marker.color}; border-radius: 2px;"></div>
    </div>`;
}

module.exports = {
  getMarkersData: function(group, offsetDays = 0) {
    const inTransitStatuses = ['на ходу', 'в ходу', 'в движении', 'в пути', 'На ходу', 'В ходу', 'В движении', 'В пути', 'НА ХОДУ', 'В ХОДУ', 'В ДВИЖЕНИИ', 'В ПУТИ'];
    const stoppedStatuses = ['остановлен', 'брошен', 'Остановлен', 'Брошен', 'БРОШЕН', 'брос', 'Брос', 'БРОС', 'брос.', 'Брос.', 'БРОС.', 'бросание', 'Бросание', 'БРОСАНИЕ'];

    const wagons = readJsonFile();
    const codesWithInfo = getUniqueWagons(wagons).filter(item => item.name && item.info);
    const filteredStations = filterStationsByCodes(codesWithInfo);

    return filteredStations.map((feature) => {
      const codeInfo = codesWithInfo.find(ci => ci.name === feature.properties['esr:user']);
      const status = codeInfo?.status?.toLowerCase() || '';
      
      const statusColor = inTransitStatuses.includes(status)
        ? 'green'
        : stoppedStatuses.includes(status)
        ? 'red'
        : 'grey';

      return {
        latlng: [feature.geometry.coordinates[1], feature.geometry.coordinates[0]],
        title: `${codeInfo?.index}, ${feature.properties.name}`,
        info: codeInfo?.info || ['', '', ''],
        status: codeInfo?.status || '',
        group: group,
        color: statusColor,
        html: createMarkerHtml({
          ...codeInfo,
          title: `${codeInfo?.index}, ${feature.properties.name}`,
          color: statusColor
        }),
        popupContent: `
          <div style="background: white; color: black; font-family: Arial, sans-serif; padding: 5px; border-radius: 4px; border: 1px solid #ccc; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);">
            <p style="margin: 0; padding: 4px 0;">Вес груза: ${codeInfo?.info[0]}</p>
            <hr style="border: 0; border-top: 1px solid #ccc; margin: 4px 0;">
            <p style="margin: 0; padding: 4px 0;">Количество : ${codeInfo?.info[1]}</p>
            <hr style="border: 0; border-top: 1px solid #ccc; margin: 4px 0;">
            <p style="margin: 0; padding: 4px 0;">Код груза: ${codeInfo?.info[2]}</p>
          </div>
        `
      };
    });
  }
};