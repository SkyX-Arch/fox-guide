"use strict";

const { randomUUID } = require("node:crypto");
const { materials, topics } = require("../docs/content.js");
const markdown = require("../docs/vendor/markdown-it-15.0.3.min.js")({ html: false, maxNesting: 30 });
const { botId } = require("./discovery.cjs");
const { publishArticleToGit } = require("./article-publish.cjs");

const maxBytes = 256 * 1024;
const limit = (text, max) => Array.from(text).slice(0, max).join("");
const button = (text, callback_data) => ({ text, callback_data });
const plain = tokens => (tokens ?? []).map(token =>
  token.type === "softbreak" || token.type === "hardbreak" ? " " : token.content).join("").replace(/\s+/gu, " ").trim();

function availableArticles(store, config) {
  const published = store.publishedArticles(botId(config));
  const ids = new Set(published.map(article => article.id));
  return [...published, ...materials.filter(article => !ids.has(article.id))];
}

function parseDraft(text, filename, caption = "") {
  const normalized = text.replace(/\r\n?/g, "\n");
  const tokens = markdown.parse(normalized, {});
  const heading = tokens[0];
  if (heading?.type !== "heading_open" || heading.tag !== "h1") return null;
  const title = plain(tokens[1].children);
  const body = normalized.split("\n").slice(heading.map[1]).join("\n").trim();
  if (!title || title.length > 100 || !body) return null;
  const paragraph = tokens.findIndex(token => token.type === "paragraph_open");
  const summary = limit(caption.trim().replace(/\s+/gu, " ") || plain(tokens[paragraph + 1]?.children) || title, 220);
  const stem = filename.slice(0, -3).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "article";
  return { slug: `${stem}-${randomUUID().replace(/-/g, "").slice(0, 12)}`, title, summary, markdown: `${body}\n` };
}

async function downloadMarkdown(file, api, token) {
  const signal = AbortSignal.timeout(6000);
  const details = await api("getFile", { file_id: file.file_id }, signal);
  if (!/^documents\/[a-z\d][a-z\d_.-]*$/i.test(details?.file_path ?? "") || (details.file_size ?? 0) > maxBytes) return null;
  const response = await fetch(`https://api.telegram.org/file/bot${token}/${details.file_path}`, { signal, redirect: "error" });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let length = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length));
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

function articleMetadata(draft) {
  return {
    id: draft.slug, source: `articles/${draft.slug}.md`, topic: topics[draft.topic],
    tone: ["blue", "lavender", "mint"][draft.topic], title: draft.title, summary: draft.summary, body: [], prompt: ""
  };
}

