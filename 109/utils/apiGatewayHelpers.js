const extractErrorDetails = (error) => {
    if (!error.response?.data) return error.message;
    if (typeof error.response.data === 'object') return JSON.stringify(error.response.data);
    return Buffer.isBuffer(error.response.data)
      ? error.response.data.toString('utf-8')
      : String(error.response.data);
};
  
function cleanJsonString(str) {
    if (typeof str !== 'string') return '';
    return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}
  
const isValidInvoiceNumber = (num) => num && typeof num === 'string' && /^\d{10}$/.test(num);
  
const parseSoapResponse = async (data, logger) => {
    if (typeof data !== 'object' || data === null) {
      if (Buffer.isBuffer(data)) {
        data = data.toString('utf-8');
      }
      if (typeof data === 'string') {
        try {
          data = JSON.parse(cleanJsonString(data));
          logger.info(`Строковый ответ успешно распарсен как JSON`);
        } catch (parseError) {
          logger.error(`Ошибка парсинга JSON: ${parseError.message}`);
          throw new Error('Невалидный JSON в ответе сервиса');
        }
      } else {
        throw new Error('Ответ сервиса не является объектом JSON');
      }
    }
    return data;
};

// Экспортируем все функции
module.exports = {
    extractErrorDetails,
    cleanJsonString,
    isValidInvoiceNumber,
    parseSoapResponse
};