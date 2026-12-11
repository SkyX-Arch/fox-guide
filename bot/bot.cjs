"use strict";

const { setTimeout: sleep } = require("node:timers/promises");
const { mkdirSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const { createServer } = require("node:net");
const { openStore } = require("./store.cjs");
const { botCommands, commandScreens, startScreens, consumeText, showPage } = require("./guide.cjs");
const { startMiniAppApi } = require("./mini-app.cjs");
const { publicProxyConfig, startPublicProxy } = require("./public-proxy.cjs");
const { groupCommand, handleJoin, handleConsent, privateModerationCommands, privateModerationResponse } = require("./moderation.cjs");
const { setPoll, scoreMessage } = require("./engagement.cjs");
const { communitySettings } = require("./settings.cjs");
const { teamDirectory } = require("./team.cjs");
const { acceptSharedChat, botId, chooseChat, observeManagedChats, rememberMembership } = require("./discovery.cjs");
const { handleEditorial } = require("./editorial.cjs");
const { registerTopicCommands, replyToTopicCommand, handleTopicScreenCallback } = require("./topic-commands.cjs");
const { handleReportCallback } = require("./topic-reports.cjs");
const { observeMascotMessage } = require("./mascot.cjs");
const { communityDay, mascotName } = require("../docs/content.js");

async function handleUpdate(update, api, config, store, username, team, topicCommands = false, topicAppAvailable = true) {
  if (update.my_chat_member) return rememberMembership(update.my_chat_member, config, store);
  if (update.chat_join_request) return handleJoin(update.chat_join_request, api, config, store);
  const callback = update.callback_query;
  if (callback?.data?.startsWith("gate:")) return handleConsent(callback, api, config, store);
  if (callback?.data?.startsWith("report:")) return handleReportCallback(callback, api, config, store);
  if (callback?.data?.startsWith("t:")) return handleTopicScreenCallback(callback, api, config, store, username, topicAppAvailable);
  const message = callback?.message ?? update.message;
  if (!callback && message?.chat?.type !== "private" && message) {
    if (await replyToTopicCommand(message, api, config, store, username, topicCommands, topicAppAvailable)) return;
    observeMascotMessage(message, config, store);
    scoreMessage(message, config, store);
    return groupCommand(message, api, config, store, username);
  }
  const user = (callback?.from ?? message?.from)?.id;
  if (message?.chat?.type !== "private" || !Number.isSafeInteger(user) || user !== message.chat.id) return;

  const context = { user, store, config, username, firstName: (callback?.from ?? message.from)?.first_name,
    admin: config.adminIds.has(user) || Boolean(await team?.verify(user)) };
  if (message.chat_shared) {
    if (context.admin) return acceptSharedChat(api, user, message.chat_shared, config, store);
    return;
  }
  if (!callback && /\.md$/i.test(message.document?.file_name ?? "")) {
    return handleEditorial(api, context, "upload", message);
  }
  let result;
  if (callback) {
    try {
      await api("answerCallbackQuery", { callback_query_id: callback.id });
    } catch (error) {
      if (error.code !== 400) throw error;
    }
    if (!message.date || typeof callback.data !== "string") return;
    if (callback.data.startsWith("ed:")) {
      return handleEditorial(api, context, callback.data === "ed:open" ? "open" : "callback", callback.data.slice(3));
    }
    result = navigate(callback.data, context);
  } else {
    const text = message.text?.trim();
    if (text?.startsWith("/")) {
      const [address, payload] = text.slice(1).split(/\s+/, 2);
      const [command, recipient] = address.toLowerCase().split("@");
      if (recipient && recipient !== username.toLowerCase()) return;
      if (command === "connect" || (command === "start" && payload === "connect")) {
        return context.admin ? chooseChat(api, user) : api("sendMessage", { chat_id: user, text: "Эта функция доступна команде." });
      }
      if (command === "article") return handleEditorial(api, context, "open");
      if (privateModerationCommands.has(command)) {
        const summary = await privateModerationResponse(message, command, text.slice(address.length + 1).trim(), api, config, store);
        return api("sendMessage", { chat_id: user, ...(summary ?? { text: "Команда доступна администраторам группы с нужными правами." }),
          link_preview_options: { is_disabled: true } });
      }
      const articleId = command === "start" && payload?.startsWith("material_") ? payload.slice(9) : undefined;
      const published = articleId && store.isPublishedArticle(botId(config), articleId) ? `article:${articleId}` : undefined;
      const poll = command === "start" && /^poll_[1-9]\d*$/.test(payload ?? "") ? `poll:${payload.slice(5)}` : undefined;
      let event;
      if (command === "start" && /^event_[1-9]\d{0,15}$/.test(payload ?? "")) {
        const id = Number(payload.slice(6));
        const meeting = Number.isSafeInteger(id) && store.getEvent(id, user);
        event = meeting?.starts_at > Date.now() && !meeting.cancelled_at ? `event:${id}` : "events";
      }
      const page = (command === "start" ? startScreens.get(payload) ?? published ?? poll ?? event : undefined) ?? commandScreens.get(command);
      if (command === "poll_set") result = setPoll(text.slice(address.length + 1).trim(), message.message_id, context);
      else result = page ? navigate(page, context) : showPage("help", context);
    } else {
      result = consumeText(message, update.update_id, context);
      if (!result && store.draft(user) && !text) {
        result = { text: "Пришли текст одним сообщением или отправь /cancel.", rows: [] };
      }
    }
  }
  if (!result) return;

  const { text, rows, entities } = result;
  const response = {
    chat_id: message.chat.id,
    text,
    ...(entities && { entities }),
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: rows }
  };
  if (!callback) {
    await api("sendMessage", response);
    return;
  }
  try {
    await api("editMessageText", { ...response, message_id: message.message_id });
  } catch (error) {
    if (error.code === 400 && error.description?.includes("message is not modified")) return;
    throw error;
  }
}

