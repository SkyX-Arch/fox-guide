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
const { directLaunchUrl, launchUrl } = require("./public-proxy.cjs");
const { mascotKey } = require("./mascot.cjs");
const { communityDay, welcomeSuggestion } = require("../docs/content.js");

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
  const pending = handler({ method, url, headers }, {
    writeHead(code, headers) { Object.assign(result, { code, headers }); },
    end(body) { result.body = Buffer.isBuffer(body) ? body : body && JSON.parse(body); }
  });
  return pending?.then ? pending.then(() => result) : result;
}

test("Иней предлагает один открытый опрос, свежий материал или ближайшую встречу", () => {
  const now = Date.parse("2026-12-11T08:00:00Z");
  const poll = { state: "active", title: "Опрос", choice: null };
  const upcomingEvent = { id: 1, title: "Встреча", startsAt: now + 5000 };
  const article = (id, time) => ({ id, title: id, source: `articles/${id}.md`, publishedAt: time });
  const catalog = [
    article("старый", "2026-11-15T08:00:00Z"), article("свежий", "2026-12-01T08:00:00Z"),
    article("самый свежий", "2026-12-10T08:00:00Z"), article("будущий", "2026-12-12T08:00:00Z")
  ];
  assert.deepEqual(welcomeSuggestion({ now, poll, catalog, upcomingEvent }), { kind: "poll", title: "Опрос" });
  assert.deepEqual(welcomeSuggestion({ now, poll: { ...poll, choice: 0 }, catalog, upcomingEvent }),
    { kind: "article", id: "самый свежий", title: "самый свежий" });
  assert.deepEqual(welcomeSuggestion({ now, poll: { ...poll, state: "closed" }, catalog: [catalog[0]], upcomingEvent }),
    { kind: "event", id: 1, title: "Встреча" });
  assert.equal(welcomeSuggestion({ now, catalog: [catalog[0]], upcomingEvent: { ...upcomingEvent, startsAt: now } }), null);
});

test("Mini App получает ближайшую встречу без ссылки и открывает её через бота", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const now = Date.now();
  const create = (title, startsAt) => store.createEvent(99, title, {
    title, startsAt, description: "Описание", url: "https://meeting.example.test/private"
  });
  const past = create("Прошедшая", now - 60000);
  create("Поздняя", now + 120000);
  store.cancelEvent(create("Отменённая", now + 30000));
  const startsAt = now + 60000;
  const id = create("Ближайшая", startsAt);
  const handler = miniAppHandler(config, store);
  const result = request(handler, "GET", "/api/v1/profile", { origin, authorization: `tma ${initData(11)}` });
  assert.deepEqual(result.body.upcomingEvent, { id, title: "Ближайшая", startsAt });
  let response;
  const open = event => handleUpdate({
    message: { text: `/start event_${event}`, chat: { type: "private", id: 11 }, from: { id: 11 } } },
    async (method, params) => { assert.equal(method, "sendMessage"); response = params; }, config, store, "foxguide_bot");
  await open(id);
  assert.match(response.text, /^Ближайшая\n/);
  assert.equal(response.reply_markup.inline_keyboard[0][0].callback_data, `event_join:${id}`);
  await open(past);
  assert.match(response.text, /^Ближайшие встречи/);
});

