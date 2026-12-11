"use strict";

const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { handleUpdate, readConfig } = require("./bot.cjs");
const { openStore } = require("./store.cjs");
const { teamDirectory } = require("./team.cjs");
const { moderationMenu } = require("./moderation.cjs");
const { communityProgress } = require("../docs/progression.js");
const { validLaunch } = require("./public-proxy.cjs");
const { registerTopicCommands } = require("./topic-commands.cjs");
const { mascotKey, observeMascotMessage } = require("./mascot.cjs");

const chat = -10012345;
const config = readConfig({
  TELEGRAM_BOT_TOKEN: "123:test",
  TELEGRAM_MOD_CHAT_ID: String(chat),
  TELEGRAM_ADMIN_IDS: "99"
});

function fixture(t, options = config) {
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
    if (method === "getChatMember") {
      const member = members.get(params.user_id);
      if (member instanceof Error) throw member;
      return member ?? { status: "left", user: { id: params.user_id } };
    }
    if (method === "createChatInviteLink") return { invite_link: "https://t.me/+testOnly" };
    if (method === "sendMessage" && params.chat_id === 99 && deniedDm) {
      throw Object.assign(new Error(), { code: 403 });
    }
    return true;
  };

  function send(update, team, topicCommands, topicAppAvailable) {
    return handleUpdate(update, api, options, store, "FoxTestBot", team, topicCommands, topicAppAvailable);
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
    denyInviteDm: (deny = true) => { deniedDm = deny; }
  };
}

test("Telegram показывает модерацию только админам, сохраняя личные команды обоим спискам", async () => {
  const calls = [];
  const published = new Map([["chat", [{ command: "help", description: "Команды" }]]]);
  const api = async (method, params) => {
    calls.push({ method, params });
    if (method === "getMyCommands") return published.get(params.scope.type) ?? [];
    published.set(params.scope.type, params.commands);
    return true;
  };
  const settings = { ...config, webAppUrl: "https://example.test/fox/", disabledCommands: new Set(["ban"]) };
  const log = { warn() {} };
  assert.equal(await registerTopicCommands(api, { ...settings, modChatId: undefined }, {}, log), false);
  assert.equal(calls.length, 0);
  assert.equal(await registerTopicCommands(api, settings, { has_main_web_app: true }, log), true);
  assert.deepEqual(calls[1].params.scope, { type: "chat", chat_id: chat });
  assert.deepEqual(calls[4].params.scope, { type: "chat_administrators", chat_id: chat });
  const members = published.get("chat");
  const admins = published.get("chat_administrators");
  assert.deepEqual(members.filter(item => item.is_ephemeral).map(item => item.command),
    ["poll", "materials", "profile", "menu", "report"]);
  assert.equal(members.at(-1).command, "help");
  assert.ok(admins.some(item => item.command === "menu" && item.is_ephemeral));
  assert.ok(admins.some(item => item.command === "reports" && item.is_ephemeral));
  assert.ok(admins.some(item => item.command === "modinfo" && item.is_ephemeral));
  assert.ok(admins.some(item => item.command === "warns" && item.is_ephemeral));
  assert.ok(admins.some(item => item.command === "mute" && !item.is_ephemeral));
  assert.ok(!members.some(item => ["mute", "reports", "modinfo"].includes(item.command)));
  assert.ok(!admins.some(item => item.command === "ban"));
  assert.equal(await registerTopicCommands(api, settings, { has_main_web_app: false }, log), true);
  assert.ok(published.get("chat").some(item => item.command === "profile" && item.is_ephemeral));
});

test("участник получает подписанный переход только в личном ответе исходного топика", async t => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const bot = fixture(t, { ...config, webAppUrl: "https://example.test/fox/",
    publicProxy: { ip: "198.51.100.42", launchKey: privateKey } });
  const invoke = async (text, changes = {}, enabled = true) => {
    const update = bot.makeText(11, text);
    Object.assign(update.message, { ephemeral_message_id: 43, message_thread_id: 44, ...changes });
    return bot.send(update, undefined, enabled);
  };
  for (const [command, view] of [["poll", "polls"], ["materials", "materials"], ["profile", "profile"]]) {
    await invoke(`/${command}@FoxTestBot`);
    const { method, params } = bot.last();
    assert.equal(method, "sendMessage");
    assert.equal(params.chat_id, chat);
    assert.equal(params.message_thread_id, 44);
    assert.deepEqual(params.ephemeral_message_parameters, { receiver_user_id: 11 });
    assert.deepEqual(params.reply_parameters, { ephemeral_message_id: 43 });
    const [launch, textOption] = params.reply_markup.inline_keyboard[0];
    assert.match(textOption.callback_data, /^t:b:/);
    const url = new URL(launch.url);
    assert.equal(url.origin, "https://t.me");
    const start = url.searchParams.get("startapp");
    assert.match(start, /^[\w-]{1,512}$/);
    assert.ok(start.startsWith(`${view}_`));
    const ticket = Buffer.from(start.slice(view.length + 1), "base64url").toString();
    assert.ok(validLaunch(ticket, 11, "198.51.100.42", publicKey));
    assert.equal(validLaunch(ticket, 12, "198.51.100.42", publicKey), false);
  }
  await invoke("/poll", { ephemeral_message_id: undefined });
  await invoke("/poll@OtherBot");
  await invoke("/poll", { chat: { id: -555, type: "supergroup" } });
  await invoke("/poll", {}, false);
  assert.equal(bot.actions.length, 3);
  await invoke("/menu");
  const { params } = bot.last();
  assert.deepEqual(params.ephemeral_message_parameters, { receiver_user_id: 11 });
  assert.deepEqual(params.reply_markup.inline_keyboard.map(row =>
    new URL(row[0].url).searchParams.get("startapp").split("_", 1)[0]), ["polls", "materials", "profile"]);
});

