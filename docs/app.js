"use strict";

const main = document.querySelector("#main");
const notice = document.querySelector("#notice");
const noticeMessage = notice.querySelector("#notice-message");
const noticeStatus = document.querySelector("#notice-status");
const noticePortrait = notice.querySelector(".notice-inei");
const noticeSaved = notice.querySelector(".notice-saved");
const noticeDismiss = notice.querySelector(".notice-dismiss");
let topic = "";
let noticeTimer;
let connectionState = (launchTicket || foxConfig.apiOrigin) && location.protocol === "https:" ? "connecting" : "chat";
let bookmarkClient;
let remoteSaves = [];
let remoteProfile;
let ineiMotion;
let ineiWelcomed = false;
let syncBusy = false;
let syncError = "";
let remotePoll;
let pollRead = false;
let pollWrite = false;
let pollVersion = 0;
let pollError = "";

function dismissNotice() {
  clearTimeout(noticeTimer);
  notice.hidden = true;
  notice.removeAttribute("data-reaction");
  noticeMessage.textContent = "";
  noticeStatus.textContent = "";
}

function notify(message, reaction = "") {
  dismissNotice();
  noticePortrait.hidden = !reaction;
  noticeSaved.hidden = reaction !== "saved";
  noticeDismiss.hidden = reaction !== "saved";
  notice.hidden = false;
  noticeMessage.textContent = message;
  noticeStatus.textContent = message;
  if (reaction === "vote") void noticePortrait.offsetWidth;
  notice.dataset.reaction = reaction;
  if (reaction !== "saved") noticeTimer = setTimeout(dismissNotice, 4000);
}

const arrow = '<span class="arrow" aria-hidden="true">→</span>';
const bookmark = '<span class="bookmark" aria-hidden="true"></span>';
const escapeText = articleMarkdown.utils.escapeHtml;
const welcomeGreeting = "Привет! Рад тебя видеть 🐾";
const mascotMoods = [
  { minimum: 0, id: "rest", title: "Спокойное настроение", line: "Я немного соскучился. Рад, что ты заглянул. Посидим вместе?" },
  { minimum: 1, id: "hello", title: "Рад встрече", line: "Я заметил тебя сегодня в разговоре и захотел махнуть лапой!" },
  { minimum: 2, id: "curious", title: "Любопытничает", line: "Я навострил уши. Что тебе сегодня больше всего запомнилось?" },
  { minimum: 4, id: "playful", title: "Игривое настроение", line: "Я сегодня такой бодрый! Рад, что мы ещё немного побудем здесь." },
  { minimum: 6, id: "cozy", title: "Уютное настроение", line: "Мне так уютно после наших разговоров. Давай немного выдохнем." }
];

function mascotMood() {
  return mascotMoods.findLast(({ minimum }) => (remoteProfile?.mascotMessages ?? 0) >= minimum);
}

function updateWelcome() {
  const bubble = main.querySelector(".mascot-welcome");
  if (!bubble) return;
  const awaitingPoll = remotePoll === undefined && !pollError && ["connecting", "online"].includes(connectionState);
  const suggestion = awaitingPoll ? null : welcomeSuggestion({
    poll: pollError ? null : remotePoll,
    upcomingEvent: remoteProfile?.upcomingEvent
  });
  const text = bubble.querySelector("p");
  const link = bubble.querySelector("a");
  if (!suggestion) {
    if (text.textContent !== welcomeGreeting) text.textContent = welcomeGreeting;
    link.hidden = true;
    return;
  }
  const { kind, id, title } = suggestion;
  const [message, label, href] = {
    poll: [`Привет! Ещё можно ответить в опросе «${title}».`, "Проголосовать", "#polls"],
    article: [`Привет! Заглянешь в свежий материал «${title}»?`, "Почитать", `#article/${id}`],
    event: [`Привет! Ближайшая встреча — «${title}». Посмотрим детали?`, "Посмотреть встречу", botLink(`event_${id}`)]
  }[kind];
  if (text.textContent !== message) text.textContent = message;
  if (link.textContent !== label) link.textContent = label;
  if (link.getAttribute("href") !== href) link.setAttribute("href", href);
  link.hidden = false;
}

