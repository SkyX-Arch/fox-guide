"use strict";

const { createHmac } = require("node:crypto");
const { communityDay } = require("../docs/content.js");

function mascotKey(config, user) {
  return createHmac("sha256", config.token).update(`mascot:${user}`).digest("base64url");
}

function observeMascotMessage(message, config, store, now = new Date()) {
  const { chat, from, date, sender_chat: senderChat, forward_origin: forwarded } = message;
  const text = message.text ?? message.caption;
  if (!["group", "supergroup"].includes(chat?.type) || !Number.isSafeInteger(from?.id) || from.id <= 0 ||
      from.is_bot || senderChat || forwarded || !Number.isSafeInteger(date) || date <= 0 ||
      date * 1000 > now.getTime() + 60000 || date * 1000 < now.getTime() - 86400000 ||
      typeof text !== "string" || text.trimStart().startsWith("/")) return;
  const words = text.replace(/https?:\/\/\S+/gi, " ").match(/[\p{L}\p{N}]+/gu);
  if (!words || words.length < 2 || words.join("").length < 12) return;
  const day = communityDay(now, config.timeZone);
  if (communityDay(new Date(date * 1000), config.timeZone) === day) {
    store.recordMascotActivity(mascotKey(config, from.id), day, date);
  }
}

module.exports = { mascotKey, observeMascotMessage };