function navigate(page, context) {
  if (!["event_begin", "suggest_begin", "poll_edit", "draft_cancel"].includes(page)) context.store.cancelDraft(context.user);
  return showPage(page, context);
}

class ApiError extends Error {
  constructor(code, response) {
    super(`Telegram Bot API (${code})`);
    this.code = code;
    this.description = response?.description;
    this.retryAfter = response?.parameters?.retry_after;
  }
}

function createApi(token, signal) {
  return async (method, params = {}, requestSignal = AbortSignal.timeout(40000)) => {
    let response;
    const form = params instanceof FormData;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: form ? undefined : { "Content-Type": "application/json" },
        body: form ? params : JSON.stringify(params),
        redirect: "error",
        signal: AbortSignal.any([signal, requestSignal])
      });
    } catch {
      throw new ApiError(503);
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) throw new ApiError(data?.error_code ?? (response.ok ? 502 : response.status), data);
    return data.result;
  };
}

async function runBot(api, config, store, signal, log = console) {
  let offset;
  let bot;
  let registered = false;
  let topicCommands = false;
  let delay = 1000;
  let nextPrune = 0;
  const allowedUpdates = ["message", "callback_query", "my_chat_member", "channel_post"];
  const team = teamDirectory(api, config, log);
  const observeChat = observeManagedChats(api, config, store);
  if (config.modChatId) allowedUpdates.push("chat_join_request");
  if ((config.modChatId && config.syncChatAdmins) || config.adminChannel) allowedUpdates.push("chat_member");
  while (!signal.aborted) {
    try {
      if (Date.now() >= nextPrune) {
        store.pruneChatReceipts();
        store.pruneReports();
        store.pruneMascotActivity(communityDay(new Date(), config.timeZone));
        nextPrune = Date.now() + 3600000;
      }
      if (!bot) bot = await api("getMe");
      const { username } = bot;
      const updates = await api("getUpdates", {
        offset, timeout: registered ? 25 : 1, allowed_updates: allowedUpdates
      });
      if (!registered && !signal.aborted) {
        await api("setMyCommands", { commands: config.commandMenu ?? botCommands, scope: { type: "all_private_chats" } });
        topicCommands = await registerTopicCommands(api, config, bot, log);
        registered = true;
        log.info(`${mascotName} запущен. Открой @${username} в Telegram и отправь /start.`);
      }
      if (!signal.aborted) await team.refresh();
      for (const update of updates) {
        if (signal.aborted) break;
        try {
          team.observe(update);
          await observeChat(update.message?.chat ?? update.channel_post?.chat);
          await handleUpdate(update, api, config, store, username, team, topicCommands, Boolean(bot.has_main_web_app));
        } catch (error) {
          if (![400, 403].includes(error.code)) throw error;
          log.warn(`Telegram отклонил ответ на обновление ${update.update_id} (${error.code}).`);
        }
        offset = update.update_id + 1;
      }
      delay = 1000;
    } catch (error) {
      if (signal.aborted) return;
      if ([401, 404].includes(error.code)) throw new Error("Telegram не принял токен. Проверь TELEGRAM_BOT_TOKEN.");
      if (error.code === 409) throw new Error("Telegram сообщил о конфликте. Проверь, не запущен ли второй процесс и не настроен ли webhook для этого бота.");
      if (error.code >= 400 && error.code < 500 && error.code !== 429) throw error;
      if (!Number.isInteger(error.code)) throw error;
      const wait = error.retryAfter > 0 ? error.retryAfter * 1000 : delay;
      log.warn(`Сбой связи с Telegram. Повтор через ${Math.ceil(wait / 1000)} с.`);
      await sleep(wait, undefined, { signal }).catch(error => {
        if (error.name !== "AbortError") throw error;
      });
      delay = Math.min(delay * 2, 30000);
    }
  }
}