function updateMascot() {
  const hero = main.querySelector(".mascot-hero");
  if (!hero) return;
  const mood = mascotMood();
  const name = remoteProfile?.identity?.displayName?.trim().split(/\s+/, 1)[0]?.slice(0, 40);
  const heading = hero.querySelector("h1");
  const greeting = name ? `Привет, ${name}!` : "Хорошо, что ты здесь";
  if (heading.textContent !== greeting) heading.textContent = greeting;
  if (hero.dataset.mood !== mood.id) {
    hero.dataset.mood = mood.id;
    hero.querySelector("[data-mood-label]").textContent = mood.title;
    hero.querySelector("[data-mood-line]").textContent = mood.line;
    ineiMotion?.refresh();
  }
  updateWelcome();
}

function mascotHero() {
  const mood = mascotMood();
  return `<section class="mascot-hero" data-mood="${mood.id}" aria-labelledby="mascot-title">
    <div class="mascot-copy">
      <p class="eyebrow">${mascotName}</p>
      <h1 id="mascot-title">Хорошо, что ты здесь</h1>
      <div class="mascot-greeting" aria-live="polite">
        <p class="mascot-mood" data-mood-label>${mood.title}</p>
        <p class="mascot-line" data-mood-line>${mood.line}</p>
      </div>
      <details class="mascot-hint">
        <summary>От чего зависит моё настроение?</summary>
        <p>Моё настроение меняется в течение дня, когда ты участвуешь в жизни сообщества. А если сегодня хочется просто почитать, я всё равно рад тебе.</p>
      </details>
      <div class="link-actions">
        <button class="button primary" type="button" data-mascot-wave>Махнуть лапой</button>
        <a class="button secondary" href="#profile">Мой профиль ${arrow}</a>
      </div>
    </div>
    <div class="mascot-scene"${ineiWelcomed ? " data-welcomed" : ""}>
      <div class="mascot-stage" aria-hidden="true">
        <span class="mascot-ring"></span>
        <span class="mascot-glint glint-top">✧</span>
        <span class="mascot-glint glint-bottom">✦</span>
        <img class="mascot-sprite" src="mascot.webp" width="1254" height="1254" alt="">
        <canvas class="mascot-sprite" hidden></canvas>
      </div>
      <div class="mascot-welcome">
        <p aria-live="polite">${welcomeGreeting}</p>
        <a class="button secondary" hidden></a>
      </div>
    </div>
  </section>`;
}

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
    ${mascotHero()}
    <div id="home-poll" data-poll-id="${remotePoll?.state === "active" ? remotePoll.id : ""}">${homePoll()}</div>
    <aside class="question-card">
      <div><p class="eyebrow">Вопрос дня <span>·</span> <time>${label}</time></p><h2>${question}</h2></div>
      <a class="button secondary" href="#question">Открыть вопрос ${arrow}</a>
    </aside>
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
      : "Твои закладки можно открыть командой /saved в чате с Инеем.";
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
  return page("Встречи", "Посмотри ближайшие встречи и запишись через Инея в Telegram.", `
    <div class="link-actions">
      ${telegramButton("Посмотреть встречи", "events")}
      ${telegramButton("Мои записи", "my_events", "secondary")}
    </div>`);
}

function homePoll() {
  if (remotePoll?.state !== "active") return "";
  return `<section class="panel home-poll" aria-labelledby="home-poll-title">
    <div><p class="eyebrow">Открытый опрос</p><h2 id="home-poll-title">${escapeText(remotePoll.title)}</h2></div>
    <a class="button secondary" href="#polls">Открыть опрос ${arrow}</a>
  </section>`;
}