test("текстовый профиль в топике форматируется и доступен только автору команды", async t => {
  const bot = fixture(t, { ...config, webAppUrl: "https://example.test/fox/" });
  bot.store.grantExperience(chat, 1, 11, 99, 12, "За помощь новичку");
  bot.store.grantExperience(chat, 2, 12, 99, 34, "Чужое начисление");
  const command = bot.makeText(11, "/profile");
  Object.assign(command.message, { ephemeral_message_id: 43, message_thread_id: 44 });
  await bot.send(command, undefined, true);
  const data = bot.last().params.reply_markup.inline_keyboard[0][1].callback_data;
  const press = (user, fields = {}) => bot.send({ callback_query: {
    id: "profile", data, from: { id: user, first_name: "Алиса 🐾" },
    message: { chat: { id: chat, type: "supergroup" }, ephemeral_message_id: 70, ...fields }
  } });

  await press(12);
  assert.equal(bot.last().method, "answerCallbackQuery");
  await press(11, { receiver_user: { id: 12 } });
  assert.equal(bot.last().method, "answerCallbackQuery");
  await press(11, { ephemeral_message_id: undefined });
  assert.equal(bot.last().method, "answerCallbackQuery");
  assert.equal(bot.actions.filter(action => action.method === "sendMessage").length, 1);
  assert.ok(bot.actions.every(action => action.method !== "editEphemeralMessageText"));

  await press(11);
  const { method, params } = bot.last();
  assert.equal(method, "editEphemeralMessageText");
  assert.equal(params.ephemeral_message_id, 70);
  assert.equal(params.receiver_user_id, 11);
  assert.match(params.text, /Привет, Алиса 🐾!/);
  assert.match(params.text, /[▰▱]{10}  Опыт · 12/);
  assert.match(params.text, /\+12 · За помощь новичку/);
  assert.doesNotMatch(params.text, /Чужое начисление/);
  assert.deepEqual(params.entities.map(({ offset, length }) => params.text.slice(offset, offset + length)), [
    "🦊 Мой профиль", "🌿 Уровень 1 · Новичок", "🐾 Участие", "🏅 Достижения · 1 из 13",
    "🤍 Последние начисления от команды"
  ]);
});

test("в личном меню топика можно менять голос и сохранять материалы без Mini App", async t => {
  const bot = fixture(t, { ...config, webAppUrl: "https://example.test/fox/" });
  bot.store.savePollDraft(99, 1, "Когда встретимся?", ["В пятницу", "В субботу"]);
  const { id } = bot.store.pollDraft(99);
  assert.ok(bot.store.openPoll(99, id));
  const command = bot.makeText(11, "/menu");
  command.message.ephemeral_message_id = 43;
  await bot.send(command, undefined, true, false);
  const keyboard = () => bot.last().params.reply_markup.inline_keyboard.flat();
  const press = (text, appAvailable = false) => {
    const { callback_data: data } = keyboard().find(button => text.test(button.text));
    return bot.send({ callback_query: {
      id: text.source, data, from: { id: 11 },
      message: { chat: { id: chat, type: "supergroup" }, ephemeral_message_id: 70, receiver_user: { id: 11 } }
    } }, undefined, true, appAvailable);
  };
  assert.ok(keyboard().every(button => button.callback_data));
  await press(/^Опросы здесь$/);
  assert.match(bot.last().params.text, /Когда встретимся/);
  await press(/^В пятницу$/);
  await press(/^В субботу$/);
  assert.match(bot.last().params.text, /В пятницу — 0\nВ субботу — 1/);
  assert.equal(bot.store.pollResults(11, id).choice, 1);
  assert.equal(bot.store.pollResults(12, id).choice, null);
  await press(/Все опросы/);
  await press(/Главное меню/);
  await press(/^Материалы здесь$/);
  await press(/^Самопринятие$/);
  await press(/^Как я разговариваю с собой$/);
  assert.ok(!keyboard().some(button => button.text === "Читать полную статью"));
  await press(/^Сохранить$/);
  assert.match(bot.last().params.text, /Сохранил!/);
  await press(/Мои закладки/);
  assert.ok(keyboard().some(button => button.text === "Как я разговариваю с собой"));
  await press(/^Как я разговариваю с собой$/, true);
  assert.equal(keyboard().find(button => button.text === "Читать полную статью")?.url,
    "https://t.me/FoxTestBot?startapp=article_inner-voice");
  assert.deepEqual(bot.store.bookmarks(11), ["inner-voice"]);
  assert.deepEqual(bot.store.bookmarks(12), []);
  assert.ok(bot.actions.filter(action => action.method === "editEphemeralMessageText")
    .every(action => action.params.receiver_user_id === 11 && action.params.ephemeral_message_id === 70));
});