test("профиль показывает только подтверждённое имя, ник и допустимую аватарку", t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const handler = miniAppHandler(config, store);
  store.recordMascotActivity(mascotKey(config, 11), communityDay(new Date(), config.timeZone), 100);
  const getProfile = account => request(handler, "GET", "/api/v1/profile", {
    origin, authorization: `tma ${initData(11, undefined, account)}`
  });
  const avatarUrl = "https://t.me/i/userpic/320/sample.jpg";
  assert.deepEqual(getProfile({
    first_name: "  Алиса  ", last_name: "Лесная", username: "alice_fox", photo_url: avatarUrl, language_code: "ru"
  }).body.identity, { displayName: "Алиса Лесная", username: "alice_fox", avatarUrl });
  assert.deepEqual(getProfile({}).body.identity, { displayName: "Тест", username: "", avatarUrl: "" });
  assert.deepEqual(getProfile({}).body.mascot, { messages: 1 });
  assert.deepEqual(request(handler, "GET", "/api/v1/profile", {
    origin, authorization: `tma ${initData(12)}`
  }).body.mascot, { messages: 0 });
  for (const avatar of ["https://t.me.fake.test/i/userpic/320/sample.jpg", "https://t.me/joinchat/test", "http://t.me/i/userpic/320/sample.jpg"]) {
    assert.equal(getProfile({ photo_url: avatar }).body.identity.avatarUrl, "");
  }
  const forged = initData(11, undefined, { username: "alice_fox" }).replace("alice_fox", "other_fox");
  assert.equal(request(handler, "GET", "/api/v1/profile", { origin, authorization: `tma ${forged}` }).code, 401);
});

test("резервная загрузка фото отправляет JPEG только владельцу подтверждённой сессии", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const { privateKey } = generateKeyPairSync("ed25519");
  const signedConfig = { ...config, publicProxy: { ip: "192.0.2.1", launchKey: privateKey } };
  const ticket = id => new URLSearchParams(new URL(launchUrl(signedConfig, id)).hash.slice(1)).get("foxEndpoint");
  const api = t.mock.fn(async (method, params) => {
    if (method === "getUserProfilePhotos") {
      assert.equal(params.user_id, 11);
      return { photos: [[{ file_id: "avatar", width: 160 }]] };
    }
    assert.deepEqual(params, { file_id: "avatar" });
    return { file_path: "photos/file_1.jpg" };
  });
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const download = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.telegram.org/file/bot123:test/photos/file_1.jpg");
    assert.equal(options.redirect, "error");
    return new Response(bytes);
  });
  const handler = miniAppHandler(signedConfig, store, api);
  const url = "/api/v1/profile/photo";
  const headers = { origin, authorization: `tma ${initData(11)}` };
  for (const proof of [undefined, ticket(22)]) {
    assert.equal(request(handler, "GET", url, { ...headers, "x-fox-launch": proof }).code, 401);
  }
  assert.equal(api.mock.callCount(), 0);
  const confirmed = { ...headers, "x-fox-launch": ticket(11) };
  const response = await request(handler, "GET", url, confirmed);
  assert.equal(response.code, 200);
  assert.equal(response.headers["Content-Type"], "image/jpeg");
  assert.equal(response.headers["Cache-Control"], "no-store");
  assert.deepEqual(response.body, bytes);
  api.mock.mockImplementation(async () => ({ photos: [] }));
  assert.equal((await request(handler, "GET", url, confirmed)).code, 204);
  assert.equal(download.mock.callCount(), 1);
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

