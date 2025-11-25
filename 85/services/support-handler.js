// /opt/myserver/services/support-handler.js

const fs = require('fs');
const path = require('path');

const ticketsFilePath = path.join(__dirname, 'support_tickets.json');
const MAX_MESSAGE_LENGTH = 1000;

// Простая синхронная функция чтения
const readTicketsFile = () => {
    try {
        if (!fs.existsSync(ticketsFilePath)) {
            return [];
        }
        const content = fs.readFileSync(ticketsFilePath, 'utf-8');
        return JSON.parse(content);
    } catch (error) {
        console.error('Ошибка чтения файла тикетов:', error);
        return []; // В случае ошибки парсинга возвращаем пустой массив
    }
};

// Простая синхронная функция записи. Без блокировок.
const writeTicketsFile = (data) => {
    try {
        fs.writeFileSync(ticketsFilePath, JSON.stringify(data, null, 2));
    } catch (error) {
        console.error('Ошибка записи в файл тикетов:', error);
        // Выбрасываем ошибку, чтобы app.js мог ее поймать
        throw new Error('Ошибка сервера при записи данных.');
    }
};

// Функция создания тикета. Теперь она тоже полностью синхронная.
const createTicket = (username, message, pageUrl) => {
    if (message.length > MAX_MESSAGE_LENGTH) {
        throw new Error(`Сообщение слишком длинное. Максимальная длина: ${MAX_MESSAGE_LENGTH} символов.`);
    }

    // 1. Читаем все существующие тикеты
    const allTickets = readTicketsFile();

    // 2. Находим максимальный номер среди существующих тикетов
    let maxNumber = 0;
    for (const ticket of allTickets) {
        if (ticket.number && ticket.number > maxNumber) {
            maxNumber = ticket.number;
        }
    }
    
    // 3. Новый номер будет на 1 больше максимального
    const newTicketNumber = maxNumber + 1;

    // 4. Создаем объект нового тикета, добавляя в него номер
    const newTicket = {
        number: newTicketNumber, // <-- НАШ НОВЫЙ НОМЕР
        id: new Date().toISOString().replace(/[:.]/g, '-'),
        username: username,
        message: message,
        status: 'new',
        createdAt: new Date().toISOString(),
        pageUrl: pageUrl,
        extra2: null,
        extra3: null
    };

    // 5. Добавляем новый тикет в массив и сохраняем
    allTickets.push(newTicket);
    writeTicketsFile(allTickets);
    
    return newTicket;
};

// Функция получения всех тикетов. Тоже синхронная.
const getAllTickets = () => {
    const tickets = readTicketsFile();
    return tickets.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
};

// Экспортируем только то, что нужно. Rate Limiter'а больше нет.
module.exports = { createTicket, getAllTickets };