test("личная жалоба скрывает автора, объединяется с дубликатами и видна только админам группы", async t => {
  const bot = fixture(t);
  const send = async (user, command, changes = {}) => {
    const update = bot.makeText(user, command);
    Object.assign(update.message, { ephemeral_message_id: 43, message_thread_id: 44, ...changes });
    await bot.send(update, undefined, true);
  };
  await send(11, "/report", { reply_to_message: { from: { id: 12 }, chat: { id: chat }, message_id: 50 } });
  assert.equal(bot.last().method, "sendMessage");
  assert.deepEqual(bot.last().params.ephemeral_message_parameters, { receiver_user_id: 11 });
  assert.equal(bot.last().params.message_thread_id, 44);
  assert.match(bot.last().params.text, /передана модераторам/);
  const link = "https://t.me/c/12345/44/50";
  await send(11, `/report ${link}`);
  assert.match(bot.last().params.text, /уже отправлена/);
  await send(11, "/report https://t.me/c/99999/50");
  assert.match(bot.last().params.text, /из этой группы/);
  assert.equal(bot.store.pendingReports(chat, 10, 0).length, 1);
  await send(13, `/report ${link}`);
  assert.equal(bot.store.pendingReports(chat, 10, 0)[0].complaints, 2);
  await send(12, "/reports");
  assert.match(bot.last().params.text, /доступна администраторам/);
  await send(90, "/reports");
  const answer = bot.last().params;
  assert.deepEqual(answer.ephemeral_message_parameters, { receiver_user_id: 90 });
  const [original, done] = answer.reply_markup.inline_keyboard[0];
  assert.equal(original.url, "https://t.me/c/12345/50?thread=44");
  assert.doesNotMatch(JSON.stringify(answer), /receiver_user_id":11|user_id":11/);
  const callback = user => bot.send({ callback_query: {
    id: "action", from: { id: user }, data: done.callback_data,
    message: { chat: { id: chat, type: "supergroup" }, ephemeral_message_id: 70, receiver_user: { id: user } }
  } });
  await callback(12);
  assert.equal(bot.store.pendingReports(chat, 10, 0).length, 1);
  await callback(90);
  assert.equal(bot.last().method, "editEphemeralMessageText");
  assert.equal(bot.last().params.receiver_user_id, 90);
  assert.equal(bot.store.pendingReports(chat, 10, 0).length, 0);
  await send(12, `/report ${link}`);
  assert.match(bot.last().params.text, /передана модераторам/);
  assert.equal(bot.store.pendingReports(chat, 10, 0).length, 0);
});

test("суточный лимит жалоб сбрасывается, а устаревшие жалобы очищаются", t => {
  const bot = fixture(t);
  const now = 1760000000000;
  for (const id of [1, 2, 3]) assert.equal(bot.store.lodgeReport(chat, id, 44, "actor-a", `receipt${id}`, now), "accepted");
  assert.equal(bot.store.lodgeReport(chat, 4, 44, "actor-a", "receipt4", now), "limited");
  bot.store.pruneReports(now + 86400001);
  assert.equal(bot.store.lodgeReport(chat, 4, 44, "actor-a", "receipt4", now + 86400001), "accepted");
  bot.store.pruneReports(now + 32 * 86400000);
  assert.equal(bot.store.pendingReports(chat, 10, 0).length, 0);
});

test("команда открывает и закрывает опрос вручную, старые кнопки не голосуют в новом", async t => {
  const bot = fixture(t, { ...config, adminIds: new Set([99, 90]) });
  await bot.dm(11, "/start poll");
  assert.match(bot.last().params.text, /нет открытых опросов/);
  await bot.dm(11, "/poll_set Тест? | Первый | Второй | Третий");
  assert.match(bot.last().params.text, /доступна команде/);
  await bot.press(99, "poll_edit");
  assert.equal(bot.store.draft(99), "poll");
  await bot.dm(99, "Дубликаты? | Да | да");
  assert.match(bot.last().params.text, /должны отличаться/);
  assert.equal(bot.store.draft(99), "poll");
  await bot.dm(99, "Когда встретимся? | Пятница | Суббота");
  assert.match(bot.last().params.text, /Предпросмотр черновика/);
  const draft = bot.store.pollDraft(99);
  assert.equal(bot.store.currentPoll(), undefined);
  await bot.dm(11, `/start poll_${draft.id}`);
  assert.match(bot.last().params.text, /Этот опрос недоступен/);
  await bot.press(11, `poll_open:${draft.id}`);
  assert.match(bot.last().params.text, /доступна команде/);
  await bot.press(90, `poll_open:${draft.id}`);
  assert.equal(bot.store.currentPoll(), undefined);
  await bot.press(99, `poll_open:${draft.id}`);
  await bot.press(99, `poll_open:${draft.id}`);
  assert.equal(bot.store.currentPoll().id, draft.id);
  await bot.dm(11, "/poll");
  const [first, second] = bot.last().params.reply_markup.inline_keyboard;
  await bot.press(11, "vote:2026-12-10:0:1");
  assert.equal(bot.store.pollResults(11, draft.id).choice, null);
  await bot.press(11, first[0].callback_data);
  await bot.press(11, second[0].callback_data);
  assert.match(bot.last().params.text, /Пятница — 0\nСуббота — 1/);
  await bot.press(12, first[0].callback_data);
  assert.match(bot.last().params.text, /Участников: 2/);
  await bot.dm(90, "/poll_set Новый? | Один | Два | Три | Четыре | Пять | Шесть");
  const next = bot.store.pollDraft(90);
  await bot.press(90, `poll_open:${next.id}`);
  assert.match(bot.last().params.text, /Сначала закрой открытый опрос/);
  await bot.press(90, `poll_confirm_close:${draft.id}`);
  assert.equal(bot.store.currentPoll().id, draft.id);
  await bot.press(90, `poll_close:${draft.id}`);
  assert.match(bot.last().params.text, /Опрос завершён/);
  await bot.dm(11, "/poll");
  assert.match(bot.last().params.text, /нет открытых опросов/);
  await bot.press(90, `poll_open:${next.id}`);
  await bot.press(11, first[0].callback_data);
  assert.match(bot.last().params.text, /Опрос завершён/);
  assert.equal(bot.store.pollResults(11, draft.id).choice, null);
  assert.deepEqual(bot.store.pollResults(11, draft.id).counts.map(row => row.votes), [1, 1]);
  assert.equal(bot.store.pollResults(11, next.id).choice, null);
  await bot.dm(11, "/profile");
  assert.match(bot.last().params.text, /опросы — 1/);
  assert.match(bot.last().params.text, /Уровень 1 · Новичок\n[▰▱]{10}  Опыт · 5/);
  assert.match(bot.last().params.text, /Достижения · 1 из 13\nПервый голос/);
  assert.equal(bot.store.profile(99).polls, 0);
  await bot.press(11, "privacy_delete");
  assert.equal(bot.store.profile(11).polls, 0);
  assert.equal(bot.store.profile(12).polls, 1);
});

