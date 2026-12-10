"use strict";

const { signedLaunchTicket } = require("./public-proxy.cjs");

const screens = new Map([
  ["poll", { view: "polls", description: "Открыть опросы", text: "Опросы сообщества" }],
  ["materials", { view: "materials", description: "Открыть материалы", text: "Каталог материалов" }],
  ["profile", { view: "profile", description: "Открыть свой профиль", text: "Твой профиль" }]
]);
const commands = [...screens].map(([command, screen]) => ({ command, description: screen.description, is_ephemeral: true }));

async function registerTopicCommands(api, config, bot, log) {
  if (!config.modChatId || !config.webAppUrl) return false;
  if (!bot.has_main_web_app) {
    log.warn("Команды участников в группе требуют настроенный Main Mini App в BotFather.");
    return false;
  }
  const scope = { type: "chat", chat_id: config.modChatId };
  try {
    const existing = await api("getMyCommands", { scope });
    const unrelated = existing.filter(({ command }) => !screens.has(command));
    await api("setMyCommands", { scope, commands: [...commands, ...unrelated] });
    const registered = await api("getMyCommands", { scope });
    if (commands.every(expected => registered.some(command => command.command === expected.command && command.is_ephemeral === true))) {
      return true;
    }
  } catch (error) {
    if (![400, 403].includes(error.code)) throw error;
  }
  log.warn("Telegram не подтвердил регистрацию личных команд группы.");
  return false;
}

async function replyToTopicCommand(message, api, config, username, enabled) {
  if (!enabled || message.chat.id !== config.modChatId || !["group", "supergroup"].includes(message.chat.type) ||
      message.sender_chat || message.from?.is_bot || !Number.isSafeInteger(message.from?.id) || message.from.id <= 0 ||
      !Number.isSafeInteger(message.ephemeral_message_id) || !message.ephemeral_message_id) return false;
  const match = message.text?.match(/^\/([a-z]+)(?:@([A-Za-z0-9_]+))?\s*$/i);
  const screen = match && screens.get(match[1].toLowerCase());
  if (!screen || (match[2] && match[2].toLowerCase() !== username.toLowerCase())) return false;

  const ticket = signedLaunchTicket(config, message.from.id);
  const url = new URL(`https://t.me/${username}`);
  url.searchParams.set("startapp", ticket ? `${screen.view}_${Buffer.from(ticket).toString("base64url")}` : screen.view);
  await api("sendMessage", {
    chat_id: message.chat.id,
    ...(Number.isSafeInteger(message.message_thread_id) &&
      { message_thread_id: message.message_thread_id }),
    ephemeral_message_parameters: { receiver_user_id: message.from.id },
    reply_parameters: { ephemeral_message_id: message.ephemeral_message_id },
    text: screen.text,
    reply_markup: { inline_keyboard: [[{ text: screen.description, url: url.href }]] }
  });
  return true;
}

module.exports = { registerTopicCommands, replyToTopicCommand };
