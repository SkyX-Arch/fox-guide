"use strict";

const { createHmac } = require("node:crypto");
const { communityDay } = require("../docs/content.js");

const button = (text, callback_data) => ({ text, callback_data });
const back = [button("← Все опросы", "poll")];
const forbidden = () => ({ text: "Эта функция доступна команде.", rows: [] });
const input = "Пришли вопрос и от 2 до 6 вариантов через |.\n\nНапример: Когда удобнее встретиться? | В пятницу | В субботу";
const pollLink = (username, id) => `https://t.me/${username}?start=poll_${id}`;

function pollStats(store, user, poll) {
  const { counts, choice } = store.pollResults(user, poll.id);
  const choices = JSON.parse(poll.choices);
  const tally = new Map(counts.map(row => [row.choice, row.votes]));
  return { choice, choices, votes: choices.map((_, id) => tally.get(id) ?? 0) };
}

function formatPollResults({ choices, votes }) {
  const total = votes.reduce((sum, votes) => sum + votes, 0);
  return [...choices.map((answer, id) => `${answer} — ${votes[id]}`), "", `Участников: ${total}.`].join("\n");
}

function pollSnapshot(store, user, poll) {
  if (!poll) return null;
  const { choice, choices, votes } = pollStats(store, user, poll);
  return {
    id: poll.id, title: poll.title, state: poll.state, choice, choices,
    votes: choice === null && poll.state === "active" ? null : votes
  };
}

function pollPage({ store, user }, id, choice, notice = "") {
  const poll = id === undefined ? store.currentPoll() : store.publishedPoll(id);
  if (!poll) {
    const last = store.latestClosedPoll();
    return {
      text: `${notice}Опросы\n\n${id === undefined ? "Сейчас нет открытых опросов." : "Этот опрос недоступен."}`,
      rows: [
        ...(last ? [[button("Результаты последнего опроса", `poll:${last.id}`)]] : []),
        id === undefined ? [button("← Главное меню", "home")] : back
      ]
    };
  }
  if (choice !== undefined) {
    if (store.voteInPoll(user, poll.id, choice)) notice = "🦊 Иней кивает. Ответ сохранён.\n\n";
    else notice = poll.state === "closed" ? "" : "Этот вариант недоступен.\n\n";
  }
  const voting = poll.state === "active";
  const results = pollSnapshot(store, user, poll);
  const summary = results.votes ? formatPollResults(results) : "Выбери вариант. Ответ можно изменить до закрытия опроса.";
  return {
    text: `${notice}${voting ? "Опрос" : "Опрос завершён"}\n\n${poll.title}\n\n${summary}`,
    rows: [
      ...(voting ? results.choices.map((answer, index) => [
        button(`${index === results.choice ? "✓ " : ""}${answer}`, `vote:${poll.id}:${index}`)
      ]) : []),
      id === undefined ? [button("← Главное меню", "home")] : back
    ]
  };
}

function editPoll(context) {
  if (!context.admin) return forbidden();
  context.store.join(context.user);
  context.store.startDraft(context.user, "poll");
  return { text: input, rows: [[button("← Управление опросами", "poll_admin")]] };
}

function setPoll(text, source, context) {
  if (!context.admin) return forbidden();
  const [title, ...choices] = text.split("|").map(part => part.trim());
  if (!title || title.length > 200 || choices.length < 2 || choices.length > 6 ||
      choices.some(choice => !choice || choice.length > 60 || /[\r\n]/.test(choice)) ||
      new Set(choices.map(choice => choice.toLocaleLowerCase("ru"))).size !== choices.length) {
    return { text: `Вопрос — до 200 символов. Варианты должны отличаться и занимать до 60 символов каждый.\n\n${input}`,
      rows: [[button("← Управление опросами", "poll_admin")]] };
  }
  context.store.savePollDraft(context.user, source, title, choices);
  return managePoll(context);
}

function managePoll(context, action, id) {
  if (!context.admin) return forbidden();
  const { store, user, username } = context;
  let current = store.currentPoll();
  let notice = "";
  if (action === "open" && (!current || current.id !== id)) {
    if (current) notice = "Сначала закрой открытый опрос. Черновик сохранён.";
    else if (id !== undefined && store.openPoll(user, id)) current = store.currentPoll();
    else notice = "Черновик уже заменён или недоступен.";
  }
  if (action === "confirm_close" && id !== undefined && current?.id === id) {
    return { text: `Закрыть опрос «${current.title}»? Участники смогут посмотреть результаты.`,
      rows: [[button("Да, закрыть опрос", `poll_close:${id}`)], [button("← Управление опросами", "poll_admin")]] };
  }
  if (action === "close" && id !== undefined) {
    if (store.closePoll(id)) {
      const results = pollPage(context, id);
      results.rows.unshift([button("← Управление опросами", "poll_admin")]);
      return results;
    }
    notice = "Этот опрос уже закрыт или недоступен.";
  }
  const draft = store.pollDraft(user);
  const rows = [];
  const texts = ["Управление опросами", notice, current
    ? `Открыт опрос «${current.title}»\n${formatPollResults(pollStats(store, user, current))}`
    : "Сейчас нет открытых опросов."].filter(Boolean);
  if (current) {
    rows.push([button("Закрыть опрос", `poll_confirm_close:${current.id}`)]);
    if (username) rows.push([{ text: "Скопировать ссылку", copy_text: { text: pollLink(username, current.id) } }]);
  }
  if (draft) {
    texts.push(`Предпросмотр черновика\n${draft.title}\n\n${JSON.parse(draft.choices).map(choice => `• ${choice}`).join("\n")}`);
    if (!current) rows.push([button("Открыть голосование", `poll_open:${draft.id}`)]);
  }
  rows.push([button(draft ? "Изменить черновик" : "Создать опрос", "poll_edit")]);
  const last = store.latestClosedPoll();
  if (last) rows.push([button("Результаты последнего опроса", `poll:${last.id}`)]);
  rows.push([button("← Панель команды", "admin")]);
  return { text: texts.join("\n\n"), rows };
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
    day: communityDay(new Date(message.date * 1000), config.timeZone), date: message.date,
    digest: createHmac("sha256", config.token).update(letters).digest("base64url"),
    points: config.xpPerMessage, dailyLimit: config.xpDailyMessages, cooldown: config.xpCooldown
  });
}

module.exports = { editPoll, managePoll, pollLink, pollPage, pollSnapshot, setPoll, scoreMessage };