test("начисления из чата ограничены паузой, дневным лимитом и уникальными сообщениями", async t => {
  const bot = fixture(t, { ...config, xpDailyMessages: 2 });
  const start = Date.UTC(2026, 11, 10, 7) / 1000;
  t.mock.method(Date, "now", () => (start + 86500) * 1000);
  const make = (text, offset, extra = {}) => {
    const update = bot.makeText(11, text);
    Object.assign(update.message, { date: start + offset }, extra);
    return update;
  };
  const first = make("Сегодня хочу поделиться впечатлениями от встречи", 0);
  const second = make("Может быть, в следующий раз соберёмся на прогулку?", 120);
  for (const update of [
    first, first,
    make("Сегодня хочу поделиться впечатлениями от встречи!!!", 120),
    make("Пауза между сообщениями ещё не прошла", 119),
    make("Это сообщение было переслано сюда из канала", 120, { forward_origin: { type: "channel" } }),
    make("Анонимный пост от имени группы", 120, { sender_chat: { id: chat } }),
    make("Это пишет другой тестовый бот", 120, { from: { id: 11, is_bot: true } }),
    make("Это сообщение пришло из другого чата", 120, { chat: { id: -666, type: "supergroup" } }),
    second,
    make("Третье сообщение уже выходит за дневной лимит", 240),
    make("На следующий день лимит снова доступен", 86400)
  ]) await bot.send(update);
  const profile = bot.store.profile(11);
  assert.equal(profile.messages, 3);
  assert.equal(profile.chatDays, 2);
  assert.equal(profile.chatXp, 6);
  assert.equal(communityProgress(profile).achievements.filter(item => item.earned).length, 1);
  const later = (start + 4 * 86400) * 1000;
  assert.equal(bot.store.pruneChatReceipts(later), 3);
  assert.equal(bot.store.profile(11).chatXp, 6);
  assert.equal(bot.store.profile(11).chatDays, 2);
  Date.now.mock.mockImplementation(() => later);
  await bot.send(first);
  assert.equal(bot.store.profile(11).messages, 3);
});

test("Иней учитывает дневные реплики из разных групп, ограничивает частоту и сбрасывает настроение", t => {
  const bot = fixture(t);
  const date = Date.parse("2026-12-10T12:00:00+05:00") / 1000;
  const key = mascotKey(config, 11);
  const count = day => bot.store.mascotActivity(key, day);
  const observe = (offset, changes = {}) => observeMascotMessage({
    chat: { id: -555, type: "supergroup" }, from: { id: 11 },
    text: "Давайте обсудим нашу следующую встречу", date: date + offset, ...changes
  }, config, bot.store, new Date((date + offset) * 1000));
  observe(0);
  observe(30);
  observe(90, { text: "/profile" });
  observe(91, { chat: { id: 11, type: "private" } });
  observe(92, { from: { id: 11, is_bot: true } });
  observe(93, { forward_origin: { type: "user" } });
  assert.equal(count("2026-12-10"), 1);
  for (let i = 1; i < 10; i++) observe(i * 90, { chat: { id: -666, type: "group" } });
  assert.equal(count("2026-12-10"), 8);
  assert.equal(count("2026-12-11"), 0);
  observe(86400);
  assert.equal(count("2026-12-10"), 0);
  assert.equal(count("2026-12-11"), 1);
  bot.store.deleteUser(11, key);
  assert.equal(count("2026-12-11"), 0);
});

