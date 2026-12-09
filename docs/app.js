"use strict";

const main = document.querySelector("#main");
const notice = document.querySelector("#notice");
const storageKey = "v-svoey-shkure-guide-v1";
const paths = ["first", "talk", "read", "question", "materials", "contact"];
const feedbackTitles = Object.fromEntries([
  ...sections.map(section => [section.id, section.title]),
  ["question", "Вопрос дня"], ["materials", "Материалы"], ["contact", "Связь с командой"]
]);

let state = loadState();
let topic = "";
let draft = { type: "Предложение", text: "" };
let noticeTimer;
let connectionState = location.protocol === "https:" && foxConfig.apiOrigin ? "connecting" : "local";
let bookmarkClient;
let remoteSaves;
let syncBusy = false;
let syncError = "";

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    return {
      saves: materials.filter(item => saved?.saves?.includes?.(item.id)).map(item => item.id),
      feedback: Object.fromEntries(paths.filter(id => ["yes", "no"].includes(saved?.feedback?.[id]))
        .map(id => [id, saved.feedback[id]]))
    };
  } catch {
    return { saves: [], feedback: {} };
  }
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    return true;
  } catch {
    notify("Браузер ограничил хранилище. Изменения сохранятся до закрытия страницы.");
    return false;
  }
}

function notify(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  noticeTimer = setTimeout(() => { notice.textContent = ""; }, 4000);
}

