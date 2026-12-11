"use strict";

const moderationCommands = [
  "warn", "warns", "unwarn", "mute", "unmute", "ban", "unban", "kick", "modinfo",
  "modexempt", "modunexempt", "modrules", "modinvite", "modpoll", "xp"
];

function integerSetting(env, name, fallback, min, max) {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name}: укажи целое число от ${min} до ${max}.`);
  }
  return value;
}

function choiceSetting(env, name, fallback, allowed) {
  const value = env[name]?.trim() || fallback;
  if (!allowed.includes(value)) throw new Error(`${name}: допустимые значения — ${allowed.join(", ")}.`);
  return value;
}

function communitySettings(env, commands, modChatId, rulesUrl) {
  const channel = env.TELEGRAM_ADMIN_CHANNEL?.trim();
  const adminChannel = /^@[A-Za-z0-9_]{5,32}$/.test(channel ?? "") ? channel : Number(channel);
  if (channel && typeof adminChannel !== "string" &&
      (!/^-[1-9]\d*$/.test(channel) || !Number.isSafeInteger(adminChannel))) {
    throw new Error("TELEGRAM_ADMIN_CHANNEL: укажи @username канала или его отрицательный числовой ID.");
  }
  const gate = choiceSetting(env, "TELEGRAM_GATE_MODE", "chat", ["chat", "on", "off"]);
  if (gate !== "chat" && !modChatId) throw new Error("Для настройки допуска укажи ID группы.");
  if (gate === "on" && !rulesUrl) throw new Error("Для допуска по правилам укажи HTTPS-ссылку на правила.");
  let commandMenu = commands;
  if (env.TELEGRAM_COMMAND_MENU?.trim()) {
    try { commandMenu = JSON.parse(env.TELEGRAM_COMMAND_MENU); }
    catch { throw new Error("TELEGRAM_COMMAND_MENU: меню команд должно быть массивом JSON."); }
    if (!Array.isArray(commandMenu) || new Set(commandMenu.map(item => item?.command)).size !== commandMenu.length ||
        commandMenu.some(item => !commands.some(known => known.command === item?.command) ||
          typeof item.description !== "string" || !item.description.trim() || Array.from(item.description).length > 256)) {
      throw new Error("TELEGRAM_COMMAND_MENU: выбери известные команды с уникальными именами и описаниями до 256 символов.");
    }
    commandMenu = commandMenu.map(({ command, description }) => ({ command, description: description.trim() }));
  }
  const disabledCommands = new Set((env.TELEGRAM_DISABLED_MOD_COMMANDS ?? "").split(",").map(value => value.trim()).filter(Boolean));
  if ([...disabledCommands].some(command => !moderationCommands.includes(command))) {
    throw new Error("TELEGRAM_DISABLED_MOD_COMMANDS: обнаружена неизвестная команда.");
  }
  return {
    adminChannel: channel ? adminChannel : undefined,
    syncChatAdmins: choiceSetting(env, "TELEGRAM_SYNC_CHAT_ADMINS", "on", ["on", "off"]) === "on",
    commandMenu, disabledCommands, gate,
    defaultMute: integerSetting(env, "TELEGRAM_DEFAULT_MUTE_MIN", 60, 1, 10080),
    warnThreshold: integerSetting(env, "TELEGRAM_WARN_THRESHOLD", 0, 0, 100),
    warningDays: integerSetting(env, "TELEGRAM_WARN_TTL_DAYS", 7, 1, 365),
    warningMute: integerSetting(env, "TELEGRAM_WARN_MUTE_MIN", 60, 1, 10080),
    requireReason: choiceSetting(env, "TELEGRAM_REQUIRE_MOD_REASON", "off", ["off", "on"]) === "on",
    xpPerMessage: integerSetting(env, "TELEGRAM_MESSAGE_XP", 2, 0, 20),
    xpDailyMessages: integerSetting(env, "TELEGRAM_XP_DAILY_MESSAGES", 5, 1, 50),
    xpCooldown: integerSetting(env, "TELEGRAM_XP_COOLDOWN_SEC", 120, 30, 86400),
    xpManualMax: integerSetting(env, "TELEGRAM_XP_MANUAL_MAX", 100, 1, 1000)
  };
}

module.exports = { communitySettings, moderationCommands };