function pollContent() {
  if (connectionState === "chat") {
    return '<p class="panel">Открой Mini App из Telegram, чтобы увидеть опросы и проголосовать.</p>';
  }
  const error = pollError || (!bookmarkClient && connectionState === "offline" ? syncError : "");
  const refresh = `<button type="button" class="button secondary" data-poll-refresh${pollWrite ? " disabled" : ""}>Обновить</button>`;
  const status = error ? `<p class="poll-error" role="status">${escapeText(error)}</p>` : "";
  if (!remotePoll) {
    const text = error ? "Не удалось загрузить опрос." : remotePoll === null
      ? "Сейчас нет открытых опросов." : "Загружаем опросы…";
    return `<div class="panel poll-panel">
      <p>${text}</p>${status}
      ${remotePoll === null || error ? refresh : ""}
    </div>`;
  }
  const { title, state, choices, choice, votes } = remotePoll;
  const active = state === "active";
  const total = votes?.reduce((sum, count) => sum + count, 0) ?? 0;
  return `<section class="panel poll-panel" aria-labelledby="poll-title"${pollWrite ? ' aria-busy="true"' : ""}>
    <p class="eyebrow">${active ? "Открытый опрос" : "Опрос завершён"}</p>
    <h2 id="poll-title" tabindex="-1">${escapeText(title)}</h2>
    ${active ? `<p class="poll-help">${choice === null ? "Нажми на вариант, чтобы проголосовать." : "Ответ сохранён. Можно выбрать другой вариант."}</p>
      <div class="poll-options" role="group" aria-label="Варианты ответа">
        ${choices.map((answer, index) => `<button type="button" class="poll-option" data-poll-vote="${index}"
          aria-pressed="${index === choice}"${pollWrite ? " disabled" : ""}>
          <span>${escapeText(answer)}</span>${index === choice ? '<span aria-hidden="true">✓</span>' : ""}
        </button>`).join("")}
      </div>` : ""}
    ${votes ? `<section class="poll-results" aria-labelledby="poll-results-title">
      <h3 id="poll-results-title">Результаты</h3>
      <p>Проголосовали: ${total}</p>
      <ul>${choices.map((answer, index) => `<li>
        <div><span>${escapeText(answer)}${!active && choice === index ? " · твой ответ" : ""}</span>
          <span>${votes[index]} · ${total ? Math.round(votes[index] * 100 / total) : 0}%</span></div>
        <progress value="${votes[index]}" max="${total || 1}" aria-hidden="true"></progress>
      </li>`).join("")}</ul>
    </section>` : ""}
    ${status}${refresh}
  </section>`;
}

function updatePollDisplay() {
  updateWelcome();
  const home = main.querySelector("#home-poll");
  const activeId = remotePoll?.state === "active" ? String(remotePoll.id) : "";
  if (home && home.dataset.pollId !== activeId) {
    home.dataset.pollId = activeId;
    home.innerHTML = homePoll();
  }
  const panel = main.querySelector("#poll-content");
  if (!panel) return;
  const content = pollContent();
  if (panel.innerHTML === content) return;
  const focus = panel.contains(document.activeElement) ? document.activeElement : null;
  panel.innerHTML = content;
  if (!focus) return;
  const choice = focus.dataset.pollVote;
  const replacement = choice === undefined ? panel.querySelector("[data-poll-refresh]") : panel.querySelector(`[data-poll-vote="${choice}"]`);
  (replacement && !replacement.disabled ? replacement : panel.querySelector("#poll-title") ?? main).focus({ preventScroll: true });
}

async function syncPoll(choice) {
  const voting = choice !== undefined;
  if (!bookmarkClient || pollWrite || (!voting && pollRead)) return;
  const chosenPoll = voting ? remotePoll : null;
  if (voting && (chosenPoll?.state !== "active" || chosenPoll.choice === choice)) return;
  const version = ++pollVersion;
  if (voting) {
    pollWrite = true;
    for (const button of main.querySelectorAll("[data-poll-vote], [data-poll-refresh]")) button.setAttribute("aria-disabled", "true");
  } else pollRead = true;
  const previous = JSON.stringify(remotePoll);
  const previousError = pollError;
  try {
    const { poll, closedWhileVoting } = await bookmarkClient.poll(chosenPoll?.id, choice);
    if (version !== pollVersion) return;
    remotePoll = poll;
    pollError = "";
    if (voting) {
      if (closedWhileVoting) notify("Опрос завершился. Здесь его результаты.");
      else if (poll?.choice === choice) notify("Ответ сохранён. Спасибо!", "vote");
      if (!closedWhileVoting) void syncBookmarks();
    }
  } catch (error) {
    if (version === pollVersion) pollError = error instanceof TypeError || error.name === "TimeoutError"
      ? "Связь прервалась. Попробуй ещё раз." : error.message;
  } finally {
    if (voting) {
      pollWrite = false;
      for (const button of main.querySelectorAll("[data-poll-vote], [data-poll-refresh]")) button.removeAttribute("aria-disabled");
    } else pollRead = false;
    if (version === pollVersion && (voting || previous !== JSON.stringify(remotePoll) || previousError !== pollError)) {
      updatePollDisplay();
    }
  }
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
        <a class="button primary" href="#polls">Опросы ${arrow}</a>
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
  return page("Связь с командой", "Отправь идею или замечание через Инея. В том же чате можно посмотреть статус предложения.",
    telegramButton("Открыть предложения в Telegram", "suggest"));
}

