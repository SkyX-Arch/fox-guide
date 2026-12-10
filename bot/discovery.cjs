"use strict";

const { isAdmin } = require("./team.cjs");
const types = new Set(["group", "supergroup", "channel"]);
const kinds = new Map([[101, "group"], [102, "channel"]]);
const botId = config => Number(config.token.split(":", 1)[0]);

function rememberMembership(update, config, store) {
  const { chat, new_chat_member: member } = update;
  if (types.has(chat?.type) && member?.user?.id === botId(config)) {
    store.rememberChat(botId(config), chat, isAdmin(member));
  }
}

function observeManagedChats(api, config, store) {
  const bot = botId(config);
  const attempted = new Map();
  return async chat => {
    if (!types.has(chat?.type) || store.isManagedChat(bot, chat.id)) return;
    const now = Date.now();
    if (now - (attempted.get(chat.id) ?? 0) < 300000) return;
    for (const [id, at] of attempted) {
      if (now - at >= 300000) attempted.delete(id);
    }
    if (attempted.size >= 24) return;
    attempted.set(chat.id, now);
    try {
      const membership = await api("getChatMember", { chat_id: chat.id, user_id: bot }, AbortSignal.timeout(2500));
      if (isAdmin(membership)) store.rememberChat(bot, chat, true);
    } catch {
      // Discovery can retry later without interrupting moderation or message processing.
    }
  };
}

async function chooseChat(api, actor) {
  const rights = {
    is_anonymous: false, can_manage_chat: true, can_delete_messages: false, can_manage_video_chats: false,
    can_restrict_members: false, can_promote_members: false, can_change_info: false,
    can_invite_users: false, can_post_stories: false, can_edit_stories: false, can_delete_stories: false
  };
  return api("sendMessage", {
    chat_id: actor,
    text: "Выбери группу или канал, где у тебя и у Лиса есть права администратора. Затем обнови список в окне запуска.",
    reply_markup: {
      keyboard: [[...kinds].map(([request_id, type]) => ({
        text: type === "channel" ? "Выбрать канал" : "Выбрать группу",
        request_chat: {
          request_id, chat_is_channel: type === "channel", user_administrator_rights: rights,
          bot_administrator_rights: rights, bot_is_member: true, request_title: true
        }
      }))], resize_keyboard: true, one_time_keyboard: true
    }
  });
}

async function acceptSharedChat(api, actor, shared, config, store) {
  const wanted = kinds.get(shared.request_id);
  if (!wanted || !Number.isSafeInteger(shared.chat_id) || shared.chat_id >= 0) return;
  const payload = { chat_id: shared.chat_id };
  let text = "Лису и владельцу личного чата нужны права администратора в выбранном сообществе.";
  try {
    const [chat, human, bot] = await Promise.all([
      api("getChat", payload),
      api("getChatMember", { ...payload, user_id: actor }),
      api("getChatMember", { ...payload, user_id: botId(config) })
    ]);
    if (chat.id === shared.chat_id && types.has(chat.type) && (chat.type === "channel") === (wanted === "channel") &&
        isAdmin(human) && isAdmin(bot)) {
      store.rememberChat(botId(config), chat, true);
      text = `«${chat.title}» добавлен в список. В окне запуска открой «Сообщество» и нажми «Обновить список чатов».`;
    }
  } catch (error) {
    if (![400, 403].includes(error.code)) throw error;
  }
  return api("sendMessage", { chat_id: actor, text, reply_markup: { remove_keyboard: true } });
}

module.exports = { acceptSharedChat, botId, chooseChat, observeManagedChats, rememberMembership };
