"use strict";

const main = document.querySelector("#main");
const notice = document.querySelector("#notice");
let topic = "";
let noticeTimer;
let connectionState = (launchTicket || foxConfig.apiOrigin) && location.protocol === "https:" ? "connecting" : "chat";
let bookmarkClient;
let remoteSaves = [];
let remoteProfile;
let syncBusy = false;
let syncError = "";

function notify(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  noticeTimer = setTimeout(() => { notice.textContent = ""; }, 4000);
}

const arrow = '<span class="arrow" aria-hidden="true">→</span>';
const bookmark = '<span class="bookmark" aria-hidden="true"></span>';
const escapeText = articleMarkdown.utils.escapeHtml;

function routeCards() {
  return sections.map(section => `
    <a class="route-card" href="#route/${section.id}">
      <span class="tile-icon ${section.tone}" aria-hidden="true">${section.icon}</span>
      <strong>${section.title}</strong>
      <span class="route-description">${section.summary}</span>
      ${arrow}
    </a>`).join("");
}

function home() {
  const { question, label } = today(new Date(), foxConfig.timeZone);
  return `
    <div class="hero-grid">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow"><span aria-hidden="true">✦</span> Лис-проводник</p>
          <h1>Привет!<br> Покажу, куда<br class="hero-break"> заглянуть<span>.</span></h1>
          <p>Для тех, кто впервые в «В своей шкуре», ищет компанию или хочет что-нибудь почитать.</p>
          ${telegramButton("Открыть в Telegram")}
        </div>
        <div class="fox-scene" aria-hidden="true">
          <div class="halo"></div>
          <div class="orbit orbit-one"></div><div class="orbit orbit-two"></div>
          <span class="sparkle sp-one">✧</span><span class="sparkle sp-two">✦</span><span class="sparkle sp-three">✧</span>
          <span class="star-dot dot-one"></span><span class="star-dot dot-two"></span>
          <img src="fox.png" alt="" width="1024" height="1024">
        </div>
      </section>
      <aside class="question-card">
        <span class="tile-icon white" aria-hidden="true">✳</span>
        <p class="eyebrow">Вопрос дня <span>·</span> <time>${label}</time></p>
        <h2>${question}</h2>
        <div class="link-actions">
          <a class="button secondary" href="#question">Открыть вопрос ${arrow}</a>
          ${telegramButton("Опрос дня", "poll", "secondary")}
        </div>
      </aside>
    </div>
    <section class="route-section" aria-labelledby="route-heading">
      <div class="section-heading"><h2 id="route-heading">Куда пойдём?</h2><a class="text-link" href="#sections">Все разделы ${arrow}</a></div>
      <div class="route-grid">${routeCards()}</div>
    </section>`;
}

function page(title, description, content, eyebrow = "") {
  return `<section class="subpage">
    <a class="back text-link" href="#home"><span aria-hidden="true">←</span> На главную</a>
    ${eyebrow ? `<p class="eyebrow">${eyebrow}</p>` : ""}
    <h1>${title}</h1>
    ${description ? `<p class="intro">${description}</p>` : ""}
    ${content}
  </section>`;
}

function route(section) {
  const actions = {
    first: telegramButton("Пройти первые шаги в Telegram", "onboarding"),
    talk: telegramButton("Открыть разделы в Telegram", "sections"),
    read: `<a class="button primary" href="#materials">Открыть подборку ${arrow}</a>`
  };
  return page(section.title, section.summary, `
    <div class="panel">
      <ol class="steps">${section.steps.map(([label, detail]) => `<li><strong>${label}</strong><p>${detail}</p></li>`).join("")}</ol>
      ${actions[section.id]}
    </div>`, "Разделы сообщества");
}

function savedButton(id) {
  if (connectionState !== "online") {
    const label = "Открыть материал в Telegram для сохранения";
    return `<a class="icon-button" href="${botLink(`material_${id}`)}" aria-label="${label}" title="${label}">${bookmark}</a>`;
  }
  const saved = remoteSaves.includes(id);
  const label = saved ? "Убрать из сохранённого" : "Сохранить материал";
  return `<button class="icon-button" type="button" data-save="${id}" aria-pressed="${saved}" aria-label="${label}" title="${label}">${bookmark}</button>`;
}

function telegramButton(label, action = "", style = "primary") {
  return `<a class="button ${style}" href="${botLink(action)}">${label} ${arrow}</a>`;
}

