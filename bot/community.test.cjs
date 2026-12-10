"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { handleUpdate, readConfig } = require("./bot.cjs");
const { openStore } = require("./store.cjs");

const chat = -10012345;
const config = readConfig({
  TELEGRAM_BOT_TOKEN: "123:test",
  TELEGRAM_MOD_CHAT_ID: String(chat),
  TELEGRAM_ADMIN_IDS: "99"
});

function fixture(t) {
  const store = openStore(":memory:");
  t.after(() => store.close());
  let updateId = 100;
  const actions = [];
  const members = new Map([
    [99, { status: "creator", user: { id: 99 } }],
    [90, { status: "administrator", user: { id: 90 }, can_invite_users: true }],
    [11, { status: "member", user: { id: 11 } }],
    [12, { status: "member", user: { id: 12 } }]
  ]);
  let deniedDm = false;
  const api = async (method, params) => {
    actions.push({ method, params });
    if (method === "getChatMember") return members.get(params.user_id) ?? { status: "left", user: { id: params.user_id } };
    if (method === "createChatInviteLink") return { invite_link: "https://t.me/+testOnly" };
    if (method === "sendMessage" && params.chat_id === 99 && deniedDm) {
      throw Object.assign(new Error(), { code: 403 });
    }
    return true;
  };

  function send(update) {
    return handleUpdate(update, api, config, store, "FoxTestBot");
  }

  function makeText(user, text, target, group = chat, type = "supergroup") {
    const message = {
      message_id: updateId++, date: 1, chat: { id: group, type },
      from: { id: user }, text,
      ...(target && { reply_to_message: { from: { id: target } } })
    };
    return { update_id: message.message_id, message };
  }

  function dm(user, text) {
    return send(makeText(user, text, undefined, user, "private"));
  }

  function press(user, data, userChat = user) {
    return send({
      update_id: updateId++,
      callback_query: {
        id: String(updateId), from: { id: user }, data,
        message: { date: 1, message_id: 22, chat: { id: userChat, type: "private" } }
      }
    });
  }

  function request(user, requestChat, date = Math.floor(Date.now() / 1000), group = chat) {
    const item = { chat: { id: group, type: "supergroup" }, from: { id: user }, user_chat_id: requestChat, date };
    return send({ update_id: updateId++, chat_join_request: item });
  }

  return {
    actions, members, store, send, makeText, dm, press, request,
    last: () => actions.at(-1),
    denyInviteDm: () => { deniedDm = true; }
  };
}

test("голосование и статистика разделены по участникам, старый опрос не принимает голоса", async t => {
  const bot = fixture(t);
  await bot.dm(11, "/start poll");
  assert.match(bot.last().params.text, /Опрос дня/);
  const old = bot.last().params.reply_markup.inline_keyboard[0][0].callback_data;
  await bot.dm(11, "/poll_set Тест? | Первый | Второй | Третий");
  assert.match(bot.last().params.text, /доступна команде/);
  await bot.dm(99, "/poll_set Когда встретимся? | Пятница | Суббота | Воскресенье");
  const [first, second] = bot.last().params.reply_markup.inline_keyboard;
  await bot.press(11, old);
  assert.match(bot.last().params.text, /опрос обновился/);
  await bot.press(11, first[0].callback_data);
  await bot.press(11, second[0].callback_data);
  assert.match(bot.last().params.text, /Пятница — 0\nСуббота — 1/);
  await bot.press(12, first[0].callback_data);
  assert.match(bot.last().params.text, /Участников: 2/);
  await bot.dm(99, "/poll_set Новый? | Один | Два | Три");
  assert.match(bot.last().params.text, /уже есть голоса/);
  await bot.dm(11, "/profile");
  assert.match(bot.last().params.text, /Опросов пройдено: 1/);
  assert.match(bot.last().params.text, /Уровень 1 · Новичок \(5 баллов\)/);
  assert.match(bot.last().params.text, /Достижения: Первый голос/);
  assert.equal(bot.store.profile(99).polls, 0);
  assert.equal(bot.store.poll(11, second[0].callback_data.split(":")[1]).choice, 1);
  await bot.press(11, "privacy_delete");
  assert.equal(bot.store.profile(11).polls, 0);
  assert.equal(bot.store.profile(12).polls, 1);
});

