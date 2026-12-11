"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { handleUpdate, runBot, readConfig } = require("./bot.cjs");
const { botCommands, parseEvent } = require("./guide.cjs");
const { openStore } = require("./store.cjs");

const config = readConfig({
  TELEGRAM_BOT_TOKEN: "123:test",
  TELEGRAM_ADMIN_IDS: "99",
  TELEGRAM_WEB_APP_URL: "https://example.invalid/",
  TELEGRAM_RULES_URL: "https://t.me/example/1",
  TELEGRAM_CHAT_URL: "https://t.me/example"
});

function fixture(testContext) {
  const folder = mkdtempSync(join(tmpdir(), "fox-guide-"));
  const filename = join(folder, "fox.sqlite");
  let store = openStore(filename);
  let id = 100;
  testContext.after(() => {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  function makeUpdate(user, text, data, type = "private") {
    const updateId = id++;
    const message = { date: 1, message_id: updateId, from: { id: user }, chat: { type, id: user }, text };
    return data
      ? { update_id: updateId, callback_query: { id: String(updateId), message, from: { id: user }, data } }
      : { update_id: updateId, message };
  }
  async function send(update) {
    const calls = [];
    await handleUpdate(update, async (method, params) => { calls.push([method, params]); }, config, store, "FoxTestBot");
    if (!calls.length) return undefined;
    if (update.callback_query) assert.equal(calls[0][0], "answerCallbackQuery");
    assert.equal(calls.at(-1)[0], update.callback_query ? "editMessageText" : "sendMessage");
    const reply = calls.at(-1)[1];
    return { ...reply, buttons: reply.reply_markup.inline_keyboard.flat() };
  }
  return {
    makeUpdate, send, get store() { return store; },
    text: (user, text) => send(makeUpdate(user, text)),
    press: (user, data) => send(makeUpdate(user, undefined, data)),
    restart() {
      store.close();
      store = openStore(filename);
    }
  };
}

function futureEvent() {
  const iso = new Date(Date.now() + 7 * 86400000).toISOString();
  return `Вечер знакомств\n${iso.slice(0, 10).split("-").reverse().join(".")} 19:00 +05:00\nВстречаемся в голосовом чате.\nhttps://example.invalid/meeting`;
}

test("ссылки сайта открывают нужный экран в чате с Лисом", async t => {
  const bot = fixture(t);
  for (const [payload, expected] of [
    ["onboarding", /Первые шаги · 0 из 3/],
    ["sections", /зачем ты сегодня заглянул/],
    ["events", /Ближайшие встречи/],
    ["my_events", /Твои записи/],
    ["saved", /нет закладок/],
    ["suggest", /Предложения команде/],
    ["question", /Вопрос дня/],
    ["material_a-pause", /Когда хочется взять паузу/]
  ]) {
    assert.match((await bot.text(11, `/start@FoxTestBot ${payload}`)).text, expected);
  }
  const article = await bot.text(11, "/start material_a-pause");
  assert.equal(article.buttons[0].callback_data, "save:a-pause");
  assert.equal(article.buttons.find(button => button.text === "Читать полную статью").url,
    "https://t.me/FoxTestBot?startapp=article_a-pause");
  assert.equal(bot.store.bookmarks(11).length, 0);
  assert.match((await bot.text(99, "/start admin")).text, /Привет/);
});

test("прогресс и закладки сохраняются после перезапуска и принадлежат участнику", async t => {
  const bot = fixture(t);
  const start = await bot.text(11, "/start@FoxTestBot");
  assert.match(start.text, /Привет/);
  assert.equal(start.buttons.some(button => button.web_app), true);
  assert.equal(start.buttons.some(button => button.callback_data === "admin"), false);
  assert.equal(await bot.send(bot.makeUpdate(11, "/start", undefined, "group")), undefined);
  assert.equal(await bot.text(11, "/start@DifferentBot"), undefined);
  assert.equal((await bot.press(11, "step:rules")).buttons[0].url, config.rulesUrl);
  for (const step of ["rules", "pick", "say_hi", "rules"]) await bot.press(11, `step_done:${step}`);
  assert.match((await bot.press(11, "save:a-pause")).text, /Сохранил!.*Моих закладках.*\/saved/);
  assert.doesNotMatch((await bot.press(11, "save:a-pause")).text, /Сохранил!/);
  bot.restart();
  assert.match((await bot.text(11, "/onboarding")).text, /3 из 3/);
  assert.match((await bot.text(12, "/onboarding")).text, /0 из 3/);
  assert.equal((await bot.text(11, "/saved")).buttons[0].callback_data, "article:a-pause");
  assert.match((await bot.text(12, "/saved")).text, /нет закладок/);
  await bot.press(11, "unsave:a-pause");
  assert.match((await bot.text(11, "/saved")).text, /нет закладок/);
  const question = await bot.text(11, "/question");
  assert.ok(question.text.includes(question.buttons[0].copy_text.text));
});

test("команда создаёт встречу, участники записываются, повтор и отмена согласованы", async t => {
  const bot = fixture(t);
  assert.match((await bot.text(11, "/admin")).text, /доступна команде/);
  assert.match((await bot.press(11, "event_begin")).text, /доступна команде/);
  assert.match((await bot.text(99, "/admin")).text, /Панель команды/);
  assert.match((await bot.press(99, "event_begin")).text, /\d{2}\.\d{2}\.\d{4} \d{2}:\d{2} \+05:00/);
  assert.match((await bot.text(99, "Просто текст")).text, /Нужны название/);
  const creation = bot.makeUpdate(99, futureEvent());
  const created = await bot.send(creation);
  assert.match(created.text, /Вечер знакомств/);
  assert.match((await bot.send(creation)).text, /Вечер знакомств/);
  assert.equal(bot.store.events(0, 8).length, 1);
  const event = bot.store.events(0, 8)[0].id;
  const before = await bot.press(11, `event:${event}`);
  assert.equal(before.buttons.some(button => button.url), false);
  assert.match((await bot.press(11, `event_join:${event}`)).text, /Увидимся!/);
  const joined = await bot.press(11, `event_join:${event}`);
  assert.match(joined.text, /Ты записан\. Записалось: 1/);
  assert.doesNotMatch(joined.text, /Увидимся!/);
  assert.ok(joined.buttons.some(button => button.url === "https://example.invalid/meeting"));
  await bot.press(12, `event_join:${event}`);
  await bot.press(12, `event_leave:${event}`);
  bot.restart();
  assert.equal((await bot.text(11, "/my_events")).buttons[0].callback_data, `event:${event}`);
  assert.match((await bot.text(12, "/my_events")).text, /записей пока нет/);
  assert.match((await bot.press(11, `event_cancel:${event}`)).text, /доступна команде/);
  assert.match((await bot.press(99, `event_confirm_cancel:${event}`)).text, /Отменить встречу/);
  assert.match((await bot.press(99, `event_cancel:${event}`)).text, /Встреча отменена/);
  assert.match((await bot.text(11, "/my_events")).buttons[0].text, /^Отменена/);
  assert.doesNotMatch((await bot.press(12, `event_join:${event}`)).text, /Ты записан|Увидимся!/);
  assert.equal(bot.store.getEvent(event, 12).joined, 0);
  assert.match((await bot.text(11, "/events")).text, /встреч пока нет/);
});

test("предложение переживает перезапуск, доступно автору и команде и удаляется с профилем", async t => {
  const bot = fixture(t);
  await bot.press(11, "suggest_begin");
  await bot.text(11, "/cancel");
  assert.equal(await bot.text(11, "Это я не отправлял"), undefined);
  await bot.press(11, "suggest_begin");
  bot.restart();
  const proposal = bot.makeUpdate(11, "Давайте сделаем вечер знакомств по субботам.");
  assert.match((await bot.send(proposal)).text, /На рассмотрении/);
  assert.match((await bot.send(proposal)).text, /На рассмотрении/);
  assert.equal(bot.store.mySuggestions(11, 0, 6).length, 1);
  const item = bot.store.mySuggestions(11, 0, 6)[0].id;
  assert.match((await bot.press(12, `suggestion:${item}`)).text, /не найдено/);
  assert.match((await bot.press(12, `review:${item}`)).text, /доступна команде/);
  assert.match((await bot.press(99, "inbox")).buttons[0].text, /На рассмотрении/);
  assert.match((await bot.press(99, `review_done:${item}`)).text, /Рассмотрено/);
  assert.match((await bot.press(11, `suggestion:${item}`)).text, /Рассмотрено/);
  assert.match((await bot.press(99, "stats")).text, /рассмотрено: 1/);
  await bot.press(11, "save:a-pause");
  await bot.press(11, "step_done:rules");
  await bot.press(11, "privacy_confirm");
  assert.equal(bot.store.bookmarks(11).length, 1);
  assert.match((await bot.press(11, "privacy_delete")).text, /удалены/);
  assert.equal(bot.store.getSuggestion(item), undefined);
  assert.equal(bot.store.bookmarks(11).length, 0);
  assert.equal(bot.store.completed(11).length, 0);
});

test("polling регистрирует меню и повторяет только неподтверждённое обновление", async t => {
  const bot = fixture(t);
  const stop = new AbortController();
  const starts = bot.makeUpdate(11, "/start");
  const question = bot.makeUpdate(11, "/question");
  const calls = [];
  let count = 0;
  const api = async (method, args) => {
    calls.push([method, args]);
    if (method === "getMe") return { username: "FoxTestBot" };
    if (method === "setMyCommands") return true;
    if (method === "getUpdates") {
      count++;
      if (count === 1) return [starts, question];
      if (count === 2) return [question];
      stop.abort();
      return [];
    }
    if (args.text.includes("Вопрос дня") && count === 1) {
      throw Object.assign(new Error(), { code: 429, retryAfter: 0.001 });
    }
    return { message_id: 1 };
  };
  const silent = { info() {}, warn() {} };
  await runBot(api, config, bot.store, stop.signal, silent);
  assert.deepEqual(calls.filter(([method]) => method === "getUpdates").map(([, { offset, timeout }]) => [offset, timeout]),
    [[undefined, 1], [question.update_id, 25], [question.update_id + 1, 25]]);
  const registrations = calls.filter(([method]) => method === "setMyCommands");
  assert.equal(registrations.length, 1);
  assert.deepEqual(registrations[0][1], { commands: botCommands, scope: { type: "all_private_chats" } });
  await assert.rejects(runBot(async () => { throw Object.assign(new Error(), { code: 409 }); },
    config, bot.store, new AbortController().signal, silent), /конфликте/);
});

test("настройки и ввод проверяют идентификаторы, даты и HTTPS", () => {
  assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_ADMIN_IDS: "1e2" }), /ADMIN_IDS/);
  assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_ADMIN_CHANNEL: "https://t.me/channel" }), /ADMIN_CHANNEL/);
  assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_MESSAGE_XP: "50" }), /MESSAGE_XP/);
  assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_GATE_MODE: "on" }), /ID группы/);
  assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_COMMAND_MENU: '[{"command":"unknown","description":"?"}]' }), /COMMAND_MENU/);
  assert.deepEqual(readConfig({ TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_COMMAND_MENU: "[]" }).commandMenu, []);
  assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_WEB_APP_URL: "file:///tmp/index.html" }), /HTTPS/);
  assert.throws(() => readConfig({ TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_TIME_ZONE: "No/Such" }), /часовой пояс/);
  assert.match(parseEvent("Встреча\n31.02.2099 19:00 +05:00\nОписание").error, /Проверь/);
  assert.match(parseEvent("Встреча\n01.01.2000 19:00 +05:00\nОписание").error, /в будущем/);
  assert.match(parseEvent(futureEvent().replace("https:", "http:")).error, /HTTPS/);
  assert.equal(parseEvent(futureEvent()).title, "Вечер знакомств");
});
