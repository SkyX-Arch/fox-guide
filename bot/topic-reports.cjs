"use strict";

const { createHmac } = require("node:crypto");
const { humanAdministrator } = require("./team.cjs");

const pageSize = 5;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const internalChat = chat => /^-100[1-9]\d*$/.test(String(chat)) ? String(chat).slice(4) : null;
const help = "Ответь на сообщение командой /report или отправь /report и ссылку на сообщение из этой группы.";

function reportedMessage(message, argument) {
  const { chat, from, reply_to_message: reply } = message;
  const internal = internalChat(chat.id);
  if (!internal) return null;
  if (!argument) {
    if (!positiveInt(reply?.message_id) || reply.chat?.id !== chat.id || reply.ephemeral_message_id ||
        !reply.from || reply.from.is_bot || reply.from.id === from.id) return null;
    return { id: reply.message_id, thread: reply.message_thread_id ?? message.message_thread_id ?? null };
  }
  const url = URL.parse(argument);
  if (url?.origin !== "https://t.me" || url.username || url.password || url.searchParams.has("comment") ||
      url.searchParams.has("direct")) return null;
  const parts = url.pathname.slice(1).replace(/\/$/, "").split("/");
  if (parts[0] === "c") {
    if (parts[1] !== internal) return null;
    parts.splice(0, 2);
  } else {
    if (parts.shift().toLowerCase() !== chat.username?.toLowerCase()) return null;
  }
  if (![1, 2].includes(parts.length) || !parts.every(part => /^[1-9]\d*$/.test(part) && positiveInt(Number(part)))) return null;
  const id = Number(parts.at(-1));
  const rawThread = parts.length === 2 ? parts[0] : url.searchParams.get("thread");
  if (rawThread && (!/^[1-9]\d*$/.test(rawThread) || !positiveInt(Number(rawThread)))) return null;
  return { id, thread: rawThread ? Number(rawThread) : null };
}

function submitTopicReport(message, argument, config, store) {
  const target = reportedMessage(message, argument);
  if (!target) return help;
  const { chat, from } = message;
  const seal = data => createHmac("sha256", config.token).update(data).digest("base64url");
  const actor = seal(`report-quota:${chat.id}:${from.id}`);
  const receipt = seal(`report-receipt:${chat.id}:${from.id}:${target.id}`);
  const outcome = store.lodgeReport(chat.id, target.id, target.thread, actor, receipt);
  return {
    accepted: "Жалоба передана модераторам. В списке будет только ссылка на сообщение.",
    duplicate: "Жалоба на это сообщение уже отправлена.",
    limited: "Лимит жалоб на сегодня исчерпан. Можно отправить до трёх жалоб за сутки.",
    full: "Очередь жалоб заполнена. Попробуй позже."
  }[outcome];
}

function reportsPage(chat, store, offset = 0) {
  const reports = store.pendingReports(chat, pageSize + 1, offset);
  if (!reports.length && offset) return reportsPage(chat, store);
  const rows = reports.slice(0, pageSize).map(report => {
    const url = new URL(`https://t.me/c/${internalChat(chat)}/${report.message_id}`);
    if (report.thread_id) url.searchParams.set("thread", String(report.thread_id));
    return [
      { text: `Сообщение №${report.id} · жалоб: ${report.complaints}`, url: url.href },
      { text: "Рассмотрено", callback_data: `report:done:${report.id}` }
    ];
  });
  const nav = [];
  if (offset > 0) nav.push({ text: "← Назад", callback_data: `report:list:${offset - pageSize}` });
  if (reports.length > pageSize) nav.push({ text: "Дальше →", callback_data: `report:list:${offset + pageSize}` });
  if (nav.length) rows.push(nav);
  return { text: reports.length ? "Анонимные жалобы. Открой сообщение, чтобы проверить контекст." :
    "Новых жалоб нет.", reply_markup: { inline_keyboard: rows } };
}

async function canReviewReports(api, chat, user) {
  return Boolean(internalChat(chat)) && Boolean(await humanAdministrator(api, chat, user));
}

async function handleReportCallback(callback, api, config, store) {
  const match = /^report:(done|list):(\d{1,15})$/.exec(callback.data);
  const message = callback.message;
  const chat = message?.chat?.id;
  const user = callback.from?.id;
  const answer = text => api("answerCallbackQuery", { callback_query_id: callback.id, ...(text && { text }) });
  if (!match || chat !== config.modChatId || message?.chat?.type !== "supergroup" ||
      !positiveInt(message.ephemeral_message_id) || !positiveInt(user) || callback.from.is_bot ||
      (message.receiver_user && message.receiver_user.id !== user) || !await canReviewReports(api, chat, user)) {
    return answer("Эта очередь доступна администраторам группы.");
  }
  const number = Number(match[2]);
  const done = match[1] === "done";
  const resolved = done && positiveInt(number) && store.resolveReport(chat, number);
  await answer(done ? resolved ? "Отмечено как рассмотренное." : "Жалоба уже закрыта." : undefined);
  try {
    return await api("editEphemeralMessageText", {
      chat_id: chat, receiver_user_id: user, ephemeral_message_id: message.ephemeral_message_id,
      ...reportsPage(chat, store, done || number % pageSize ? 0 : number)
    });
  } catch (error) {
    if (error.code !== 400) throw error;
  }
}

module.exports = { canReviewReports, handleReportCallback, reportsPage, submitTopicReport };