test("команда /xp проверяет права и причину, а одна команда начисляет опыт только один раз", async t => {
  const bot = fixture(t, { ...config, xpManualMax: 50 });
  await bot.send(bot.makeText(11, "/xp 12 20 За помощь"));
  await bot.send(bot.makeText(99, "/xp 99 20 За помощь"));
  await bot.send(bot.makeText(99, "/xp 11 20"));
  await bot.send(bot.makeText(99, "/xp 11 51 Это выше лимита"));
  await bot.send(bot.makeText(99, "/xp 77 20 Вне группы"));
  assert.equal(bot.store.profile(11).grantXp, 0);
  assert.equal(bot.store.profile(12).grantXp, 0);
  assert.equal(bot.store.profile(99).grantXp, 0);
  assert.equal(bot.store.profile(77).grantXp, 0);
  const grant = bot.makeText(90, "/xp 30 За помощь со встречей", 11);
  await bot.send(grant);
  await bot.send(grant);
  const profile = bot.store.profile(11);
  assert.equal(profile.grants, 1);
  assert.equal(profile.grantXp, 30);
  assert.deepEqual(profile.recentGrants.map(item => ({ ...item })), [{ points: 30, reason: "За помощь со встречей" }]);
  assert.equal(communityProgress(profile).level, 2);
  await bot.press(11, "privacy_delete");
  assert.equal(bot.store.profile(11).grants, 0);
});

test("участник может держать в очереди до трёх предложений", async t => {
  const bot = fixture(t);
  for (const text of ["Первая идея", "Вторая идея", "Третья идея", "Четвёртая идея"]) {
    await bot.press(11, "suggest_begin");
    await bot.dm(11, text);
  }
  assert.match(bot.last().params.text, /три предложения на рассмотрении/);
  const pending = bot.store.pendingSuggestions(0, 10);
  assert.equal(pending.length, 3);
  bot.store.reviewSuggestion(pending[0].id);
  await bot.press(11, "suggest_begin");
  await bot.dm(11, "Следующая идея");
  assert.equal(bot.store.pendingSuggestions(0, 10).length, 3);
});

test("синхронизация выдаёт и отзывает доступ команды по независимым источникам", async t => {
  const options = { ...config, adminChannel: -1002000 };
  const bot = fixture(t, options);
  let now = 0;
  let allowChat = true;
  let allowChannel = true;
  let channelAdmin = true;
  const api = async (method, { chat_id: source, user_id: user }) => {
    if (method === "getChatMember") {
      const botAdmin = source === chat ? allowChat : allowChannel;
      const allowed = user === 123 ? botAdmin : source === chat ? user === 90 : user === 11 && channelAdmin;
      return { status: allowed ? "administrator" : "member", user: { id: user, is_bot: user === 123 || user === 12 } };
    }
    assert.equal(method, "getChatAdministrators");
    if (source === chat) return allowChat ? [{ status: "creator", user: { id: 90 } }] : [];
    if (!allowChannel) throw new Error();
    return [
      { status: "administrator", user: { id: 11 } },
      { status: "administrator", user: { id: 12, is_bot: true } }
    ];
  };
  const log = { warn() {} };
  const team = teamDirectory(api, options, log, () => now);
  const panel = user => bot.makeText(user, "/admin", undefined, user, "private");
  await team.refresh();
  await bot.send(panel(11), team);
  assert.match(bot.last().params.text, /Панель команды/);
  assert.equal(await team.verify(12), false);
  channelAdmin = false;
  await bot.send(panel(11), team);
  assert.doesNotMatch(bot.last().params.text, /Панель команды/);
  channelAdmin = true;
  now += 60000;
  await team.refresh();
  team.observe({ chat_member: { chat: { id: options.adminChannel }, old_chat_member: { status: "administrator" },
    new_chat_member: { status: "member", user: { id: 11 } } } });
  assert.equal(await team.verify(11), false);
  allowChannel = false;
  now += 60000;
  await team.refresh();
  assert.equal(await team.verify(11), false);
  assert.equal(await team.verify(90), true);
  allowChat = false;
  now += 60000;
  await team.refresh();
  assert.equal(await team.verify(90), false);
  await bot.send(panel(99), team);
  assert.match(bot.last().params.text, /Панель команды/);

  const unpinned = teamDirectory(async () => { throw new Error("Unpinned username should never be queried"); },
    { ...options, syncChatAdmins: false, adminChannel: "@test_channel" }, log);
  await unpinned.refresh();
  assert.equal(await unpinned.verify(11), false);
});

test("настройки санкций применяют срок и порог, требуют причину и отключают команды", async t => {
  const bot = fixture(t, {
    ...config, defaultMute: 8, warnThreshold: 2, warningMute: 15, requireReason: true,
    disabledCommands: new Set(["ban"])
  });
  await bot.send(bot.makeText(99, "/warn 11"));
  assert.equal(bot.store.warns(chat, 11), 0);
  await bot.send(bot.makeText(99, "/warn 11 Первое предупреждение"));
  assert.equal(bot.actions.filter(call => call.method === "restrictChatMember").length, 0);
  const second = bot.makeText(99, "/warn 11 Второе предупреждение");
  await bot.send(second);
  await bot.send(second);
  const mutes = () => bot.actions.filter(call => call.method === "restrictChatMember");
  assert.equal(bot.store.warns(chat, 11), 2);
  assert.equal(mutes().length, 1);
  assert.ok(mutes()[0].params.until_date - Math.floor(Date.now() / 1000) >= 899);
  await bot.send(bot.makeText(99, "/mute 12 Охлаждение"));
  assert.ok(mutes()[1].params.until_date - Math.floor(Date.now() / 1000) >= 479);
  await bot.send(bot.makeText(99, "/ban 12 Причина"));
  assert.match(bot.last().params.text, /отключена/);
  assert.equal(bot.actions.some(call => call.method === "banChatMember"), false);
});