function currentRoute() {
  const hash = location.hash.slice(1);
  return hash && !hash.includes("=") ? hash.split("/") : [directLaunch?.view ?? "home", directLaunch?.id];
}

function render(focus = false) {
  const [view, id] = currentRoute();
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
    polls: () => page("Опросы", "", `<div id="poll-content">${pollContent()}</div>`),
    profile,
    contact
  };
  const current = Object.hasOwn(screens, view) ? view : "home";
  ineiMotion?.destroy();
  main.innerHTML = screens[current]();
  const scene = main.querySelector(".mascot-scene");
  ineiMotion = scene ? createIneiMotion(scene, ineiWelcomed ? null : () => {
    ineiWelcomed = true;
    scene.classList.add("welcome-appearing");
    scene.setAttribute("data-welcomed", "");
  }) : null;
  if (scene) updateMascot();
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
  document.title = `${title} · В своей шкуре`;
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
    if (!bookmarkClient) {
      bookmarkClient = await createBookmarkClient();
      if (bookmarkClient) void syncPoll();
    }
    if (bookmarkClient) {
      const [received, profile] = await Promise.all([
        bookmarkClient.bookmarks(method, id),
        method === "GET" ? bookmarkClient.profile().catch(() => undefined) : undefined
      ]);
      remoteSaves = materials.filter(item => received.includes(item.id)).map(item => item.id);
      if (method === "GET") remoteProfile = profile;
      else if (remoteProfile) remoteProfile.bookmarks = remoteSaves.length;
      connectionState = "online";
      if (method === "PUT" && remoteSaves.includes(id)) {
        notify("Сохранил! Статья ждёт тебя в разделе «Сохранённое».", "saved");
      } else if (method === "DELETE" && !remoteSaves.includes(id)) notify("Закладка удалена.");
    } else {
      connectionState = "chat";
    }
  } catch (error) {
    connectionState = "offline";
    syncError = error instanceof TypeError || error.name === "TimeoutError"
      ? "Связь с Инеем прервалась. Повтори подключение."
      : error.message;
    if (method !== "GET") notify(syncError);
  } finally {
    syncBusy = false;
    if (["saved", "materials", "article", "profile"].includes(currentRoute()[0])) {
      const focused = document.activeElement?.dataset?.save ?? id;
      render();
      if (focused && document.activeElement === document.body) {
        const button = main.querySelector(`[data-save="${focused}"]`);
        (button && !button.disabled ? button : main).focus();
      }
    } else {
      updateStorageStatus();
      updateMascot();
      if (!bookmarkClient) updatePollDisplay();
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
  if (button.hasAttribute("data-mascot-wave")) {
    const waved = await ineiMotion?.wave();
    if (button.isConnected) notify(waved ? `${mascotName} машет лапой в ответ 🐾` : `${mascotName} передаёт тебе привет 🐾`);
    return;
  }
  const { topic: chosenTopic, save } = button.dataset;
  if (button.hasAttribute("data-poll-refresh")) {
    if (bookmarkClient) await syncPoll();
    else await syncBookmarks();
    return;
  }
  if (button.hasAttribute("data-poll-vote")) {
    await syncPoll(Number(button.dataset.pollVote));
    return;
  }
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
noticeDismiss.addEventListener("click", () => {
  dismissNotice();
  main.focus({ preventScroll: true });
});
window.addEventListener("hashchange", () => {
  if (notice.dataset.reaction === "saved") dismissNotice();
  render(true);
  if (["polls", "home"].includes(currentRoute()[0])) void syncPoll();
});
document.querySelector("#sync-retry").addEventListener("click", () => { void syncBookmarks(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && bookmarkClient) {
    void syncBookmarks();
    void syncPoll();
  }
});
setInterval(() => {
  if (document.hidden) return;
  if (currentRoute()[0] === "polls") void syncPoll();
  else if (currentRoute()[0] === "home" && bookmarkClient) {
    void syncBookmarks();
    void syncPoll();
  }
}, 25000);
render();
if (connectionState === "chat" && location.protocol === "https:" && /(?:^#|&)tgWebAppData=/.test(location.hash)) {
  void telegramApp().catch(() => {});
}
void syncBookmarks();