function htmlPreview(draft) {
  const escape = markdown.utils.escapeHtml;
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(draft.title)}</title>
<style>html{color-scheme:dark}body{max-width:680px;margin:2em auto;padding:0 1em;color:#eef3ff;background:#0d1423;font:17px/1.65 system-ui}aside{color:#bdcff4}pre,table{display:block;overflow:auto}td,th{padding:.35em;border-bottom:1px solid #68738a}blockquote{margin-left:0;padding-left:1em;border-left:3px solid #889fd8}a{color:#adc9ff}pre{padding:1em;background:#1a2539}</style>
<main><aside>Предпросмотр · ${escape(topics[draft.topic] ?? "Тема не выбрана")}</aside>
<h1>${escape(draft.title)}</h1><p>${escape(draft.summary)}</p><article>${markdown.render(draft.markdown)}</article></main></html>`;
}

async function handleEditorial(api, context, operation, value, options = {}) {
  const { config, store, user, admin } = context;
  const say = (text, rows = []) => api("sendMessage", {
    chat_id: user, text, reply_markup: { inline_keyboard: rows }, link_preview_options: { is_disabled: true }
  });
  if (!admin) return say("Эта функция доступна команде.");
  const bot = botId(config);
  const existing = store.articleDraft(bot, user);
  const card = draft => {
    const rows = [
      topics.map((topic, index) => button(index === draft.topic ? `✓ ${topic}` : topic, `ed:t:${index}:${draft.slug}`)),
      [button("Открыть предпросмотр", `ed:preview:${draft.slug}`)],
      [button("Удалить черновик", `ed:discard:${draft.slug}`)]
    ];
    return say(`Черновик · ${draft.title}\n${draft.summary}\n\nТема: ${topics[draft.topic] ?? "Выбери ниже"}`, rows);
  };
  if (operation === "open") {
    if (existing) return card(existing);
    return say("Пришли файл .md в UTF-8 до 256 КБ. Начни с заголовка первого уровня (# Название). Подпись к файлу станет описанием в каталоге. Без подписи Лис возьмёт первый абзац.");
  }
  if (operation === "upload") {
    const { document, caption, message_id: message } = value;
    if (existing && existing.message_id >= message) return card(existing);
    if (document.file_size === 0 || document.file_size > maxBytes) return say("Файл должен быть непустым и весить до 256 КБ.");
    let text;
    try { text = await (options.download ?? downloadMarkdown)(document, api, config.token); }
    catch { return say("Не удалось скачать файл из Telegram. Пришли его ещё раз."); }
    const draft = text && parseDraft(text, document.file_name, caption);
    if (!draft) return say("Нужен файл UTF-8 с первой строкой # Название до 100 символов и текстом статьи.");
    store.saveArticleDraft(bot, user, message, draft);
    return card(store.articleDraft(bot, user));
  }
  const [kind, ...parts] = value.split(":");
  const slug = parts.at(-1);
  if (existing?.slug !== slug) return say("Этот черновик уже заменён, удалён или опубликован. Открой /article.");
  if (kind === "t" && /^[012]$/.test(parts[0])) {
    store.setArticleTopic(bot, user, slug, Number(parts[0]));
    return card(store.articleDraft(bot, user));
  }
  if (kind === "discard") {
    store.discardArticleDraft(bot, user, slug);
    return say("Черновик удалён.");
  }
  if (kind === "preview") {
    const form = new FormData();
    form.set("chat_id", String(user));
    form.set("caption", "Полный предпросмотр статьи. Если в тексте есть изображения, они появятся на сайте при наличии файлов на Pages.");
    form.set("document", new Blob([htmlPreview(existing)], { type: "text/html;charset=utf-8" }), "predprosmotr.html");
    await api("sendDocument", form);
    if (existing.topic === null) return say("Выбери тему в карточке черновика, затем открой предпросмотр ещё раз.");
    if (!config.articleRemote || !config.webAppUrl) return say("Предпросмотр готов. Для публикации нужно настроить репозиторий Pages и адрес Mini App.");
    store.markArticlePreviewed(bot, user, slug, existing.topic);
    return say("Если всё готово, статья и карточка будут отправлены в публичный GitHub Pages.", [[
      button("Опубликовать на сайте", `ed:confirm:${existing.topic}:${slug}`)
    ]]);
  }
  if (kind !== "confirm" || existing.topic === null || existing.previewed_topic !== existing.topic || Number(parts[0]) !== existing.topic ||
      !config.articleRemote || !config.webAppUrl) return;
  const article = articleMetadata(existing);
  try { await (options.publish ?? publishArticleToGit)(config.articleRemote, article, existing.markdown); }
  catch {
    return say("GitHub пока не принял публикацию. Черновик сохранён. Проверь доступ к репозиторию и повтори из предпросмотра.");
  }
  store.publishArticle(bot, user, article);
  const url = new URL(config.webAppUrl);
  url.hash = `article/${article.id}`;
  return say("Статья отправлена в GitHub. Ссылка заработает после обновления Pages.", [[{ text: "Открыть статью", url: url.href }]]);
}

module.exports = { availableArticles, handleEditorial, parseDraft };