const arrow = '<span class="arrow" aria-hidden="true">→</span>';
const bookmark = '<span class="bookmark" aria-hidden="true"></span>';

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
  const { question, label } = today();
  return `
    <div class="hero-grid">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow"><span aria-hidden="true">✦</span> Лис-проводник</p>
          <h1>Привет!<br> Покажу, куда<br class="hero-break"> заглянуть<span>.</span></h1>
          <p>Для тех, кто впервые в «В своей шкуре», ищет компанию или хочет что-нибудь почитать.</p>
          <a class="button primary" href="#route/first">Я здесь впервые ${arrow}</a>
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
        <a class="button secondary" href="#question">Открыть вопрос ${arrow}</a>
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

function feedback(id) {
  return `<div class="feedback" data-feedback="${id}">
    <span>Это помогло?</span>
    <button class="chip" data-rate="yes" aria-pressed="${state.feedback[id] === "yes"}">Да</button>
    <button class="chip" data-rate="no" aria-pressed="${state.feedback[id] === "no"}">Нет</button>
  </div>`;
}

function route(section) {
  return page(section.title, section.summary, `
    <div class="panel">
      <ol class="steps">${section.steps.map(([label, detail]) => `<li><strong>${label}</strong><p>${detail}</p></li>`).join("")}</ol>
      ${section.id === "first" ? '<p class="hint">Правила и знакомства описаны как пример маршрута. Ссылки на чаты появятся при подключении Telegram.</p>' : ""}
      <a class="button primary" href="#${section.next}">${section.action} ${arrow}</a>
    </div>${feedback(section.id)}`, "Разделы сообщества");
}

function savedButton(id) {
  const saved = currentSaves().includes(id);
  const disabled = connectionState === "connecting" || connectionState === "offline";
  return `<button class="icon-button" data-save="${id}" ${disabled ? "disabled" : ""} aria-pressed="${saved}" aria-label="${saved ? "Убрать из сохранённого" : "Сохранить материал"}" title="${saved ? "Убрать из сохранённого" : "Сохранить материал"}">${bookmark}</button>`;
}

function materialCards(items) {
  return `<div class="material-grid">${items.map(item => `<article class="material-card">
      <div class="material-top"><span class="tag ${item.tone}">${item.topic}</span>${savedButton(item.id)}</div>
      <h2><a href="#article/${item.id}">${item.title}</a></h2>
      <p>${item.summary}</p>
      <a class="text-link" href="#article/${item.id}" aria-label="Читать «${item.title}»">Читать ${arrow}</a>
    </article>`).join("")}</div>`;
}

function library() {
  return page("Материалы", "Три пробные карточки о том, как мы относимся к себе и друг к другу.", `
    <div class="filters" role="group" aria-label="Тема материалов">
      ${["", ...topics].map(label => `<button class="chip" data-topic="${label}" aria-pressed="${topic === label}">${label || "Все темы"}</button>`).join("")}
    </div>
    ${materialCards(materials.filter(item => !topic || item.topic === topic))}
    ${feedback("materials")}`);
}

function article(item) {
  return page(item.title, item.summary, `
    <article class="panel reading">
      ${item.body.map(text => `<p>${text}</p>`).join("")}
      <p class="prompt">${item.prompt}</p>
      <div class="article-actions"><a class="text-link" href="#materials"><span aria-hidden="true">←</span> К материалам</a>${savedButton(item.id)}</div>
    </article>${feedback("materials")}`, item.topic);
}

function saved() {
  const items = materials.filter(item => currentSaves().includes(item.id));
  const status = {
    local: "Закладки доступны в этом браузере.",
    connecting: "Загружаем закладки из Telegram.",
    online: "Эти закладки также видны в команде /saved.",
    offline: "Закладки Telegram недоступны. Повтори подключение внизу страницы."
  };
  return page("Сохранённое", status[connectionState], items.length ? materialCards(items) : connectionState === "local" || connectionState === "online" ? `
    <div class="panel empty"><h2>Здесь пока пусто</h2><p>Нажми на значок закладки рядом с материалом, чтобы вернуться к нему позже.</p>
    <a class="button primary" href="#materials">К материалам ${arrow}</a></div>` : "");
}

function questionPage() {
  const { question, label } = today();
  return page("Вопрос дня", "", `
    <div class="panel question-detail"><span class="tile-icon white" aria-hidden="true">✳</span>
      <p class="eyebrow">${label}</p><h2>${question}</h2>
      <p>Повод начать разговор. Скопируй вопрос, если захочешь задать его в чате.</p>
      <button class="button primary" data-copy="question">Скопировать вопрос</button>
    </div>${feedback("question")}`);
}

function contact() {
  return page("Связь с командой", "Подготовь черновик сообщения администрации. В демо его можно скопировать.", `
    <div class="panel contact">
      <label for="message-type">Тема сообщения</label>
      <select id="message-type">
        <option>Предложение</option><option>Вопрос по сообществу</option><option>Сообщить о проблеме</option>
      </select>
      <label for="message-text">Сообщение</label>
      <textarea id="message-text" rows="5" maxlength="2000" placeholder="Что хочется передать команде?"></textarea>
      <button class="button primary" data-copy="draft" disabled>Скопировать черновик</button>
    </div>${feedback("contact")}`);
}

function results() {
  const ratings = Object.values(state.feedback);
  const yes = ratings.filter(value => value === "yes").length;
  return page("Итоги теста", "Здесь видны последние оценки каждого сценария в этом браузере.", `
    <div class="panel">
      <p class="score">Помогло <strong>${yes}</strong><span>Не помогло <strong>${ratings.length - yes}</strong></span></p>
      <dl class="results">${paths.map(id => `<div><dt>${feedbackTitles[id]}</dt><dd>${({ yes: "Помогло", no: "Не помогло" })[state.feedback[id]] ?? "Без оценки"}</dd></div>`).join("")}</dl>
    </div>`);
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
    contact,
    results
  };
  const current = Object.hasOwn(screens, view) ? view : "home";
  main.innerHTML = screens[current]();
  const active = ({ route: "sections", article: "materials" })[current] ?? current;
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  updateStorageStatus();
  if (current === "contact") {
    document.querySelector("#message-type").value = draft.type;
    document.querySelector("#message-text").value = draft.text;
    updateCopyButton();
  }
  document.title = `${main.querySelector("h1").textContent.replace(/\s+/g, " ").trim()} · Лис-проводник`;
  if (focus) {
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function currentSaves() {
  return connectionState === "local" ? state.saves : remoteSaves ?? [];
}

function updateStorageStatus() {
  const count = document.querySelector("#saved-count");
  count.textContent = currentSaves().length;
  count.hidden = !currentSaves().length;
  document.querySelector("#storage-status").textContent = {
    local: "Локальное демо · закладки в браузере",
    connecting: "Подключаем закладки Telegram",
    online: "Закладки синхронизируются с Telegram",
    offline: syncError || "Закладки Telegram недоступны"
  }[connectionState];
  document.querySelector("#sync-retry").hidden = connectionState !== "offline";
}

async function syncBookmarks(method = "GET", id) {
  if (syncBusy || connectionState === "local") return;
  syncBusy = true;
  try {
    bookmarkClient ??= await createBookmarkClient();
    if (bookmarkClient) {
      const received = await bookmarkClient(method, id);
      remoteSaves = materials.filter(item => received.includes(item.id)).map(item => item.id);
      connectionState = "online";
      if (method !== "GET") notify(method === "PUT" ? "Материал сохранён в Telegram." : "Закладка удалена.");
    } else {
      connectionState = "local";
    }
  } catch (error) {
    connectionState = "offline";
    syncError = error instanceof TypeError || error.name === "TimeoutError"
      ? "Связь с Лисом прервалась. Повтори подключение."
      : error.message;
    if (method !== "GET") notify(syncError);
  } finally {
    syncBusy = false;
    if (/^#(?:saved|materials|article)(?:\/|$)/.test(location.hash)) {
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

function updateCopyButton() {
  document.querySelector('[data-copy="draft"]').disabled = !draft.text.trim();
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
  const { topic: chosenTopic, save, rate, copy } = button.dataset;
  if (chosenTopic !== undefined) {
    topic = chosenTopic;
    render();
    main.querySelector('[data-topic][aria-pressed="true"]').focus();
  }
  if (save) {
    if (connectionState === "online") {
      await syncBookmarks(currentSaves().includes(save) ? "DELETE" : "PUT", save);
      return;
    }
    if (connectionState !== "local") return;
    const wasSaved = state.saves.includes(save);
    state.saves = wasSaved ? state.saves.filter(id => id !== save) : [...state.saves, save];
    if (persist()) notify(wasSaved ? "Материал убран из сохранённого." : "Материал сохранён.");
    render();
    (main.querySelector(`[data-save="${save}"]`) ?? main.querySelector("[data-save]") ?? main).focus();
  }
  if (rate) {
    const id = button.closest("[data-feedback]").dataset.feedback;
    state.feedback[id] = rate;
    for (const option of button.closest("[data-feedback]").querySelectorAll("button")) {
      option.setAttribute("aria-pressed", option === button);
    }
    if (persist()) notify("Оценка сохранена. Спасибо!");
  }
  if (copy) {
    const text = copy === "question" ? main.querySelector(".question-detail h2").textContent : `${draft.type}\n\n${draft.text.trim()}`;
    const copied = await copyText(text);
    notify(copied ? "Скопировано." : "Буфер недоступен. Текст можно выделить и скопировать вручную.");
  }
});

main.addEventListener("input", event => {
  if (event.target.id === "message-text") {
    draft.text = event.target.value;
    updateCopyButton();
  }
  if (event.target.id === "message-type") draft.type = event.target.value;
});

document.querySelector(".skip").addEventListener("click", event => {
  event.preventDefault();
  main.focus();
});
window.addEventListener("hashchange", () => render(true));
document.querySelector("#sync-retry").addEventListener("click", () => { void syncBookmarks(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && bookmarkClient) void syncBookmarks();
});
render();
void syncBookmarks();
