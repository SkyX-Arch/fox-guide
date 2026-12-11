"use strict";

const { signedLaunchTicket } = require("./public-proxy.cjs");
const { moderationMenu, moderationSummary } = require("./moderation.cjs");
const { canReviewReports, reportsPage, submitTopicReport } = require("./topic-reports.cjs");

const screens = new Map([
  ["poll", { view: "polls", description: "Открыть опросы", text: "Опросы сообщества" }],
  ["materials", { view: "materials", description: "Открыть материалы", text: "Каталог материалов" }],
  ["profile", { view: "profile", description: "Открыть свой профиль", text: "Твой профиль" }]
]);
const ephemeral = (command, description) => ({ command, description, is_ephemeral: true });
const appCommands = [...screens].map(([command, screen]) => ephemeral(command, screen.description));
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
  const canLaunch = config.webAppUrl && bot.has_main_web_app;
  if (config.webAppUrl && !bot.has_main_web_app) {
    log.warn("Команды участников в группе требуют настроенный Main Mini App в BotFather.");
  }
  const participant = [...(canLaunch ? appCommands : []), reportCommand];
  const moderation = Object.entries(moderationMenu).filter(([command]) => !config.disabledCommands?.has(command))
    .map(([command, description]) => command === "modinfo" ? ephemeral(command, description) : { command, description });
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

async function replyToTopicCommand(message, api, config, store, username, enabled) {
  if (!enabled || message.chat.id !== config.modChatId || !["group", "supergroup"].includes(message.chat.type) ||
      message.sender_chat || message.from?.is_bot || !Number.isSafeInteger(message.from?.id) || message.from.id <= 0 ||
      !Number.isSafeInteger(message.ephemeral_message_id) || !message.ephemeral_message_id) return false;
  const match = message.text?.trim().match(/^\/([a-z]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]+))?$/i);
  if (!match || (match[2] && match[2].toLowerCase() !== username.toLowerCase())) return false;
  const command = match[1].toLowerCase();
  const argument = match[3] ?? "";
  const screen = screens.get(command);
  let response;
  if (command === "report") {
    response = { text: submitTopicReport(message, argument, config, store) };
  } else if (command === "reports" && !argument) {
    response = await canReviewReports(api, message.chat.id, message.from.id)
      ? reportsPage(message.chat.id, store) : { text: "Эта очередь доступна администраторам группы." };
  } else if (command === "modinfo") {
    response = await moderationSummary(message, argument.trim(), api, config, store) ??
      { text: "Сводка доступна администраторам группы, если команда включена." };
  } else if ((screen || command === "menu") && !argument && config.webAppUrl) {
    const ticket = signedLaunchTicket(config, message.from.id);
    const packed = ticket && Buffer.from(ticket).toString("base64url");
    const link = item => {
      const url = new URL(`https://t.me/${username}`);
      url.searchParams.set("startapp", packed ? `${item.view}_${packed}` : item.view);
      return [{ text: item.description, url: url.href }];
    };
    response = {
      text: screen?.text ?? "Меню Инея\n\nЧтобы пожаловаться модераторам, ответь на сообщение командой /report.",
      reply_markup: { inline_keyboard: screen ? [link(screen)] : [...screens.values()].map(link) }
    };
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

module.exports = { registerTopicCommands, replyToTopicCommand };
