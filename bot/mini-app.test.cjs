"use strict";

const assert = require("node:assert/strict");
const { createHmac, generateKeyPairSync } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { miniAppHandler } = require("./mini-app.cjs");
const { openStore } = require("./store.cjs");
const { handleUpdate, readConfig } = require("./bot.cjs");
const { launchUrl } = require("./public-proxy.cjs");

const config = readConfig({
  TELEGRAM_BOT_TOKEN: "123:test",
  TELEGRAM_WEB_APP_URL: "https://example.github.io/fox/",
  TELEGRAM_API_PORT: "8787"
});
const origin = "https://example.github.io";
const route = "/api/v1/bookmarks";
const article = "a-pause";

function initData(id, authDate = Math.floor(Date.now() / 1000), account = {}) {
  const data = new URLSearchParams({
    auth_date: String(authDate), query_id: "test",
    user: JSON.stringify({ id, first_name: "Тест", ...account }), signature: "example-signature"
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

test("профиль показывает только подтверждённое имя, ник и допустимую аватарку", t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const handler = miniAppHandler(config, store);
  const getProfile = account => request(handler, "GET", "/api/v1/profile", {
    origin, authorization: `tma ${initData(11, undefined, account)}`
  });
  const avatarUrl = "https://t.me/i/userpic/320/sample.jpg";
  assert.deepEqual(getProfile({
    first_name: "  Алиса  ", last_name: "Лесная", username: "alice_fox", photo_url: avatarUrl, language_code: "ru"
  }).body.identity, { displayName: "Алиса Лесная", username: "alice_fox", avatarUrl });
  assert.deepEqual(getProfile({}).body.identity, { displayName: "Тест", username: "", avatarUrl: "" });
  for (const avatar of ["https://t.me.fake.test/i/userpic/320/sample.jpg", "https://t.me/joinchat/test", "http://t.me/i/userpic/320/sample.jpg"]) {
    assert.equal(getProfile({ photo_url: avatar }).body.identity.avatarUrl, "");
  }
  const forged = initData(11, undefined, { username: "alice_fox" }).replace("alice_fox", "other_fox");
  assert.equal(request(handler, "GET", "/api/v1/profile", { origin, authorization: `tma ${forged}` }).code, 401);
});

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
  assert.equal(request(handler, "GET", "/api/v1/profile", user(11)).body.profile.bookmarks, 1);
  assert.equal(request(handler, "GET", "/api/v1/profile", user(22)).body.profile.bookmarks, 0);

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
  const health = request(handler, "GET", "/healthz", {});
  assert.equal(health.code, 200);
  assert.deepEqual(health.body, { ok: true });
  assert.equal(request(handler, "HEAD", "/healthz", {}).body, undefined);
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
    URL, URLSearchParams, AbortSignal,
    fetch: async (url, options) => {
      requests.push({ url: url.href, options });
      if (url.pathname === "/api/v1/profile") {
        return Response.json({ profile: { steps: 2, polls: 1, meetings: 0, bookmarks: 1 } });
      }
      return Response.json({ saves: [article] });
    }
  });
  vm.runInContext(readFileSync(join(__dirname, "../docs/telegram.js"), "utf8"), context);
  const client = await vm.runInContext("createBookmarkClient()", context);
  assert.deepEqual(await client.bookmarks("PUT", article), [article]);
  assert.equal(requests[0].url, `https://api.example.invalid${route}/${article}`);
  assert.equal(requests[0].options.headers.Authorization, "tma signed-session");
  assert.equal(requests[0].options.redirect, "error");
  assert.equal((await client.profile()).polls, 1);
  assert.equal(requests[1].url, "https://api.example.invalid/api/v1/profile");
  context.location.protocol = "file:";
  assert.equal(await vm.runInContext("createBookmarkClient()", context), null);
  assert.equal(requests.length, 2);
});

test("Mini App принимает подписанный адрес своего пользователя и отклоняет подмену до запроса", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signedConfig = { ...config, publicProxy: { ip: "198.51.100.42", launchKey: privateKey } };
  const url = new URL(launchUrl(signedConfig, 11));
  assert.equal(url.origin, origin);
  assert.equal(url.search, "");
  const script = readFileSync(join(__dirname, "../docs/telegram.js"), "utf8");
  const sent = [];
  function client(hash, user) {
    const sdk = { initData: initData(user), ready() {} };
    const scope = vm.createContext({
      foxConfig: { apiOrigin: "", launchPublicKey: publicKey.export({ format: "jwk" }).x },
      location: { protocol: "https:", hash },
      window: { Telegram: { WebApp: sdk } },
      URL, URLSearchParams, AbortSignal, atob, TextDecoder, crypto: globalThis.crypto,
      fetch: async (target, options) => {
        sent.push(target.href);
        assert.ok(options.headers["X-Fox-Launch"]);
        return Response.json({ saves: [article] });
      }
    });
    vm.runInContext(script, scope);
    return vm.runInContext("createBookmarkClient()", scope);
  }
  assert.deepEqual(await (await client(`${url.hash}&tgWebAppData=example`, 11)).bookmarks(), [article]);
  assert.deepEqual(sent, ["https://198.51.100.42/api/v1/bookmarks"]);
  await assert.rejects(client(url.hash, 22), /недействительна/);
  const [ticket, signature] = url.hash.split(".");
  const replacement = signature[0] === "A" ? "B" : "A";
  await assert.rejects(client(`${ticket}.${replacement}${signature.slice(1)}`, 11), /недействительна/);
  const expired = new URL(launchUrl(signedConfig, 11, 1));
  await assert.rejects(client(expired.hash, 11), /устарела/);
  assert.equal(sent.length, 1);
});

test("публичный API требует обе подписи и ограничивает частоту запросов", t => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const signedConfig = { ...config, publicProxy: { ip: "198.51.100.42", launchKey: privateKey } };
  const store = openStore(":memory:");
  t.after(() => store.close());
  const handler = miniAppHandler(signedConfig, store);
  const ticket = new URLSearchParams(new URL(launchUrl(signedConfig, 11)).hash.slice(1)).get("foxEndpoint");
  const headers = { origin, authorization: `tma ${initData(11)}`, "x-fox-client-ip": "198.51.100.5" };
  const authenticated = { ...headers, "x-fox-launch": ticket };
  assert.equal(request(handler, "GET", "/api/v1/profile", headers).code, 401);
  const preflight = request(handler, "OPTIONS", "/api/v1/profile", { origin });
  assert.match(preflight.headers["Access-Control-Allow-Headers"], /X-Fox-Launch/);
  assert.equal(request(handler, "GET", "/api/v1/profile", authenticated).code, 200);
  assert.equal(request(handler, "PUT", `${route}/${article}`, {
    ...authenticated, authorization: `tma ${initData(22)}`
  }).code, 401);
  for (let i = 1; i < 60; i++) assert.equal(request(handler, "GET", "/api/v1/profile", authenticated).code, 200);
  const limited = request(handler, "GET", "/api/v1/profile", authenticated);
  assert.equal(limited.code, 429);
  assert.equal(limited.headers["Retry-After"], "60");
});