function readConfig(env) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token ?? "")) {
    throw new Error("Укажи токен от @BotFather в TELEGRAM_BOT_TOKEN.");
  }
  const contact = env.TELEGRAM_CONTACT?.trim().replace(/^@/, "");
  if (contact && !/^[A-Za-z0-9_]{5,32}$/.test(contact)) {
    throw new Error("Укажи в TELEGRAM_CONTACT имя пользователя Telegram.");
  }
  const ids = (env.TELEGRAM_ADMIN_IDS ?? "").split(",").map(value => value.trim()).filter(Boolean);
  if (ids.some(id => !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))) {
    throw new Error("Укажи в TELEGRAM_ADMIN_IDS числовые Telegram ID через запятую.");
  }
  const adminIds = new Set(ids.map(Number));
  const modChat = env.TELEGRAM_MOD_CHAT_ID?.trim();
  if (modChat && (!/^-[1-9]\d*$/.test(modChat) || !Number.isSafeInteger(Number(modChat)))) {
    throw new Error("Укажи отрицательный ID группы в TELEGRAM_MOD_CHAT_ID. Его можно узнать командой /chatid.");
  }
  const timeZone = env.TELEGRAM_TIME_ZONE?.trim() || "Asia/Yekaterinburg";
  try {
    new Intl.DateTimeFormat("ru", { timeZone });
  } catch {
    throw new Error("Проверь часовой пояс в TELEGRAM_TIME_ZONE, например Asia/Yekaterinburg.");
  }
  const webAppUrl = httpsSetting(env, "TELEGRAM_WEB_APP_URL");
  const port = env.TELEGRAM_API_PORT?.trim();
  if (port && (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535 || !webAppUrl)) {
    throw new Error("Для локального API укажи TELEGRAM_API_PORT от 1 до 65535 и адрес TELEGRAM_WEB_APP_URL.");
  }
  const modChatId = modChat ? Number(modChat) : undefined;
  const rulesUrl = httpsSetting(env, "TELEGRAM_RULES_URL");
  const articleRemote = env.TELEGRAM_ARTICLE_GIT_REMOTE?.trim();
  if (articleRemote && !/^git@github\.com:[a-z\d][a-z\d-]*\/[a-z\d_.-]+\.git$/i.test(articleRemote)) {
    throw new Error("TELEGRAM_ARTICLE_GIT_REMOTE: укажи SSH-адрес репозитория GitHub в формате git@github.com:владелец/репозиторий.git.");
  }
  return {
    token, contact, adminIds, timeZone, modChatId,
    databasePath: env.TELEGRAM_DB_PATH?.trim() ? resolve(env.TELEGRAM_DB_PATH.trim()) : join(__dirname, "..", "data", "fox.sqlite"),
    webAppUrl, apiPort: port ? Number(port) : undefined,
    publicProxy: publicProxyConfig(env.TELEGRAM_PUBLIC_API_IP?.trim(), Number(port)),
    rulesUrl, articleRemote, chatUrl: httpsSetting(env, "TELEGRAM_CHAT_URL"),
    ...communitySettings(env, botCommands, modChatId, rulesUrl)
  };
}

function httpsSetting(env, name) {
  const value = env[name]?.trim();
  if (!value) return undefined;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password || value.length > 512) {
    throw new Error(`Укажи в ${name} HTTPS-адрес длиной до 512 символов.`);
  }
  return value;
}

async function main() {
  const config = readConfig(process.env);
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  const api = createApi(config.token, stop.signal);
  let instance;
  let store;
  let server;
  let proxy;
  try {
    instance = await claimInstance(config.token);
    if (stop.signal.aborted) return;
    mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
    store = openStore(config.databasePath);
    if (config.gate !== "chat") {
      const desired = config.gate === "on" ? new URL(config.rulesUrl).href : null;
      if ((store.modSettings(config.modChatId)?.rules_url ?? null) !== desired) store.setRules(config.modChatId, desired);
    }
    if (config.apiPort) {
      server = await startMiniAppApi(config, store, api);
      console.info(`API Mini App слушает http://127.0.0.1:${config.apiPort}.`);
      if (config.publicProxy && !stop.signal.aborted) {
        proxy = startPublicProxy(config, () => stop.abort(new Error("HTTPS-прокси остановился. Проверь журнал Caddy и порт TCP 8443.")));
      }
    }
    await runBot(api, config, store, stop.signal);
    if (stop.signal.reason instanceof Error && stop.signal.reason.name !== "AbortError") throw stop.signal.reason;
  } catch (error) {
    if (error.code === "FOX_ALREADY_RUNNING") {
      console.info("Лис уже запущен. Продолжает работать текущий экземпляр.");
      return;
    }
    if (error.code === "EADDRINUSE") {
      throw new Error(`Локальный порт API ${config.apiPort} уже занят. Проверь службу на этом порту или укажи другой TELEGRAM_API_PORT.`);
    }
    throw error;
  } finally {
    if (proxy) await proxy();
    if (server) {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    store?.close();
    instance?.close();
  }
}

async function claimInstance(token) {
  const botId = token.split(":", 1)[0];
  const name = `fox-guide-${process.getuid?.() ?? "user"}-${botId}`;
  // The OS releases these socket names when the owning process exits.
  const path = { linux: `\0${name}`, win32: `\\\\.\\pipe\\${name}` }[process.platform];
  if (!path) return undefined;
  const server = createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once("error", error => {
      if (error.code === "EADDRINUSE") error.code = "FOX_ALREADY_RUNNING";
      reject(error);
    });
    server.listen(path, resolve);
  });
  return server;
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { handleUpdate, runBot, readConfig, createApi };
