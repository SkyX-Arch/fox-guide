"use strict";

const { signedLaunchTicket } = require("./public-proxy.cjs");
const { showPage } = require("./guide.cjs");
const { moderationMenu, privateModerationCommands, privateModerationResponse } = require("./moderation.cjs");
const { canReviewReports, reportsPage, submitTopicReport } = require("./topic-reports.cjs");

const screens = new Map([
  ["poll", { view: "polls", title: "Опросы", label: "Опросы здесь", text: "📊 Опросы сообщества" }],
  ["materials", { view: "materials", title: "Материалы", label: "Материалы здесь", text: "📚 Каталог материалов" }],
  ["profile", { view: "profile", title: "Профиль", label: "Профиль текстом", text: "🦊 Твой профиль" }]
]);
const slug = /^[a-z0-9][a-z0-9-]{0,47}$/;
const routes = new Map([
  ["h", ["home", /^$/]],
  ["p", ["profile", /^$/]],
  ["o", ["poll", /^(?:[1-9]\d{0,15})?$/]],
  ["v", ["vote", /^[1-9]\d{0,15}:[0-5]$/]],
  ["m", ["materials", /^$/]],
  ["t", ["topic", /^\d{1,3}(?::\d{1,8})?$/]],
  ["a", ["article", slug]],
  ["s", ["save", slug]],
  ["u", ["unsave", slug]],
  ["b", ["saved", /^(?:\d{1,8})?$/]]
]);
const codes = new Map([...routes].map(([code, [page]]) => [page, code]));
const isGroup = chat => ["group", "supergroup"].includes(chat?.type);
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const ephemeral = (command, description) => ({ command, description, is_ephemeral: true });
const appCommands = [...screens].map(([command, screen]) => ephemeral(command, screen.title));
appCommands.push(ephemeral("menu", "Открыть личное меню Инея"));
const reportCommand = ephemeral("report", "Анонимно пожаловаться на сообщение");
const reviewCommand = ephemeral("reports", "Просмотреть анонимные жалобы");
const ownedCommands = new Set([...appCommands, reportCommand, reviewCommand].map(({ command }) => command));
for (const command of Object.keys(moderationMenu)) ownedCommands.add(command);

async function setScopedCommands(api, scope, commands) {
  const existing = await api("getMyCommands", { scope });
  const unrelated = existing.filter(({ command }) => !ownedCommands.has(command));
  await api("setMyCommands", { scope, commands: [...commands, ...unrelated] });
  const registered = await api("getMyCommands", { scope });
  return commands.every(expected => registered.some(command => command.command === expected.command &&
    Boolean(command.is_ephemeral) === Boolean(expected.is_ephemeral)));
}

async function registerTopicCommands(api, config, bot, log) {
  if (!config.modChatId) return false;
  if (config.webAppUrl && !bot.has_main_web_app) {
    log.warn("Для ссылок из топиков нужен Main Mini App в BotFather. Текстовые ответы доступны.");
  }
  const participant = [...appCommands, reportCommand];
  const moderation = Object.entries(moderationMenu).filter(([command]) => !config.disabledCommands?.has(command))
    .map(([command, description]) => privateModerationCommands.has(command) ? ephemeral(command, description) : { command, description });
  const setup = async (type, commands, label) => {
    try {
      if (await setScopedCommands(api, { type, chat_id: config.modChatId }, commands)) return true;
    } catch (error) {
      if (![400, 403].includes(error.code)) throw error;
    }
    log.warn(`Telegram не подтвердил меню ${label} группы.`);
    return false;
  };
  const members = await setup("chat", participant, "участников");
  await setup("chat_administrators", [...participant, reviewCommand, ...moderation], "администраторов");
  return members;
}

function textButton(user, text, route) {
  const [page, ...parts] = route.split(":");
  const code = codes.get(page);
  const argument = parts.join(":");
  if (!routes.get(code)?.[1].test(argument)) return null;
  // The compact route leaves 48 bytes for an article slug within Telegram's 64-byte limit.
  return { text, callback_data: ["t", user.toString(36), code, argument].filter(Boolean).join(":") };
}

function appButton(screen, context, appAvailable) {
  const { config, username, user } = context;
  if (!appAvailable || !config.webAppUrl) return null;
  const ticket = signedLaunchTicket(config, user);
  const packed = ticket && Buffer.from(ticket).toString("base64url");
  const url = new URL(`https://t.me/${username}`);
  url.searchParams.set("startapp", packed ? `${screen.view}_${packed}` : screen.view);
  return { text: `${screen.title} · Mini App`, url: url.href };
}