test("предупреждения истекают и считаются до автомута, а мут принимает часы и дни", async t => {
  const bot = fixture(t, { ...config, warnThreshold: 3, warningDays: 2, warningMute: 75 });
  let now = Date.parse("2026-12-11T08:00:00Z");
  t.mock.method(Date, "now", () => now);
  const mutableUntil = () => bot.actions.filter(({ method }) => method === "restrictChatMember").at(-1)?.params.until_date;
  const command = text => bot.send(bot.makeText(99, text));
  await command("/warn 11 Первая причина");
  assert.match(bot.last().params.text, /До автомута — 2 предупреждения/);
  assert.match(bot.last().params.text, /Ближайшее снятие .*через 2 д\./);
  const firstExpiry = bot.store.warningStatus(chat, 11).nextExpiry;
  assert.equal(firstExpiry, now + 2 * 86400000);
  now += 60 * 60000;
  await command("/warn 11 Вторая причина");
  assert.match(bot.last().params.text, /До автомута — 1 предупреждение/);
  now = firstExpiry;
  await command("/warns 11");
  assert.match(bot.last().params.text, /Активных предупреждений — 1/);
  assert.match(bot.last().params.text, /через 1 ч\./);
  await command("/warn 11 Третья причина");
  assert.equal(mutableUntil(), undefined);
  await command("/warn 11 Четвёртая причина");
  assert.match(bot.last().params.text, /Автомут на 1 ч\. 15 мин\./);
  assert.equal(mutableUntil(), Math.floor(now / 1000) + 75 * 60);
  await command("/unwarn 11");
  assert.match(bot.last().params.text, /Активных предупреждений — 2/);
  assert.match(bot.last().params.text, /До автомута — 1 предупреждение/);
  for (const [duration, minutes] of [["30м", 30], ["2ч30м", 150], ["2 ч", 120], ["1д", 1440], ["15", 15]]) {
    await command(`/mute 12 ${duration} Причина`);
    assert.equal(mutableUntil(), Math.floor(now / 1000) + minutes * 60);
    assert.match(bot.last().params.text, /До \d/);
  }
  const last = mutableUntil();
  await command("/mute 12 8д");
  assert.equal(mutableUntil(), last);
  assert.match(bot.last().params.text, /до 7 дней/);
});

