"use strict";

const isAdmin = member => ["creator", "administrator"].includes(member?.status);

function adminSources(config) {
  return [
    ...(config.modChatId && config.syncChatAdmins ? [{ chat: config.modChatId, label: "Чат" }] : []),
    ...(config.adminChannel ? [{ chat: config.adminChannel, label: "Канал" }] : [])
  ];
}

async function telegramAdmins(api, chat) {
  const members = await api("getChatAdministrators", { chat_id: chat }, AbortSignal.timeout(6000));
  return members.filter(member => isAdmin(member) && !member.user?.is_bot && Number.isSafeInteger(member.user?.id));
}

function teamDirectory(api, config, log, clock = Date.now) {
  const sources = adminSources(config);
  const byChat = new Map();
  let refreshAt = 0;
  const failures = new Set();
  return {
    async refresh() {
      if (!sources.length || clock() < refreshAt) return;
      refreshAt = clock() + 60000;
      await Promise.all(sources.map(async ({ chat, label }) => {
        try {
          byChat.set(chat, new Set((await telegramAdmins(api, chat)).map(member => member.user.id)));
          failures.delete(chat);
        } catch {
          byChat.delete(chat);
          if (!failures.has(chat)) log.warn(`${label}: список администраторов недоступен. Проверь доступ Лиса.`);
          failures.add(chat);
        }
      }));
    },
    has(user) {
      return [...byChat.values()].some(admins => admins.has(user));
    }
  };
}

module.exports = { adminSources, isAdmin, teamDirectory, telegramAdmins };