function topicChoices(command, context, appAvailable) {
  const items = command === "menu" ? [...screens] : [[command, screens.get(command)]];
  return {
    text: command === "menu"
      ? "🦊 Меню Инея\n\nВыбери раздел. Чтобы сообщить о нарушении, ответь на сообщение командой /report."
      : `${screens.get(command).text}\n\nМожешь посмотреть здесь, в личном ответе, или открыть мини-приложение.`,
    reply_markup: { inline_keyboard: items.map(([route, screen]) =>
      [appButton(screen, context, appAvailable), textButton(context.user, screen.label, route)].filter(Boolean)) }
  };
}

function topicContent(route, context, appAvailable) {
  if (route === "home") return topicChoices("menu", context, appAvailable);
  const { text, rows, entities } = showPage(route, context);
  const keyboard = rows.map(row => row.map(button => button.callback_data
    ? textButton(context.user, button.text, button.callback_data) : button).filter(Boolean)).filter(row => row.length);
  const page = route.split(":")[0];
  const screen = screens.get(page === "vote" ? "poll" : page) ?? screens.get("materials");
  const openApp = appButton(screen, context, appAvailable);
  if (openApp) keyboard.push([openApp]);
  return { text, ...(entities && { entities }), reply_markup: { inline_keyboard: keyboard } };
}

async function handleTopicScreenCallback(callback, api, config, store, username, appAvailable) {
  const { message, from } = callback;
  const user = from?.id;
  const match = /^t:([0-9a-z]{1,11}):([a-z])(?::([a-z0-9:-]{1,48}))?$/.exec(callback.data);
  const route = match && routes.get(match[2]);
  const argument = match?.[3] ?? "";
  const allowed = route?.[1].test(argument) && positiveInt(user) && !from.is_bot &&
    match[1] === user.toString(36) && isGroup(message?.chat) && message.chat.id === config.modChatId &&
    positiveInt(message.ephemeral_message_id) && (!message.receiver_user || message.receiver_user.id === user);
  try {
    await api("answerCallbackQuery", {
      callback_query_id: callback.id,
      ...(!allowed && { text: "Открой команду заново." })
    });
  } catch (error) {
    if (error.code === 400) return;
    throw error;
  }
  if (!allowed) return;

  const context = { user, store, config, username, firstName: from.first_name, admin: false };
  const response = topicContent(argument ? `${route[0]}:${argument}` : route[0], context, appAvailable);
  try {
    return await api("editEphemeralMessageText", {
      chat_id: message.chat.id, receiver_user_id: user, ephemeral_message_id: message.ephemeral_message_id,
      link_preview_options: { is_disabled: true }, ...response
    });
  } catch (error) {
    if (error.code !== 400) throw error;
  }
}

async function replyToTopicCommand(message, api, config, store, username, enabled, appAvailable) {
  if (!enabled || !isGroup(message.chat) || message.chat.id !== config.modChatId ||
      message.sender_chat || message.from?.is_bot || !positiveInt(message.from?.id) ||
      !positiveInt(message.ephemeral_message_id)) return false;
  const match = message.text?.trim().match(/^\/([a-z]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]+))?$/i);
  if (!match || (match[2] && match[2].toLowerCase() !== username.toLowerCase())) return false;
  const command = match[1].toLowerCase();
  const argument = match[3] ?? "";
  let response;
  if (command === "report") {
    response = { text: submitTopicReport(message, argument, config, store) };
  } else if (command === "reports" && !argument) {
    response = await canReviewReports(api, message.chat.id, message.from.id)
      ? reportsPage(message.chat.id, store) : { text: "Эта очередь доступна администраторам группы." };
  } else if (privateModerationCommands.has(command)) {
    response = await privateModerationResponse(message, command, argument.trim(), api, config, store) ??
      { text: "Команда доступна администраторам группы с нужными правами." };
  } else if ((screens.has(command) || command === "menu") && !argument) {
    const context = { user: message.from.id, store, config, username, firstName: message.from.first_name, admin: false };
    response = command === "menu" || (appAvailable && config.webAppUrl)
      ? topicChoices(command, context, appAvailable) : topicContent(command, context, appAvailable);
  } else return false;

  await api("sendMessage", {
    chat_id: message.chat.id,
    ...(Number.isSafeInteger(message.message_thread_id) &&
      { message_thread_id: message.message_thread_id }),
    ephemeral_message_parameters: { receiver_user_id: message.from.id },
    reply_parameters: { ephemeral_message_id: message.ephemeral_message_id },
    link_preview_options: { is_disabled: true },
    ...response
  });
  return true;
}

module.exports = { registerTopicCommands, replyToTopicCommand, handleTopicScreenCallback };