function materialCards(items) {
  return `<div class="material-grid">${items.map(item => `<article class="material-card">
      <div class="material-top"><span class="tag ${item.tone}">${item.topic}</span>${savedButton(item.id)}</div>
      <h2><a href="#article/${item.id}">${escapeText(item.title)}</a></h2>
      <p>${escapeText(item.summary)}</p>
      <a class="text-link" href="#article/${item.id}" aria-label="Читать «${escapeText(item.title)}»">Читать ${arrow}</a>
    </article>`).join("")}</div>`;
}

function library() {
  return page("Материалы", "Статьи о том, как мы относимся к себе и друг к другу.", `
    <div class="filters" role="group" aria-label="Тема материалов">
      ${["", ...topics].map(label => `<button class="chip" data-topic="${label}" aria-pressed="${topic === label}">${label || "Все темы"}</button>`).join("")}
    </div>
    ${materialCards(materials.filter(item => !topic || item.topic === topic))}`);
}

function article(item) {
  return page(escapeText(item.title), escapeText(item.summary), `
    <article class="panel reading">
      <div class="article-text" ${item.source ? 'aria-busy="true"' : ""}>
        ${item.source ? '<p class="article-status" data-article-status role="status">Загружаем статью…</p>' : ""}
        ${item.body.map(text => `<p>${text}</p>`).join("")}
        ${item.prompt ? `<p class="prompt">${item.prompt}</p>` : `<p>${escapeText(item.summary)}</p>`}
      </div>
      <div class="article-actions"><a class="text-link" href="#materials"><span aria-hidden="true">←</span> К материалам</a>${savedButton(item.id)}</div>
    </article>`, item.topic);
}

function saved() {
  if (connectionState !== "online") {
    const detail = connectionState === "connecting"
      ? "Проверяем подключение к Лису."
      : "Твои закладки можно открыть командой /saved в чате с Лисом.";
    return page("Сохранённое", detail, telegramButton("Открыть закладки в Telegram", "saved"));
  }
  const items = materials.filter(item => remoteSaves.includes(item.id));
  return page("Сохранённое", "Закладки доступны здесь и в команде /saved.",
    items.length ? materialCards(items) : `
    <div class="panel empty"><h2>Здесь пока пусто</h2><p>Нажми на значок закладки рядом с материалом, чтобы вернуться к нему позже.</p>
    <a class="button primary" href="#materials">К материалам ${arrow}</a></div>`);
}

function questionPage() {
  const { question, label } = today(new Date(), foxConfig.timeZone);
  return page("Вопрос дня", "", `
    <div class="panel question-detail"><span class="tile-icon white" aria-hidden="true">✳</span>
      <p class="eyebrow">${label}</p><h2>${question}</h2>
      <p>Повод начать разговор. Скопируй вопрос, если захочешь задать его в чате.</p>
      <div class="link-actions">
        <button class="button primary" type="button" data-copy>Скопировать вопрос</button>
        ${telegramButton("Вопрос в Telegram", "question", "secondary")}
      </div>
    </div>`);
}

function events() {
  return page("Встречи", "Посмотри ближайшие встречи и запишись через Лиса в Telegram.", `
    <div class="link-actions">
      ${telegramButton("Посмотреть встречи", "events")}
      ${telegramButton("Мои записи", "my_events", "secondary")}
    </div>`);
}

