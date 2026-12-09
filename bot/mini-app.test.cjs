"use strict";

const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { miniAppHandler } = require("./mini-app.cjs");
const { openStore } = require("./store.cjs");
const { handleUpdate, readConfig } = require("./bot.cjs");

const config = readConfig({
  TELEGRAM_BOT_TOKEN: "123:test",
  TELEGRAM_WEB_APP_URL: "https://example.github.io/fox/",
  TELEGRAM_API_PORT: "8787"
});
const origin = "https://example.github.io";
const route = "/api/v1/bookmarks";
const article = "a-pause";

function initData(id, authDate = Math.floor(Date.now() / 1000)) {
  const data = new URLSearchParams({
    auth_date: String(authDate), query_id: "test",
    user: JSON.stringify({ id, first_name: "Тест" }), signature: "example-signature"
  });
  data.sort();
  const check = [...data].map(entry => entry.join("=")).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(config.token).digest();
  data.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return data.toString();
}

function request(handler, method, url, headers) {
  const result = {};
  handler({ method, url, headers }, {
    writeHead(code, headers) { Object.assign(result, { code, headers }); },
    end(body) { result.body = body && JSON.parse(body); }
  });
  return result;
}

test("Mini App и команда /saved используют общие закладки, изолированные по аккаунтам", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const handler = miniAppHandler(config, store);
  const user = id => ({ origin, authorization: `tma ${initData(id)}` });
  const preflight = request(handler, "OPTIONS", `${route}/${article}`, { origin });
  assert.equal(preflight.code, 204);
  assert.equal(preflight.headers["Access-Control-Allow-Origin"], origin);
  assert.equal(preflight.headers["Access-Control-Allow-Headers"], "Authorization");
  const add = () => request(handler, "PUT", `${route}/${article}`, user(11));
  assert.deepEqual(add().body, { saves: [article] });
  assert.deepEqual(add().body, { saves: [article] });
  assert.deepEqual(request(handler, "GET", route, user(22)).body, { saves: [] });

  let botReply;
  const message = { date: 1, message_id: 12, text: "/saved", from: { id: 11 }, chat: { id: 11, type: "private" } };
  await handleUpdate({ message }, async (method, payload) => { botReply = payload; }, config, store, "FoxBot");
  assert.equal(botReply.reply_markup.inline_keyboard[0][0].callback_data, `article:${article}`);
  await handleUpdate({ callback_query: { id: "test", from: message.from, message, data: `unsave:${article}` } },
    async () => {}, config, store, "FoxBot");
  assert.deepEqual(request(handler, "GET", route, user(11)).body, { saves: [] });
  add();
  assert.deepEqual(request(handler, "DELETE", `${route}/${article}`, user(11)).body, { saves: [] });
});

test("API проверяет origin, подпись, срок сессии и идентификатор материала", t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const handler = miniAppHandler(config, store);
  const headers = { origin, authorization: `tma ${initData(11)}` };
  const denied = request(handler, "PUT", `${route}/${article}`, { ...headers, origin: "https://another.example" });
  assert.equal(denied.code, 403);
  assert.equal(denied.headers["Access-Control-Allow-Origin"], undefined);
  assert.equal(request(handler, "PUT", `${route}/${article}`, { origin }).code, 401);

  for (const raw of [
    initData(11, Math.floor(Date.now() / 1000) - 3700),
    initData(11).replace("%3A11%2C", "%3A22%2C"),
    `${initData(11)}&auth_date=1`
  ]) {
    assert.equal(request(handler, "PUT", `${route}/${article}`, { origin, authorization: `tma ${raw}` }).code, 401);
  }
  assert.equal(request(handler, "PUT", `${route}/does-not-exist`, headers).code, 404);
  assert.equal(request(handler, "POST", route, headers).code, 405);
  assert.equal(request(handler, "PUT", `${route}/${article}`, { ...headers, "content-length": "1" }).code, 400);
  assert.deepEqual(store.bookmarks(11), []);
  assert.deepEqual(store.bookmarks(22), []);
});

test("клиент Mini App отправляет сессию только на настроенный HTTPS-адрес", async () => {
  const requests = [];
  const context = vm.createContext({
    foxConfig: { apiOrigin: "https://api.example.invalid" },
    location: { protocol: "https:" },
    window: { Telegram: { WebApp: { initData: "signed-session", ready() {} } } },
    URL, AbortSignal,
    fetch: async (url, options) => {
      requests.push({ url: url.href, options });
      return Response.json({ saves: [article] });
    }
  });
  vm.runInContext(readFileSync(join(__dirname, "../docs/telegram.js"), "utf8"), context);
  const client = await vm.runInContext("createBookmarkClient()", context);
  assert.deepEqual(await client("PUT", article), [article]);
  assert.equal(requests[0].url, `https://api.example.invalid${route}/${article}`);
  assert.equal(requests[0].options.headers.Authorization, "tma signed-session");
  assert.equal(requests[0].options.redirect, "error");
  context.location.protocol = "file:";
  assert.equal(await vm.runInContext("createBookmarkClient()", context), null);
  assert.equal(requests.length, 1);
});
