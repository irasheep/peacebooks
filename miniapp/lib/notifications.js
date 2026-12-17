const USERS = "699ad636-991e-4325-a2e4-0c1d8bfd0335";
const LOANS = "05e6acc7-f747-4fa1-af9c-affdbf2c3f28";
const TIME_ZONE = "Europe/Belgrade";
const REMINDER = "Reminder 7d Sent";

function richTextValue(property) {
    return (property?.rich_text || []).map(item => item.plain_text || item.text?.content || "").join("").trim();
}

function readerName(user) {
    const name = [user.first_name, user.last_name].filter(Boolean).join(" ");
    return [name, user.username ? "@" + user.username : ""].filter(Boolean).join(" · ") || "Читатель";
}

function localDay(value) {
    if (!value) return null;
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const d = Date.parse(value + "T00:00:00Z");
        return Number.isFinite(d) ? d / 86400000 : null;
    }
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
        timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(date).map(p => [p.type, p.value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day) / 86400000;
}

function formatDate(value) {
    const day = localDay(value);
    if (day === null) return "не указано";
    return new Intl.DateTimeFormat("ru-RU", {
        day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
    }).format(new Date(day * 86400000));
}

async function notion(token, path, method = "GET", body) {
    const response = await fetch("https://api.notion.com/v1" + path, {
        method, headers: {
            Authorization: "Bearer " + token,
            "Notion-Version": "2026-03-11",
            "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Notification Notion HTTP " + response.status);
    return response.json();
}

async function queryAll(token, source, filter) {
    const rows = [];
    let cursor;
    do {
        const result = await notion(token, "/data_sources/" + source + "/query", "POST", {
            filter, page_size: 100, ...(cursor ? {start_cursor: cursor} : {}),
        });
        rows.push(...(result.results || []));
        cursor = result.has_more ? result.next_cursor : null;
    } while (cursor);
    return rows;
}

async function send(botToken, chatId, message) {
    if (!/^\d+$/.test(String(chatId || ""))) return false;
    try {
        const response = await fetch("https://api.telegram.org/bot" + botToken + "/sendMessage", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({chat_id: String(chatId), text: message.slice(0, 4000)}),
            signal: AbortSignal.timeout(4000),
        });
        const result = await response.json();
        if (!response.ok || !result.ok) {
            console.warn("Telegram notification rejected:", response.status, result.error_code);
            return false;
        }
        return true;
    } catch {
        // Do not log URLs or tokens.
        console.warn("Telegram notification request failed");
        return false;
    }
}

async function notifyAdmins(notionToken, botToken, message) {
    try {
        const admins = await queryAll(notionToken, USERS, {property: "Role", select: {equals: "admin"}});
        const ids = [...new Set(admins.map(row => richTextValue(row.properties?.["Telegram ID"])).filter(Boolean))];
        await Promise.all(ids.map(id => send(botToken, id, message)));
    } catch {
        console.warn("Could not load admin notification recipients");
    }
}

async function notifyBorrow(notionToken, botToken, user, book, dueAt) {
    const date = formatDate(dueAt);
    await Promise.all([
        send(botToken, user.id, "📚 «" + book + "» теперь у тебя.\nВерни книгу до " + date + ". Приятного чтения!"),
        notifyAdmins(notionToken, botToken, "📚 Новая выдача\nЧитатель: " + readerName(user) + "\nКнига: «" + book + "»\nВернуть до " + date + "."),
    ]);
}

async function notifyReturn(notionToken, botToken, user, loan) {
    const book = richTextValue(loan.properties?.["Book Title"]) || "Книга";
    await notifyAdmins(notionToken, botToken, "↩️ Запрос на возврат\nЧитатель: " + readerName(user) + "\nКнига: «" + book + "»\nФото ждёт проверки в админке.");
}

async function notifyDecision(botToken, loan, approved) {
    const book = richTextValue(loan.properties?.["Book Title"]) || "Книга";
    const id = richTextValue(loan.properties?.["Telegram ID"]);
    await send(botToken, id, approved
        ? "✅ Возврат книги «" + book + "» подтверждён. Спасибо! Теперь можно взять следующую книгу."
        : "↩️ Не удалось подтвердить возврат книги «" + book + "». Пожалуйста, отправь новое фото книги на полке через приложение.");
}

// Notifications are best effort and must never roll back a successful library action.
async function safely(task) {
    try { await task(); } catch { console.warn("Library notification failed"); }
}

module.exports = { LOANS, REMINDER, localDay, formatDate, notion, queryAll, send, richTextValue, notifyBorrow, notifyReturn, notifyDecision, safely };
