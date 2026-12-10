"use strict";

const { createHmac } = require("node:crypto");

const polls = [
  ["Какой формат встречи тебе сейчас ближе?", "Тематическое обсуждение", "Вечер знакомств", "Игровая встреча"],
  ["О чём хочется почитать на этой неделе?", "Личные границы", "Отношения", "Самопринятие"],
  ["Когда было бы удобнее встретиться в чате?", "Вечер буднего дня", "Днём в выходные", "Вечером в выходные"],
  ["Как тебе удобнее участвовать в обсуждениях?", "Отвечать одним сообщением", "Присоединяться к диалогу", "Читать и голосовать"],
  ["Какой материал ты обычно дочитываешь?", "Короткую заметку", "Разбор ситуации", "Подборку вопросов"],
  ["Какой интерактив попробовать следующим?", "Общий вопрос недели", "Обмен рекомендациями", "Тематическая встреча"],
  ["Что помогает включиться в новый чат?", "Понятные первые шаги", "Тема для знакомства", "Небольшое совместное дело"]
];

function pollDay(config, now = new Date()) {
  const format = new Intl.DateTimeFormat("en", {
    timeZone: config.timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  });
  const parts = Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function pollPage(context, vote) {
  const day = pollDay(context.config);
  const index = Math.floor(Date.parse(day) / 86400000) % polls.length;
  const [title, ...options] = polls[index];
  const custom = context.store.dailyPoll(day);
  const choices = custom ? JSON.parse(custom.choices) : options;
  const revision = custom?.revision ?? 0;
  let notice = "";
  if (vote) {
    const [voteDay, version, choice] = vote;
    if (voteDay === day && Number(version) === revision && /^[012]$/.test(choice)) {
      context.store.join(context.user);
      context.store.vote(context.user, day, Number(choice));
    } else {
      notice = "Этот опрос обновился. Выбери ответ на текущий вопрос.\n\n";
    }
  }

  const { counts, choice } = context.store.poll(context.user, day);
  const tally = new Map(counts.map(row => [row.choice, row.votes]));
  const total = counts.reduce((sum, row) => sum + row.votes, 0);
  const results = choice === null ? "Выбери вариант, чтобы увидеть распределение голосов."
    : choices.map((answer, id) => `${answer} — ${tally.get(id) ?? 0}`).join("\n") + `\n\nУчастников: ${total}.`;
  return {
    text: `${notice}Опрос дня\n\n${custom?.title ?? title}\n\n${results}`,
    rows: [
      ...choices.map((answer, id) => [{
        text: `${id === choice ? "✓ " : ""}${answer}`,
        callback_data: `vote:${day}:${revision}:${id}`
      }]),
      [{ text: "← В профиль", callback_data: "profile" }]
    ]
  };
}

function setPoll(text, context) {
  if (!context.admin) return { text: "Эта функция доступна команде.", rows: [] };
  const [title, ...choices] = text.split("|").map(part => part.trim());
  if (!title || title.length > 200 || choices.length !== 3 ||
      choices.some(choice => !choice || choice.length > 60) || new Set(choices).size !== 3) {
    return { text: "Формат: /poll_set Вопрос | Вариант 1 | Вариант 2 | Вариант 3", rows: [] };
  }
  if (!context.store.setDailyPoll(pollDay(context.config), title, choices)) {
    return { text: "В сегодняшнем опросе уже есть голоса. Следующий опрос можно задать завтра.", rows: [] };
  }
  return pollPage(context);
}

function scoreMessage(message, config, store) {
  if (!config.xpPerMessage || message.chat.id !== config.modChatId || !["group", "supergroup"].includes(message.chat.type) ||
      message.sender_chat || message.forward_origin || message.from?.is_bot || !Number.isSafeInteger(message.from?.id) ||
      !Number.isSafeInteger(message.message_id) || !Number.isSafeInteger(message.date) || message.date < 1 ||
      typeof message.text !== "string" || message.text.trimStart().startsWith("/")) return;
  const text = message.text.normalize("NFKC").toLowerCase().replace(/https?:\/\/\S+/g, "");
  const letters = text.replace(/[^\p{L}\p{N}]/gu, "");
  if (letters.length < 20 || new Set(letters).size < 6) return;
  store.recordChatExperience({
    chat: message.chat.id, message: message.message_id, user: message.from.id,
    day: pollDay(config, new Date(message.date * 1000)), date: message.date,
    digest: createHmac("sha256", config.token).update(letters).digest("base64url"),
    points: config.xpPerMessage, dailyLimit: config.xpDailyMessages, cooldown: config.xpCooldown
  });
}

module.exports = { pollPage, setPoll, scoreMessage };