test("модерация ограничена одной группой и реальными правами Telegram", async t => {
  const bot = fixture(t);
  await bot.send(bot.makeText(99, "/ban 11", undefined, -100999));
  assert.equal(bot.actions.length, 0);
  await bot.send(bot.makeText(11, "/ban 12"));
  assert.deepEqual(bot.actions.map(call => call.method), ["getChatMember"]);
  await bot.send(bot.makeText(90, "/ban 12"));
  assert.match(bot.last().params.text, /нужны соответствующие права/);
  await bot.send(bot.makeText(99, "/ban 90"));
  assert.match(bot.last().params.text, /только к обычным участникам/);
  assert.equal(bot.actions.some(call => call.method === "banChatMember"), false);
  const warning = bot.makeText(99, "/warn Без перехода на личности", 11);
  await bot.send(warning);
  await bot.send(warning);
  assert.equal(bot.store.warns(chat, 11), 1);
  await bot.send(bot.makeText(99, "/warns 11"));
  assert.match(bot.last().params.text, /11: 1/);
  await bot.send(bot.makeText(99, "/unwarn 11"));
  assert.equal(bot.store.warns(chat, 11), 0);
  await bot.send(bot.makeText(99, "/modpoll"));
  assert.equal(bot.last().params.reply_markup.inline_keyboard[0][0].url, "https://t.me/FoxTestBot?start=poll");
  await bot.send(bot.makeText(99, "/mute 0", 11));
  assert.match(bot.last().params.text, /длительность/);
  await bot.send(bot.makeText(99, "/mute 15 Причина", 11));
  const mute = bot.actions.find(call => call.method === "restrictChatMember");
  assert.equal(mute.params.permissions.can_send_messages, false);
  assert.ok(mute.params.until_date - Math.floor(Date.now() / 1000) >= 899);
  bot.members.set(11, { status: "restricted", user: { id: 11 } });
  await bot.send(bot.makeText(99, "/unmute 11"));
  assert.equal(bot.actions.filter(call => call.method === "restrictChatMember").at(-1).params.permissions.can_send_messages, true);
  await bot.send(bot.makeText(99, "/kick 11"));
  assert.ok(bot.actions.find(call => call.method === "banChatMember").params.until_date);
  await bot.send(bot.makeText(99, "/ban 11"));
  assert.deepEqual(bot.actions.filter(call => call.method === "banChatMember").at(-1).params, { chat_id: chat, user_id: 11 });
  await bot.send(bot.makeText(99, "/unban 11"));
  assert.equal(bot.actions.find(call => call.method === "unbanChatMember").params.only_if_banned, true);
});

test("заявка ждёт актуального согласия, исключение допускает повторный вход", async t => {
  const bot = fixture(t);
  const now = Math.floor(Date.now() / 1000);
  await bot.request(11, 421, now);
  assert.equal(bot.actions.length, 0);
  await bot.send(bot.makeText(99, "/modrules https://t.me/example/1"));
  await bot.request(11, 421, now, -100999);
  assert.equal(bot.store.joinRequest(chat, 11), undefined);
  await bot.request(11, 421, now);
  const oldButton = bot.last().params.reply_markup.inline_keyboard[1][0].callback_data;
  await bot.press(12, oldButton, 421);
  assert.equal(bot.actions.some(call => call.method === "approveChatJoinRequest"), false);
  await bot.send(bot.makeText(99, "/modrules https://t.me/example/2"));
  await bot.press(11, oldButton, 421);
  assert.equal(bot.actions.some(call => call.method === "approveChatJoinRequest"), false);
  await bot.request(11, 421, now + 1);
  const newButton = bot.last().params.reply_markup.inline_keyboard[1][0].callback_data;
  await bot.press(11, newButton, 421);
  assert.equal(bot.store.accepted(chat, 11, 2), true);
  assert.deepEqual(bot.actions.find(call => call.method === "approveChatJoinRequest").params, { chat_id: chat, user_id: 11 });
  assert.equal(bot.store.joinRequest(chat, 11), undefined);
  await bot.send(bot.makeText(99, "/modexempt 12"));
  await bot.request(12, 422, now);
  assert.equal(bot.last().method, "approveChatJoinRequest");
  await bot.send(bot.makeText(99, "/modunexempt 12"));
  await bot.request(12, 422, now + 1);
  assert.equal(bot.last().method, "sendMessage");
  bot.denyInviteDm();
  await bot.send(bot.makeText(99, "/modinvite"));
  assert.ok(bot.actions.some(call => call.method === "revokeChatInviteLink"));
});