test("миграция сохраняет историю снятий и назначает старым варнам срок от выдачи", t => {
  const folder = mkdtempSync(join(tmpdir(), "inei-warning-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "legacy.sqlite");
  openStore(path).close();
  const base = Date.parse("2026-12-01T10:00:00Z");
  const legacy = new DatabaseSync(path);
  legacy.exec(`DROP INDEX moderation_active_warnings;
    DROP INDEX moderation_actions_recent;
    ALTER TABLE moderation_actions DROP COLUMN mute_until;
    ALTER TABLE moderation_actions DROP COLUMN warning_expires_at;
    ALTER TABLE moderation_actions DROP COLUMN warning_removed_at;
    PRAGMA user_version=8;`);
  const insert = legacy.prepare("INSERT INTO moderation_actions VALUES (?, ?, ?, ?, ?, '', ?)");
  insert.run(chat, 1, 11, 99, "warn", base);
  insert.run(chat, 2, 11, 99, "warn", base + 100);
  insert.run(chat, 3, 11, 99, "unwarn", base + 100);
  insert.run(chat, 4, 12, 99, "warn", base);
  legacy.close();
  const current = openStore(path);
  try {
    assert.deepEqual({ ...current.warningStatus(chat, 11, base + 1000) }, { count: 1, nextExpiry: base + 7 * 86400000 });
    assert.equal(current.warns(chat, 11, base + 7 * 86400000), 0);
    assert.equal(current.warns(chat, 12, base + 1000), 1);
    assert.ok(current.modAction(chat, 3));
  } finally { current.close(); }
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
  assert.equal(bot.last().params.chat_id, 99);
  assert.match(bot.last().params.text, /Активных предупреждений — 1/);
  const topicWarnings = bot.makeText(99, "/warns 11");
  Object.assign(topicWarnings.message, { ephemeral_message_id: 43, message_thread_id: 44 });
  await bot.send(topicWarnings, undefined, true);
  assert.equal(bot.last().params.ephemeral_message_parameters.receiver_user_id, 99);
  assert.equal(bot.last().params.message_thread_id, 44);
  assert.match(bot.last().params.text, /Активных предупреждений — 1/);
  await bot.send(bot.makeText(99, "/unwarn 11"));
  assert.equal(bot.store.warns(chat, 11), 0);
  await bot.send(bot.makeText(99, "/modpoll"));
  assert.match(bot.last().params.text, /нет открытых опросов/);
  await bot.dm(99, "/poll_set Выберем время? | Утром | Вечером");
  const poll = bot.store.pollDraft(99);
  await bot.press(99, `poll_open:${poll.id}`);
  await bot.send(bot.makeText(99, "/modpoll"));
  assert.equal(bot.last().params.reply_markup.inline_keyboard[0][0].url, `https://t.me/FoxTestBot?start=poll_${poll.id}`);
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

test("обычному участнику недоступны все команды модерации, в том числе при ручном доступе к панели", async t => {
  const bot = fixture(t, { ...config, adminIds: new Set([11]) });
  bot.store.recordModAction(chat, 1, 12, 99, "warn", "Сведения журнала");
  for (const command of Object.keys(moderationMenu)) {
    const update = bot.makeText(11, `/${command}@FoxTestBot 12`);
    const start = bot.actions.length;
    await bot.send(update);
    assert.ok(bot.actions.slice(start).every(action => action.method === "getChatMember" &&
      action.params.user_id === 11), command);
    assert.equal(bot.store.modAction(chat, update.message.message_id), undefined, command);
  }
  for (const command of ["warns", "modinfo", "reports"]) {
    const update = bot.makeText(11, command === "reports" ? "/reports" : `/${command} 12`);
    update.message.ephemeral_message_id = 45;
    await bot.send(update, undefined, true);
    const { method, params } = bot.last();
    assert.equal(method, "sendMessage");
    assert.equal(params.ephemeral_message_parameters.receiver_user_id, 11);
    assert.match(params.text, /доступна администраторам/);
    assert.doesNotMatch(params.text, /Сведения журнала|Активных предупреждений/);
  }
  assert.equal(bot.store.warns(chat, 12), 1);
  assert.equal(bot.store.profile(12).grantXp, 0);
});

test("бот повторно проверяет право на санкцию после запроса данных участника", async t => {
  const bot = fixture(t);
  const calls = [];
  let lookedUpTarget = false;
  await handleUpdate(bot.makeText(99, "/ban 12 Причина"), async (method, { user_id: user }) => {
    calls.push(method);
    assert.equal(method, "getChatMember");
    if (user === 12) lookedUpTarget = true;
    return { status: lookedUpTarget ? "member" : "creator", user: { id: user } };
  }, config, bot.store, "FoxTestBot");
  assert.deepEqual(calls, ["getChatMember", "getChatMember", "getChatMember"]);
  assert.equal(bot.store.moderationHistory(chat, 12).totals.bans, 0);
});

test("ответы модерации показывают имя и профиль во всех командах об участнике", async t => {
  const bot = fixture(t);
  const alice = { id: 11, first_name: "Алиса 🐾", last_name: "Фокс <&>", username: "alice_fox" };
  const forest = { id: 12, first_name: "Лес 🌿" };
  bot.members.set(11, { status: "member", user: alice });
  bot.members.set(12, { status: "restricted", is_member: true, user: forest });
  const cases = [
    ["/warn 11", "Предупреждение", 11], ["/warns 11", "Предупреждения", 11],
    ["/unwarn 11", "Предупреждение снято", 11], ["/mute 11 8", "Мут", 11],
    ["/unmute 12", "Мут снят", 12], ["/ban 11", "Блокировка", 11],
    ["/unban 11", "Блокировка снята", 11], ["/kick 11", "Исключение из группы", 11],
    ["/modexempt 12", "Исключение из допуска", 12], ["/modunexempt 12", "Исключение снято", 12],
    ["/xp 11 5 За вклад", "Опыт начислен", 11]
  ];
  for (const [command, title, id] of cases) {
    const privateReply = command.startsWith("/warns ");
    const reason = privateReply || command.startsWith("/xp ") ? "" : `Решение команды по действию «${title}»`;
    const update = bot.makeText(99, reason ? `${command} — ${reason}` : command);
    Object.assign(update.message, { is_topic_message: true, message_thread_id: 17 });
    await bot.send(update);
    const { method, params } = bot.last();
    assert.equal(method, "sendMessage");
    assert.equal(params.chat_id, privateReply ? 99 : chat);
    assert.equal(params.message_thread_id, privateReply ? undefined : 17);
    const [heading, person] = params.entities;
    assert.ok(params.text.slice(heading.offset, heading.offset + heading.length).endsWith(title));
    assert.equal(params.text.slice(person.offset, person.offset + person.length),
      id === 11 ? "Алиса 🐾 Фокс <&> · @alice_fox" : "Лес 🌿");
    assert.equal(person.url, id === 11 ? "https://t.me/alice_fox" : "tg://user?id=12");
    assert.doesNotMatch(params.text, /ID \d+/);
    if (reason) {
      assert.equal(params.text.split("\n").at(-1), `Причина — ${reason}`);
      assert.equal(bot.store.modAction(chat, update.message.message_id).reason, reason);
    } else assert.doesNotMatch(params.text, /\nПричина — /);
  }
  bot.members.set(12, Object.assign(new Error("user not found"), { code: 400 }));
  const reply = bot.makeText(99, "/warns", 12);
  reply.message.reply_to_message.from = forest;
  await bot.send(reply);
  assert.match(bot.last().params.text, /Лес 🌿/);
  assert.equal(bot.last().params.entities[1].url, "tg://user?id=12");
  await bot.send(bot.makeText(99, "/warns 12"));
  assert.match(bot.last().params.text, /ID 12/);
  assert.equal(bot.last().params.entities.length, 1);
});

test("причина может начинаться с числа, а пустая или длинная причина проверяется до санкции", async t => {
  const bot = fixture(t, { ...config, requireReason: true, defaultMute: 8 });
  const now = Date.parse("2026-12-11T08:00:00Z");
  t.mock.method(Date, "now", () => now);
  const mute = bot.makeText(99, "/mute — 3 одинаковых сообщения\nв топике <Тест>", 11);
  await bot.send(mute);
  assert.equal(bot.actions.find(({ method }) => method === "restrictChatMember").params.until_date,
    Math.floor(now / 1000) + 8 * 60);
  assert.equal(bot.store.modAction(chat, mute.message.message_id).reason, "3 одинаковых сообщения в топике <Тест>");
  assert.match(bot.last().params.text, /Причина — 3 одинаковых сообщения в топике <Тест>/);
  for (const [reason, reply] of [["—", /Добавь причину/], ["x".repeat(501), /500 символов/]]) {
    const update = bot.makeText(99, `/ban 11 ${reason}`);
    await bot.send(update);
    assert.match(bot.last().params.text, reply);
    assert.equal(bot.store.modAction(chat, update.message.message_id), undefined);
  }
  assert.equal(bot.actions.some(({ method }) => method === "banChatMember"), false);
});

test("сводка показывает последние пять действий и доступна только вызвавшему администратору", async t => {
  const bot = fixture(t);
  const now = Date.parse("2026-12-11T08:00:00Z");
  const day = 86400000;
  t.mock.method(Date, "now", () => now);
  bot.members.set(11, { status: "member", user: { id: 11, first_name: "Лес 🌿", username: "green_forest" } });
  bot.members.set(99, { status: "creator", user: { id: 99, first_name: "Алиса 🐾", username: "alice_fox" } });
  bot.members.set(90, { status: "administrator", user: { id: 90, first_name: "Саша" } });
  const actions = [
    ["warn", "Старый варн", now - 8 * day],
    ["kick", "Старый кик", now - 7 * day],
    ["warn", "Первый активный варн", now - 24000],
    ["warn", "Повторный спам", now - 18000, Math.floor(now / 1000) + 3600],
    ["ban", "Нарушение правил", now - 12000],
    ["kick", "Повторное нарушение", now - 6000],
    ["unban", "Жалоба пересмотрена", now - 1000]
  ];
  actions.forEach(([action, reason, time, muteUntil], index) =>
    bot.store.recordModAction(chat, index + 1, 11, index % 2 ? 90 : 99, action, reason, time, time + 7 * day, muteUntil));
  bot.store.recordModAction(-100888, 1, 11, 99, "ban", "Другая группа", now);
  const topic = bot.makeText(99, "/modinfo", 11);
  Object.assign(topic.message, { ephemeral_message_id: 56, message_thread_id: 17 });
  await bot.send(topic, undefined, true);
  const messages = () => bot.actions.filter(call => call.method === "sendMessage");
  assert.equal(messages().length, 1);
  const result = messages().at(-1).params;
  assert.equal(result.chat_id, chat);
  assert.equal(result.message_thread_id, 17);
  assert.deepEqual(result.ephemeral_message_parameters, { receiver_user_id: 99 });
  assert.deepEqual(result.reply_parameters, { ephemeral_message_id: 56 });
  assert.match(result.text, /Лес 🌿 · @green_forest/);
  assert.match(result.text, /2 активных, 3 выдано/);
  assert.match(result.text, /Баны — 1 · кики — 2 · муты — 1/);
  assert.match(result.text, /Предупреждение и автомут/);
  assert.match(result.text, /Модератор — Саша\nПричина — Повторный спам/);
  const reasons = [...result.text.matchAll(/^Причина — (.+)$/gm)].map(([, reason]) => reason);
  assert.deepEqual(reasons, ["Жалоба пересмотрена", "Повторное нарушение", "Нарушение правил", "Повторный спам", "Первый активный варн"]);
  const link = result.entities.find(entity => entity.url === "https://t.me/alice_fox");
  assert.equal(result.text.slice(link.offset, link.offset + link.length), "Алиса 🐾 · @alice_fox");
  assert.doesNotMatch(result.text, /Старый|Другая группа/);

  await bot.send(bot.makeText(99, "/modinfo 11"));
  assert.equal(bot.last().params.chat_id, 99);
  assert.match(bot.last().params.text, /Сводка модерации/);
  await bot.dm(99, "/modinfo 11");
  assert.match(bot.last().params.text, /Сводка модерации/);
  await bot.dm(12, "/modinfo 11");
  assert.doesNotMatch(bot.last().params.text, /Повторный спам|Сводка модерации/);
  const ordinaryMember = bot.makeText(12, "/modinfo 11");
  Object.assign(ordinaryMember.message, { ephemeral_message_id: 57, message_thread_id: 17 });
  await bot.send(ordinaryMember, undefined, true);
  assert.equal(bot.last().params.ephemeral_message_parameters.receiver_user_id, 12);
  assert.doesNotMatch(bot.last().params.text, /Повторный спам|Сводка модерации/);
  bot.denyInviteDm();
  await bot.send(bot.makeText(99, "/modinfo 11"));
  assert.equal(bot.last().params.chat_id, chat);
  assert.doesNotMatch(bot.last().params.text, /Повторный спам|Сводка модерации/);
  bot.denyInviteDm(false);
  bot.members.set(99, { status: "member", user: { id: 99 } });
  await bot.dm(99, "/modinfo 11");
  assert.doesNotMatch(bot.last().params.text, /Повторный спам|Сводка модерации/);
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
