"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { handleUpdate, readConfig } = require("./bot.cjs");
const { openStore } = require("./store.cjs");
const { availableArticles, handleEditorial } = require("./editorial.cjs");
const { publishArticleToGit } = require("./article-publish.cjs");
const { today } = require("../docs/content.js");

const config = readConfig({
  TELEGRAM_BOT_TOKEN: "123:test", TELEGRAM_ADMIN_IDS: "11",
  TELEGRAM_WEB_APP_URL: "https://example.test/guide/",
  TELEGRAM_ARTICLE_GIT_REMOTE: "git@github.com:example/fox.git"
});

test("Лис помнит назначение и снятие роли и проверяет выбранный через Telegram канал", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const group = { id: -10, title: "Тестовая группа", type: "supergroup" };
  const channel = { id: -11, title: "Канал", username: "test_channel", type: "channel" };
  const calls = [];
  let botStatus = "member";
  const api = async (method, params) => {
    calls.push({ method, params });
    if (method === "getChat") return channel;
    if (method === "getChatMember") return { status: params.user_id === 123 ? botStatus : "creator" };
  };
  const send = update => handleUpdate(update, api, config, store, "FoxTest");
  await send({ my_chat_member: { chat: group, new_chat_member: { user: { id: 123 }, status: "administrator" } } });
  assert.deepEqual(store.managedChats(123).map(item => item.chat_id), [-10]);
  assert.equal(store.managedChats(999).length, 0);
  const dm = { from: { id: 11 }, chat: { id: 11, type: "private" } };
  await send({ message: { ...dm, text: "/connect" } });
  assert.equal(calls.at(-1).params.reply_markup.keyboard[0][1].request_chat.bot_is_member, true);
  const shared = { message: { ...dm, chat_shared: { request_id: 102, chat_id: -11 } } };
  await send(shared);
  assert.equal(store.managedChats(123).length, 1);
  botStatus = "administrator";
  await send(shared);
  assert.deepEqual(store.managedChats(123).map(item => item.chat_id).sort(), [-10, -11]);
  await send({ my_chat_member: { chat: group, new_chat_member: { user: { id: 123 }, status: "left" } } });
  assert.deepEqual(store.managedChats(123).map(item => item.chat_id), [-11]);
});

test("редактор хранит личный черновик, требует предпросмотр и публикует только выбранную версию", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const calls = [];
  const api = async (method, args) => { calls.push({ method, args }); };
  const admin = { user: 11, admin: true, config, store };
  let publications = 0;
  const options = {
    download: async () => "# Новый материал\n\n**Первый абзац**\n\n## Подробности\n\nТекст целиком.",
    publish: async (remote, article, markdown) => {
      publications++;
      assert.equal(remote, config.articleRemote);
      assert.equal(article.title, "Новый материал");
      assert.equal(article.topic, "Отношения");
      assert.match(markdown, /## Подробности/);
    }
  };
  const original = { message_id: 50, document: { file_name: "article.md", file_size: 180 } };
  await handleEditorial(api, { ...admin, admin: false }, "upload", original, options);
  assert.equal(store.articleDraft(123, 11), undefined);
  await handleEditorial(api, admin, "upload", original, options);
  const draft = store.articleDraft(123, 11);
  assert.equal(draft.summary, "Первый абзац");
  const action = command => handleEditorial(api, admin, "callback", command, options);
  await action(`t:1:${draft.slug}`);
  await action(`confirm:1:${draft.slug}`);
  assert.equal(publications, 0);
  await handleEditorial(api, { ...admin, user: 12 }, "callback", `preview:${draft.slug}`, options);
  assert.notEqual(calls.at(-1).method, "sendDocument");
  await action(`preview:${draft.slug}`);
  const form = calls.find(call => call.method === "sendDocument").args;
  assert.equal(form.get("chat_id"), "11");
  assert.match(await form.get("document").text(), /<strong>Первый абзац<\/strong>[\s\S]*<h2>Подробности<\/h2>/);
  await action(`t:2:${draft.slug}`);
  await action(`t:1:${draft.slug}`);
  await action(`confirm:1:${draft.slug}`);
  assert.equal(publications, 0);
  await action(`preview:${draft.slug}`);
  await action(`confirm:1:${draft.slug}`);
  await action(`confirm:1:${draft.slug}`);
  assert.equal(publications, 1);
  assert.equal(store.articleDraft(123, 11), undefined);
  assert.equal(availableArticles(store, config)[0].id, draft.slug);
});

test("публикация отправляет Markdown и каталог вместе, повтор идемпотентен", async t => {
  const path = mkdtempSync(join(tmpdir(), "fox-git-test-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const seed = join(path, "seed");
  const remote = join(path, "pages.git");
  mkdirSync(join(seed, "docs", "articles"), { recursive: true });
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  writeFileSync(join(seed, "docs", "editorial.js"), readFileSync(join(__dirname, "..", "docs", "editorial.js")));
  writeFileSync(join(seed, "docs", "articles", "old.md"), "Материал");
  git(seed, "init", "-b", "main");
  git(seed, "add", "docs");
  git(seed, "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false",
    "commit", "-m", "Init");
  git(path, "clone", "--bare", seed, remote);
  const article = { id: "new-article", source: "articles/new-article.md", title: "Заголовок" };
  const text = "## Длинная статья\n\nТекст.\n";
  await publishArticleToGit(remote, article, text);
  const head = git(remote, "rev-parse", "main");
  assert.equal(git(remote, "show", "main:docs/articles/new-article.md"), text);
  const catalog = git(remote, "show", "main:docs/editorial.js");
  assert.match(catalog, /"id": "new-article"/);
  assert.match(catalog, /"publishedAt": "\d{4}-\d{2}-\d{2}T[^"]+Z"/);
  await publishArticleToGit(remote, article, text);
  assert.equal(git(remote, "rev-parse", "main"), head);
  await assert.rejects(publishArticleToGit(remote, article, "Другая статья"), /already exists/);
});

test("28 открытых вопросов проходят полный круг и меняются по календарю сообщества", () => {
  const start = Date.UTC(2026, 11, 10, 19);
  const question = offset => today(new Date(start + 86400000 * offset)).question;
  const cycle = Array.from({ length: 28 }, (_, index) => question(index));
  assert.equal(new Set(cycle).size, 28);
  assert.equal(question(28), cycle[0]);
  assert.notEqual(question(-1), cycle[0]);
  assert.notEqual(question(-2), cycle[0]);
  assert.equal(today(new Date(start - 1)).question, question(-1));
  assert.equal(today(new Date(start - 1)).label, "10 декабря");
  assert.equal(today(new Date(start)).label, "11 декабря");
});
