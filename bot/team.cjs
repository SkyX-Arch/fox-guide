"use strict";

const isAdmin = member => ["creator", "administrator"].includes(member?.status);

async function humanAdministrator(api, chat, user) {
  if (!Number.isSafeInteger(chat) || chat >= 0 || !Number.isSafeInteger(user) || user <= 0) return null;
  try {
    const member = await api("getChatMember", { chat_id: chat, user_id: user }, AbortSignal.timeout(6000));
    return isAdmin(member) && member.user?.id === user && !member.user.is_bot ? member : null;
  } catch (error) {
    if ([400, 403].includes(error.code)) return null;
    throw error;
  }
}

function adminSources(config) {
  return [
    ...(config.modChatId && config.syncChatAdmins ? [{ chat: config.modChatId, label: "Чат" }] : []),
    ...(Number.isSafeInteger(config.adminChannel) ? [{ chat: config.adminChannel, label: "Канал" }] : [])
  ];
}

async function telegramAdmins(api, chat) {
  const members = await api("getChatAdministrators", { chat_id: chat }, AbortSignal.timeout(6000));
  return members.filter(member => isAdmin(member) && !member.user?.is_bot && Number.isSafeInteger(member.user?.id));
}

function teamDirectory(api, config, log, clock = Date.now) {
  const sources = adminSources(config);
  const byChat = new Map();
  const bot = Number(config.token.split(":", 1)[0]);
  let refreshAt = 0;
  const failures = new Set();
  if (typeof config.adminChannel === "string") {
    log.warn("Для синхронизации канала выбери его из списка в GUI. Постоянный ID защитит от повторного использования @username.");
  }
  return {
    async refresh() {
      if (!sources.length || clock() < refreshAt) return;
      refreshAt = clock() + 60000;
      await Promise.all(sources.map(async ({ chat, label }) => {
        try {
          const membership = await api("getChatMember", { chat_id: chat, user_id: bot }, AbortSignal.timeout(6000));
          if (!isAdmin(membership)) throw new Error();
          byChat.set(chat, new Set((await telegramAdmins(api, chat)).map(member => member.user.id)));
          failures.delete(chat);
        } catch {
          byChat.delete(chat);
          if (!failures.has(chat)) log.warn(`${label}: список администраторов недоступен. Проверь доступ Лиса.`);
          failures.add(chat);
        }
      }));
    },
    observe(update) {
      const membership = update.my_chat_member ?? update.chat_member;
      if (!sources.some(source => source.chat === membership?.chat?.id)) return;
      const { chat, old_chat_member: previous, new_chat_member: member } = membership;
      if (update.my_chat_member && member?.user?.id === bot) {
        byChat.delete(chat.id);
        refreshAt = 0;
      } else if (isAdmin(previous) !== isAdmin(member) && member?.user?.id) {
        if (!isAdmin(member)) byChat.get(chat.id)?.delete(member.user.id);
        refreshAt = 0;
      }
    },
    async verify(user) {
      const candidates = sources.filter(({ chat }) => byChat.get(chat)?.has(user));
      const checks = await Promise.all(candidates.map(async ({ chat }) => {
        try {
          const membership = await api("getChatMember", { chat_id: chat, user_id: bot }, AbortSignal.timeout(6000));
          if (!isAdmin(membership) || membership.user?.id !== bot) {
            byChat.delete(chat);
            return null;
          }
          const member = await humanAdministrator(api, chat, user);
          if (!member) byChat.get(chat)?.delete(user);
          return member;
        } catch (error) {
          if (Number.isInteger(error.code)) return null;
          throw error;
        }
      }));
      return checks.some(Boolean);
    }
  };
}

module.exports = { adminSources, isAdmin, humanAdministrator, teamDirectory, telegramAdmins };
