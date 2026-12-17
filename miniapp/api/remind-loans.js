const crypto = require("crypto");
const {LOANS, REMINDER, localDay, formatDate, notion, queryAll, send, richTextValue} = require("../lib/notifications");

function authorized(header, secret) {
    if (!secret || typeof header !== "string") return false;
    const actual = Buffer.from(header);
    const expected = Buffer.from("Bearer " + secret);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET") return res.status(405).json({ok: false});
    if (!process.env.CRON_SECRET) return res.status(503).json({ok: false, error: "CRON_SECRET missing"});
    if (!authorized(req.headers.authorization, process.env.CRON_SECRET)) return res.status(401).json({ok: false});
    const notionToken = process.env.Notion_Token;
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!notionToken || !botToken) return res.status(503).json({ok: false});

    let sent = 0, failed = 0;
    try {
        const today = localDay(new Date());
        const candidates = await queryAll(notionToken, LOANS, {and: [
            {property: "Status", select: {equals: "active"}},
            {property: REMINDER, checkbox: {equals: false}},
        ]});
        for (const candidate of candidates) {
            const due = localDay(candidate.properties?.["Due At"]?.date?.start);
            if (due === null || due - today !== 7) continue;
            try {
                // Re-read immediately before sending to skip newly returned books.
                const loan = await notion(notionToken, "/pages/" + encodeURIComponent(candidate.id));
                const p = loan.properties || {};
                const dueAt = p["Due At"]?.date?.start;
                if (p.Status?.select?.name !== "active" || p[REMINDER]?.checkbox !== false ||
                    localDay(dueAt) !== today + 7) continue;
                const id = richTextValue(p["Telegram ID"]);
                const title = richTextValue(p["Book Title"]) || "Книга";
                if (!(await send(botToken, id, "⏰ Напоминание про «" + title + "»\nДо возврата осталась неделя. Верни книгу до " + formatDate(dueAt) + "."))) {
                    failed++;
                    continue;
                }
                await notion(notionToken, "/pages/" + encodeURIComponent(loan.id), "PATCH", {
                    properties: {[REMINDER]: {checkbox: true}},
                });
                sent++;
            } catch {
                failed++;
                console.warn("Reminder failed");
            }
        }
        return res.status(failed ? 502 : 200).json({ok: !failed, sent, failed});
    } catch {
        console.error("Reminder job failed");
        return res.status(502).json({ok: false, sent, failed});
    }
};