test("Mini App и Telegram делят голоса, после закрытия доступны только общие итоги", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const { privateKey } = generateKeyPairSync("ed25519");
  const signedConfig = { ...config, publicProxy: { ip: "192.0.2.1", launchKey: privateKey } };
  const handler = miniAppHandler(signedConfig, store);
  const headers = id => ({ origin, authorization: `tma ${initData(id)}`,
    "x-fox-launch": new URLSearchParams(new URL(launchUrl(signedConfig, id)).hash.slice(1)).get("foxEndpoint") });
  const url = "/api/v1/polls";
  assert.equal(request(handler, "GET", url, { origin }).code, 401);
  assert.deepEqual(request(handler, "GET", url, headers(11)).body, { poll: null });
  store.savePollDraft(99, 1, "<Проверка>", ["Один", "Два"]);
  const { id } = store.pollDraft(99);
  const vote = (user, choice, credentials = headers(user)) => request(handler, "PUT", `${url}/${id}/vote/${choice}`, credentials);
  assert.equal(vote(11, 0).code, 404);
  assert.ok(store.openPoll(99, id));
  assert.equal(vote(11, 0, { ...headers(12), authorization: headers(11).authorization }).code, 401);
  assert.equal(vote(11, 5).code, 422);
  assert.equal(store.profile(11).polls, 0);
  const before = request(handler, "GET", url, headers(11)).body.poll;
  assert.equal(before.title, "<Проверка>");
  assert.equal(before.votes, null);
  const result = vote(11, 0);
  assert.equal(result.code, 200);
  assert.equal(result.body.poll.choice, 0);
  assert.deepEqual(result.body.poll.votes, [1, 0]);
  assert.equal(request(handler, "GET", url, headers(12)).body.poll.votes, null);
  const message = { date: 1, message_id: 12, chat: { id: 11, type: "private" } };
  await handleUpdate({ callback_query: { id: "cta", data: `vote:${id}:1`, from: { id: 11 }, message } },
    async () => {}, signedConfig, store, "FoxBot");
  assert.deepEqual(request(handler, "GET", url, headers(11)).body.poll.votes, [0, 1]);
  assert.equal(vote(11, 0).body.poll.choice, 0);
  assert.equal(store.profile(11).polls, 1);
  assert.ok(store.closePoll(id));
  const ended = vote(11, 1);
  assert.equal(ended.code, 409);
  assert.equal(ended.body.poll.choice, null);
  assert.deepEqual(ended.body.poll.votes, [1, 0]);
  assert.equal(store.profile(11).polls, 1);
  store.deleteUser(11);
  assert.equal(store.profile(11).polls, 0);
  assert.deepEqual(request(handler, "GET", url, headers(12)).body.poll.votes, [1, 0]);
});

test("API проверяет origin, подпись, срок сессии и идентификатор материала", t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const handler = miniAppHandler(config, store);
  const articleLookup = t.mock.method(store, "isPublishedArticle");
  assert.equal(request(handler, "PUT", `${route}/unlisted-article`, { origin }).code, 401);
  assert.equal(articleLookup.mock.callCount(), 0);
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
    initData(11, `+${Math.floor(Date.now() / 1000)}`),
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
  function client(hash, user, search = "", expectedRoute) {
    const sdk = { initData: initData(user), ready() {} };
    const scope = vm.createContext({
      foxConfig: { apiOrigin: "", launchPublicKey: publicKey.export({ format: "jwk" }).x },
      location: { protocol: "https:", hash, search },
      window: { Telegram: { WebApp: sdk } },
      URL, URLSearchParams, AbortSignal, atob, TextDecoder, crypto: globalThis.crypto,
      fetch: async (target, options) => {
        sent.push(target.href);
        assert.ok(options.headers["X-Fox-Launch"]);
        return Response.json({ saves: [article] });
      }
    });
    vm.runInContext(script, scope);
    if (expectedRoute) assert.equal(vm.runInContext("directLaunch?.view + '/' + directLaunch?.id", scope), expectedRoute);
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
  const encoded = Buffer.from(new URLSearchParams(url.hash.slice(1)).get("foxEndpoint")).toString("base64url");
  const search = `?tgWebAppStartParam=profile_${encoded}`;
  assert.deepEqual(await (await client("#tgWebAppData=example", 11, search)).bookmarks(), [article]);
  await assert.rejects(client("#tgWebAppData=example", 22, search), /недействительна/);
  const articleLaunch = new URL(directLaunchUrl(signedConfig, "FoxTestBot", 11, `article_${article}`));
  const articleSearch = `?tgWebAppStartParam=${articleLaunch.searchParams.get("startapp")}`;
  assert.deepEqual(await (await client("#tgWebAppData=example", 11, articleSearch, `article/${article}`)).bookmarks(), [article]);
  assert.equal(sent.length, 3);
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