function profile() {
  if (connectionState !== "online" || !remoteProfile) {
    return page("Мой профиль", connectionState === "connecting"
      ? "Подключаем статистику."
      : "Прогресс, ответы и записи на встречи доступны в твоём профиле в Telegram.",
    telegramButton("Профиль в Telegram", "profile"));
  }
  const { steps, polls, meetings, bookmarks, chatXp, grantXp, messages, chatDays, recentGrants } = remoteProfile;
  const progress = communityProgress(remoteProfile);
  return `<section class="subpage profile-page">
    <a class="back text-link" href="#home"><span aria-hidden="true">←</span> На главную</a>
    <header class="profile-hero">
      <div class="profile-avatar" aria-hidden="true">
        <span id="profile-initials">Л</span>
        <img id="profile-avatar" alt="" width="96" height="96" referrerpolicy="no-referrer" hidden>
      </div>
      <div class="profile-heading">
        <p class="eyebrow">Мой профиль</p>
        <h1 id="profile-name">Мой профиль</h1>
        <p id="profile-username" hidden></p>
      </div>
    </header>
    <section class="profile-activity" aria-labelledby="profile-activity-title">
      <h2 id="profile-activity-title">Твоя активность</h2>
      <dl class="profile-stats">
        <div><dt>Первые шаги</dt><dd>${steps}</dd></div>
        <div><dt>Опросы</dt><dd>${polls}</dd></div>
        <div><dt>Ближайшие встречи</dt><dd>${meetings}</dd></div>
        <div><dt>Закладки</dt><dd>${bookmarks}</dd></div>
      </dl>
      <div class="profile-level">
        <div class="profile-level-heading">
          <strong>Уровень ${progress.level} · ${progress.title}</strong>
          <span>${progress.points} баллов</span>
        </div>
        ${progress.next ? `<progress value="${progress.points - progress.minimum}" max="${progress.next - progress.minimum}" aria-label="Прогресс до следующего уровня"></progress>
          <p>До следующего уровня осталось ${progress.next - progress.points} баллов.</p>` : ""}
        <p>Первые шаги · ${steps * 10} · Опросы · ${polls * 5} · Чат · ${chatXp} · От команды · ${grantXp}</p>
        ${messages ? `<p>Сообщений с опытом · ${messages} за ${chatDays} дн.</p>` : ""}
      </div>
      ${recentGrants.length ? '<h2>Начисления от команды</h2><ul class="profile-grants"></ul>' : ""}
      <h2>Достижения · ${progress.achievements.filter(item => item.earned).length} из ${progress.achievements.length}</h2>
      <ul class="profile-achievements">
        ${progress.achievements.map(item => `<li class="${item.earned ? "earned" : ""}">
          <span aria-hidden="true">${item.earned ? "✦" : "◇"}</span>
          <div><strong>${item.title}</strong><p>${item.earned ? "Получено" : item.detail}</p></div>
        </li>`).join("")}
      </ul>
      <div class="link-actions">
        ${telegramButton("Опрос дня", "poll")}
        <a class="button secondary" href="#saved">Мои закладки ${arrow}</a>
      </div>
    </section>
  </section>`;
}

function showProfileGrants(grants) {
  const list = main.querySelector(".profile-grants");
  if (!list) return;
  for (const { points, reason } of grants) {
    const item = document.createElement("li");
    const value = document.createElement("strong");
    value.textContent = `+${points}`;
    const label = document.createElement("span");
    label.textContent = reason;
    item.append(value, label);
    list.append(item);
  }
}

function showProfileIdentity(identity) {
  const heading = main.querySelector("#profile-name");
  if (!heading || !identity) return;
  const { displayName, username, avatarUrl } = identity;
  heading.textContent = displayName || username || heading.textContent;
  if (username) {
    const handle = main.querySelector("#profile-username");
    handle.textContent = `@${username}`;
    handle.hidden = false;
  }
  const initials = (displayName || username || "").match(/[\p{L}\p{N}]+/gu)?.slice(0, 2)
    .map(word => Array.from(word)[0].toLocaleUpperCase("ru")).join("");
  if (initials) main.querySelector("#profile-initials").textContent = initials;
  const avatar = main.querySelector("#profile-avatar");
  avatar.addEventListener("load", () => { avatar.hidden = false; }, { once: true });
  const loadFromBot = async () => {
    const blob = await bookmarkClient?.avatar();
    if (!blob || !avatar.isConnected) return;
    const url = URL.createObjectURL(blob);
    const release = () => URL.revokeObjectURL(url);
    avatar.addEventListener("load", release, { once: true });
    avatar.addEventListener("error", release, { once: true });
    avatar.src = url;
  };
  if (avatarUrl) {
    avatar.addEventListener("error", loadFromBot, { once: true });
    avatar.src = avatarUrl;
  } else {
    void loadFromBot();
  }
}

function contact() {
  return page("Связь с командой", "Отправь идею или замечание через Лиса. В том же чате можно посмотреть статус предложения.",
    telegramButton("Открыть предложения в Telegram", "suggest"));
}

function render(focus = false) {
  const [view, id] = location.hash.slice(1).split("/");
  const section = sections.find(item => item.id === id);
  const item = materials.find(material => material.id === id);
  const screens = {
    home,
    sections: () => page("Разделы сообщества", "Выбери, зачем ты сегодня заглянул.", `<div class="route-grid">${routeCards()}</div>`),
    route: () => section ? route(section) : home(),
    materials: library,
    article: () => item ? article(item) : library(),
    saved,
    question: questionPage,
    events,
    profile,
    contact
  };
  const current = Object.hasOwn(screens, view) ? view : "home";
  main.innerHTML = screens[current]();
  if (current === "profile") {
    showProfileIdentity(remoteProfile?.identity);
    showProfileGrants(remoteProfile?.recentGrants);
  }
  if (current === "article" && item?.source) void showArticleText(item, main.querySelector(".article-text"));
  const active = ({ route: "sections", article: "materials" })[current] ?? current;
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  updateStorageStatus();
  const title = current === "profile" ? "Мой профиль" : main.querySelector("h1").textContent.replace(/\s+/g, " ").trim();
  document.title = `${title} · Лис-проводник`;
  if (focus) {
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function updateStorageStatus() {
  const count = document.querySelector("#saved-count");
  count.textContent = remoteSaves.length;
  count.hidden = connectionState !== "online" || !remoteSaves.length;
  const status = document.querySelector("#storage-status");
  status.textContent = {
    chat: "",
    connecting: "Подключаем закладки Telegram",
    online: "Закладки синхронизируются с Telegram",
    offline: syncError || "Закладки Telegram недоступны"
  }[connectionState];
  document.querySelector("#sync-retry").hidden = connectionState !== "offline";
}

async function syncBookmarks(method = "GET", id) {
  if (syncBusy || connectionState === "chat") return;
  syncBusy = true;
  try {
    bookmarkClient ??= await createBookmarkClient();
    if (bookmarkClient) {
      const [received, profile] = await Promise.all([
        bookmarkClient.bookmarks(method, id),
        method === "GET" ? bookmarkClient.profile().catch(() => undefined) : undefined
      ]);
      remoteSaves = materials.filter(item => received.includes(item.id)).map(item => item.id);
      if (method === "GET") remoteProfile = profile;
      else if (remoteProfile) remoteProfile.bookmarks = remoteSaves.length;
      connectionState = "online";
      if (method !== "GET") notify(method === "PUT" ? "Материал сохранён в Telegram." : "Закладка удалена.");
    } else {
      connectionState = "chat";
    }
  } catch (error) {
    connectionState = "offline";
    syncError = error instanceof TypeError || error.name === "TimeoutError"
      ? "Связь с Лисом прервалась. Повтори подключение."
      : error.message;
    if (method !== "GET") notify(syncError);
  } finally {
    syncBusy = false;
    if (/^#(?:saved|materials|article|profile)(?:\/|$)/.test(location.hash)) {
      const focused = document.activeElement?.dataset?.save ?? id;
      render();
      if (focused && document.activeElement === document.body) {
        const button = main.querySelector(`[data-save="${focused}"]`);
        (button && !button.disabled ? button : main).focus();
      }
    } else {
      updateStorageStatus();
    }
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement("textarea");
    const previousFocus = document.activeElement;
    field.value = text;
    field.className = "copy-buffer";
    field.readOnly = true;
    document.body.append(field);
    field.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch { /* Clipboard is unavailable. */ }
    field.remove();
    previousFocus?.focus();
    return copied;
  }
}

main.addEventListener("click", async event => {
  const button = event.target.closest("button");
  if (!button) return;
  const { topic: chosenTopic, save } = button.dataset;
  if (chosenTopic !== undefined) {
    topic = chosenTopic;
    render();
    main.querySelector('[data-topic][aria-pressed="true"]').focus();
  }
  if (save && connectionState === "online") {
    await syncBookmarks(remoteSaves.includes(save) ? "DELETE" : "PUT", save);
  }
  if (button.hasAttribute("data-copy")) {
    const text = main.querySelector(".question-detail h2").textContent;
    const copied = await copyText(text);
    notify(copied ? "Скопировано." : "Выдели вопрос и скопируй его вручную.");
  }
});

document.addEventListener("click", event => {
  const link = event.target.closest('a[href^="https://t.me/"]');
  const sdk = window.Telegram?.WebApp;
  if (!link || event.defaultPrevented || event.ctrlKey || event.metaKey || !sdk?.initData || !sdk.openTelegramLink) return;
  event.preventDefault();
  sdk.openTelegramLink(link.href);
});

document.querySelector(".skip").addEventListener("click", event => {
  event.preventDefault();
  main.focus();
});
document.querySelector("#footer-bot").href = botLink();
window.addEventListener("hashchange", () => render(true));
document.querySelector("#sync-retry").addEventListener("click", () => { void syncBookmarks(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && bookmarkClient) void syncBookmarks();
});
render();
if (connectionState === "chat" && location.protocol === "https:" && /(?:^#|&)tgWebAppData=/.test(location.hash)) {
  void telegramApp().catch(() => {});
}
void syncBookmarks();
