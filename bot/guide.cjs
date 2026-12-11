"use strict";

const { mascotName, sections, topics, materials, today } = require("../docs/content.js");
const { communityProgress } = require("../docs/progression.js");
const { editPoll, managePoll, pollPage, setPoll } = require("./engagement.cjs");
const { directLaunchUrl, launchUrl } = require("./public-proxy.cjs");
const { mascotKey } = require("./mascot.cjs");
const { availableArticles } = require("./editorial.cjs");

const menu = [
  ["start", "Главное меню", "home"],
  ["onboarding", "Первые шаги и мой прогресс", "onboarding"],
  ["sections", "Разделы сообщества", "sections"],
  ["materials", "Подборка материалов", "materials"],
  ["saved", "Мои закладки", "saved"],
  ["question", "Вопрос дня", "question"],
  ["poll", "Опросы сообщества", "poll"],
  ["profile", "Мой профиль и статистика", "profile"],
  ["events", "Ближайшие встречи", "events"],
  ["my_events", "Мои записи на встречи", "my_events"],
  ["suggest", "Предложение команде и его статус", "suggestions"],
  ["contact", "Связь с командой", "contact"],
  ["privacy", "Мои данные", "privacy"],
  ["help", "Что умеет Лис", "help"]
];

const commandScreens = new Map([...menu.map(([name, , page]) => [name, page]), ["admin", "admin"], ["id", "id"], ["cancel", "draft_cancel"], ["poll_admin", "poll_admin"]]);
const botCommands = menu.map(([command, description]) => ({ command, description }));

const startScreens = new Map([
  ["onboarding", "onboarding"], ["sections", "sections"], ["question", "question"],
  ["events", "events"], ["my_events", "my_events"], ["saved", "saved"], ["suggest", "suggestions"],
  ["poll", "poll"], ["profile", "profile"],
  ...materials.map(item => [`material_${item.id}`, `article:${item.id}`])
]);

const steps = [
  { id: "rules", title: "Познакомиться с правилами", text: "Для знакомства начни с закрепа. Спроси согласие, прежде чем писать человеку в личку, и сохраняй чужие истории внутри чата.", url: "rulesUrl", label: "Открыть правила" },
  { id: "pick", title: "Найти материал по теме", text: "Загляни в подборку и выбери карточку по теме, которая тебе сейчас близка. Её можно сохранить в /saved.", next: "materials", label: "Посмотреть материалы" },
  { id: "say_hi", title: "Выбрать, с чего начать разговор", text: "Можно представиться в чате или начать с короткого ответа на вопрос дня. Участвовать можно в своём темпе.", next: "question", label: "Вопрос дня", url: "chatUrl", urlLabel: "Открыть чат" }
];

const PAGE_SIZE = 6;
const button = (text, callback_data) => ({ text, callback_data });
const link = (text, url) => ({ text, url });
const back = (page = "home", text = "← Главное меню") => [button(text, page)];
const screen = (text, rows = [back()]) => ({ text, rows });

function parseEvent(text) {
  const [title, date, ...details] = text.split(/\r?\n/).map(line => line.trim());
  const match = date?.match(/^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}) ([+-]\d{2}:\d{2})$/);
  if (!title || title.length > 72 || !match) return { error: "Нужны название до 72 символов и дата в указанном формате." };

  const [, day, month, year, hour, minute, offset] = match;
  const local = `${year}-${month}-${day}T${hour}:${minute}:00`;
  const utc = new Date(`${local}Z`);
  const startsAt = Date.parse(`${local}${offset}`);
  if (Number.isNaN(startsAt) || Number.isNaN(utc.valueOf()) || !utc.toISOString().startsWith(local)
      || Number(hour) > 23 || startsAt <= Date.now()) {
    return { error: "Проверь календарную дату и часовой пояс. Встреча должна быть в будущем." };
  }

  let url = null;
  if (details.at(-1)?.match(/^https?:\/\//i)) {
    url = details.pop();
    const parsed = URL.parse(url);
    if (parsed?.protocol !== "https:" || parsed.username || parsed.password || url.length > 512) {
      return { error: "Для ссылки встречи нужен HTTPS-адрес длиной до 512 символов." };
    }
  }
  const description = details.join("\n").trim();
  if (!description || description.length > 1000) {
    return { error: "Добавь описание встречи от 1 до 1000 символов." };
  }
  return { title, startsAt, description, url };
}

function eventInput(config) {
  const exampleDate = new Date(Date.now() + 7 * 86400000);
  const format = new Intl.DateTimeFormat("ru", {
    timeZone: config.timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
    timeZoneName: "longOffset", hourCycle: "h23"
  });
  const parts = Object.fromEntries(format.formatToParts(exampleDate).map(({ type, value }) => [type, value]));
  const offset = parts.timeZoneName.replace(/^\D+/, "") || "+00:00";
  const sign = /[-−]/.test(parts.timeZoneName) ? "-" : "+";
  const offsetDigits = offset.replace(/^[+-]/, "");
  return `Пришли одним сообщением название, дату с часовым поясом, описание и при необходимости ссылку. Например:\n\nВечер знакомств\n${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute} ${sign}${offsetDigits}\nВстретимся в голосовом чате, чтобы познакомиться.\n\nДля отмены отправь /cancel.`;
}

function paginate(items, page, offset, itemButton) {
  const rows = items.slice(0, PAGE_SIZE).map(item => [itemButton(item)]);
  const navigation = [];
  if (offset > 0) navigation.push(button("← Назад", `${page}:${offset - PAGE_SIZE}`));
  if (items.length > PAGE_SIZE) navigation.push(button("Дальше →", `${page}:${offset + PAGE_SIZE}`));
  if (navigation.length) rows.push(navigation);
  return rows;
}

function displayDate(startsAt, config) {
  return new Intl.DateTimeFormat("ru", {
    timeZone: config.timeZone, dateStyle: "medium", timeStyle: "short"
  }).format(startsAt);
}

function eventCard(event, admin, config, registered = false) {
  const origin = admin ? back("admin_events", "← Управление встречами") : back("events", "← Встречи");
  if (!event) return screen("Встреча не найдена.", [origin]);
  const active = !event.cancelled_at && event.starts_at > Date.now();
  const state = event.cancelled_at ? "Встреча отменена."
    : !active ? "Время встречи уже наступило."
    : event.joined ? "Ты записан." : "Запись открыта.";
  const date = `${displayDate(event.starts_at, config)} (${config.timeZone})`;
  const rows = [];
  if (admin) {
    if (active) rows.push([button("Отменить встречу", `event_confirm_cancel:${event.id}`)]);
  } else if (active) {
    rows.push([event.joined ? button("Отменить мою запись", `event_leave:${event.id}`) : button("Записаться", `event_join:${event.id}`)]);
  }
  if (event.url && !event.cancelled_at && (event.joined || admin)) rows.push([link("Открыть ссылку встречи", event.url)]);
  rows.push(origin);
  const goodbye = registered ? "\n\n🦊 Увидимся!" : "";
  return screen(`${event.title}\n${date}\n\n${event.description}\n\n${state} Записалось: ${event.attendees}.${goodbye}`, rows);
}

function eventList(page, offset, context) {
  const { store, user, config } = context;
  const personal = page === "my_events";
  const admin = page === "admin_events";
  const items = personal ? store.myEvents(user, offset, PAGE_SIZE + 1) : store.events(offset, PAGE_SIZE + 1);
  const rows = paginate(items, page, offset, event => {
    const prefix = event.cancelled_at ? "Отменена · " : "";
    return button(`${prefix}${event.title} · ${displayDate(event.starts_at, config)}`, `${admin ? "admin_event" : "event"}:${event.id}`);
  });
  if (personal) rows.push([button("Все встречи", "events")]);
  else if (!admin) rows.push([button("Мои записи", "my_events")]);
  rows.push(admin ? back("admin", "← Панель команды") : back());
  const title = personal ? "Твои записи" : "Ближайшие встречи";
  const message = items.length ? "Выбери встречу, чтобы посмотреть детали." :
    personal ? "На этой странице записей пока нет." : "На этой странице встреч пока нет.";
  return screen(`${title}\n\n${message}`, rows);
}

function suggestions(page, offset, context) {
  const { store, user } = context;
  const admin = page === "inbox";
  const items = admin ? store.pendingSuggestions(offset, PAGE_SIZE + 1) : store.mySuggestions(user, offset, PAGE_SIZE + 1);
  const rows = paginate(items, page, offset, item => button(
    `#${item.id} · ${item.reviewed_at ? "Рассмотрено" : "На рассмотрении"}`,
    `${admin ? "review" : "suggestion"}:${item.id}`
  ));
  if (!admin) rows.unshift([button("Написать предложение", "suggest_begin")]);
  rows.push(admin ? back("admin", "← Панель команды") : back());
  return screen(admin
    ? `Предложения на рассмотрении\n\n${items.length ? "Выбери сообщение." : "На этой странице предложений пока нет."}`
    : "Предложения команде\n\nРасскажи, чего тебе не хватает в сообществе или в самом Лисе. Статус появится здесь.", rows);
}

function suggestionCard(item, admin) {
  const rows = [];
  if (admin && item && !item.reviewed_at) rows.push([button("Отметить рассмотренным", `review_done:${item.id}`)]);
  rows.push(admin ? back("inbox", "← Входящие") : back("suggestions", "← Мои предложения"));
  if (!item) return screen("Предложение не найдено.", rows);
  const status = item.reviewed_at ? "Рассмотрено" : "На рассмотрении";
  return screen(`Предложение #${item.id} · ${status}\n\n${item.body}`, rows);
}

function articleList(items, route, offset, text) {
  return screen(text, [...paginate(items.slice(offset, offset + PAGE_SIZE + 1), route, offset,
    item => button(item.title, `article:${item.id}`)), back("materials", "← Материалы")]);
}

function onboarding(store, user) {
  const completed = store.completed(user);
  const count = steps.filter(step => completed.includes(step.id)).length;
  const rows = steps.map(step => [button(`${completed.includes(step.id) ? "✓ " : ""}${step.title}`, `step:${step.id}`)]);
  return screen(`Первые шаги · ${count} из ${steps.length}\n\n${count === steps.length ? "Все шаги пройдены. Загляни на ближайшую встречу или выбери вопрос дня." : "Выбери любой шаг и отметь его, когда закончишь. Прогресс сохранится."}`, [...rows, back()]);
}

function profilePage({ user, store, firstName }) {
  const profile = store.profile(user);
  const progress = communityProgress(profile);
  const earned = progress.achievements.filter(item => item.earned);
  const name = typeof firstName === "string"
    ? firstName.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 64).toWellFormed()
    : "";
  const filled = progress.next
    ? Math.floor(10 * (progress.points - progress.minimum) / (progress.next - progress.minimum)) : 10;
  const parts = [];
  const entities = [];
  let offset = 0;
  const line = (text, bold = false) => {
    if (bold) entities.push({ type: "bold", offset, length: text.length });
    parts.push(text);
    offset += text.length + 1;
  };
  line("🦊 Мой профиль", true);
  line(name ? `Привет, ${name}! Вот твой прогресс в сообществе.` : "Вот твой прогресс в сообществе.");
  line("");
  line(`🌿 Уровень ${progress.level} · ${progress.title}`, true);
  line(`${"▰".repeat(filled)}${"▱".repeat(10 - filled)}  Опыт · ${progress.points}`);
  line(progress.next ? `До следующего уровня — ещё ${progress.next - progress.points} опыта.` : "Ты на высшем уровне.");
  line("");
  line("🐾 Участие", true);
  line(`Первые шаги — ${profile.steps} из ${steps.length} · опросы — ${profile.polls}`);
  line(`Ближайшие встречи — ${profile.meetings} · закладки — ${profile.bookmarks}`);
  line(`Опыт из чата — ${profile.chatXp} · сообщений с опытом — ${profile.messages}`);
  line(`Опыт от команды — ${profile.grantXp}`);
  line("");
  line(`🏅 Достижения · ${earned.length} из ${progress.achievements.length}`, true);
  if (earned.length) line(earned.map(item => item.title).join(" · "));
  else line("Первое достижение ждёт тебя в опросах, закладках или на встрече.");
  if (profile.recentGrants.length) {
    line("");
    line("🤍 Последние начисления от команды", true);
    for (const { points, reason } of profile.recentGrants) line(`+${points} · ${reason}`);
  }
  return {
    ...screen(parts.join("\n"), [[button("Опросы", "poll"), button("Мои закладки", "saved")], back()]),
    entities
  };
}

function showPage(name, context) {
  const { user, store, config, admin } = context;
  const [page, id, position] = name.split(":");
  const number = Number(id);
  const validId = Number.isSafeInteger(number) && number > 0;
  const offset = validId && number % PAGE_SIZE === 0 ? number : 0;

  if (["admin", "admin_events", "admin_event", "event_begin", "event_confirm_cancel", "event_cancel",
    "inbox", "review", "review_done", "stats"].includes(page) && !admin) {
    return screen("Эта функция доступна команде.");
  }

  switch (page) {
    case "home": {
      store.join(user);
      const rows = [
        [button("Первые шаги", "onboarding"), button("Вопрос дня", "question")],
        [button("Опросы", "poll"), button("Мой профиль", "profile")],
        [button("Материалы", "materials"), button("Мои закладки", "saved")],
        [button("Встречи", "events"), button("Мои записи", "my_events")],
        [button("Разделы", "sections"), button("Предложение команде", "suggestions")]
      ];
      if (config.webAppUrl) rows.push([{ text: "Открыть мини-приложение", web_app: { url: launchUrl(config, user) } }]);
      if (admin) rows.push([button("Панель команды", "admin")]);
      return screen(`🦊 Привет! Я ${mascotName}. Рад, что ты здесь. Чем займёмся?`, rows);
    }
    case "help":
      return screen(`Команды Инея\n\n${(config.commandMenu ?? botCommands).map(({ command, description }) =>
        `/${command} — ${description}`).join("\n") || "Открой /start, чтобы перейти в главное меню."}`);
    case "id":
      return screen(`Твой Telegram ID: ${user}`);
    case "profile":
      return profilePage(context);
    case "poll":
      return pollPage(context, id === undefined ? undefined : validId ? number : 0);
    case "vote":
      return validId && /^[0-5]$/.test(position)
        ? pollPage(context, number, Number(position))
        : pollPage(context, undefined, undefined, "Голосование по этой кнопке завершилось.\n\n");
    case "poll_admin":
      return managePoll(context);
    case "poll_edit":
      return editPoll(context);
    case "poll_open":
      return managePoll(context, "open", validId ? number : undefined);
    case "poll_confirm_close":
      return managePoll(context, "confirm_close", validId ? number : undefined);
    case "poll_close":
      return managePoll(context, "close", validId ? number : undefined);
    case "onboarding":
      return onboarding(store, user);
    case "step":
    case "step_done": {
      const step = steps.find(entry => entry.id === id);
      if (!step) return onboarding(store, user);
      if (page === "step_done") {
        store.join(user);
        store.complete(user, step.id);
        return onboarding(store, user);
      }
      const rows = [];
      if (step.next) rows.push([button(step.label, step.next)]);
      if (step.url && config[step.url]) rows.push([link(step.urlLabel ?? step.label, config[step.url])]);
      if (!store.completed(user).includes(step.id)) rows.push([button("Отметить шаг выполненным", `step_done:${id}`)]);
      return screen(`${step.title}\n\n${step.text}`, [...rows, back("onboarding", "← Первые шаги")]);
    }
    case "sections":
      return screen("Выбери, зачем ты сегодня заглянул.", [...sections.map(section => [button(section.title, `route:${section.id}`)]), back()]);
    case "route": {
      const section = sections.find(item => item.id === id);
      if (!section) return showPage("sections", context);
      const details = section.steps.map(([label, detail], index) => `${index + 1}. ${label}\n${detail}`);
      const rows = [[button(section.action, section.next)]];
      if (id === "first") rows.unshift([button("Начать с первых шагов", "onboarding")]);
      if (id === "talk" && config.chatUrl) rows.unshift([link("Открыть чат сообщества", config.chatUrl)]);
      return screen([section.title, ...details].join("\n\n"), [...rows, back("sections", "← Разделы")]);
    }
    case "materials":
      return screen("Материалы\n\nВыбери близкую тему.", [...topics.map((topic, index) => [button(topic, `topic:${index}`)]), back()]);
    case "topic": {
      const topic = topics[number];
      const start = /^\d+$/.test(position) && Number.isSafeInteger(Number(position)) ? Number(position) : 0;
      return topic ? articleList(availableArticles(store, config).filter(item => item.topic === topic),
        `topic:${number}`, start, topic) : showPage("materials", context);
    }
    case "saved": {
      const saved = store.bookmarks(user);
      const items = availableArticles(store, config).filter(item => saved.includes(item.id));
      return articleList(items, "saved", offset, items.length ? "Твои закладки" : "Пока нет закладок. Сохрани карточку прямо из подборки.");
    }
    case "article":
    case "save":
    case "unsave": {
      const item = availableArticles(store, config).find(material => material.id === id);
      if (!item) return showPage("materials", context);
      let confirmation;
      if (page !== "article") {
        store.join(user);
        const changed = store.saveArticle(user, id, page === "save");
        if (changed && page === "save") confirmation = "🦊 Сохранил! Статью можно найти в «Моих закладках» или через /saved.";
      }
      const saved = store.bookmarks(user).includes(id);
      const rows = [[saved ? button("✓ Убрать закладку", `unsave:${id}`) : button("Сохранить", `save:${id}`)]];
      if (item.source && config.webAppUrl && context.appAvailable) {
        rows.push([link("Читать полную статью", directLaunchUrl(config, context.username, user, `article_${item.id}`))]);
      }
      return screen([confirmation, item.title, ...(item.body.length ? item.body : [item.summary]), item.prompt].filter(Boolean).join("\n\n"),
        [...rows, back("saved", "← Мои закладки"), back("materials", "← Материалы")]);
    }
    case "question": {
      const { question, label } = today(new Date(), config.timeZone);
      const rows = [[{ text: "Скопировать вопрос", copy_text: { text: question } }]];
      if (config.chatUrl) rows.push([link("Открыть чат сообщества", config.chatUrl)]);
      return screen(`✳ Вопрос дня · ${label}\n\n${question}`, [...rows, back()]);
    }
    case "contact": {
      const rows = [[button("Написать предложение", "suggest_begin")]];
      if (config.contact) rows.push([link("Открыть личный чат с командой", `https://t.me/${config.contact}`)]);
      return screen("Связь с командой", [...rows, back()]);
    }
    case "events":
    case "my_events":
    case "admin_events":
      return eventList(page, offset, context);
    case "event":
    case "admin_event":
    case "event_join":
    case "event_leave": {
      let registered = false;
      if (validId && (page === "event_join" || page === "event_leave")) {
        store.join(user);
        const changed = store.setRegistration(user, number, page === "event_join");
        registered = changed && page === "event_join";
      }
      return eventCard(validId && store.getEvent(number, user), page === "admin_event", config, registered);
    }
    case "suggestions":
    case "inbox":
      return suggestions(page, offset, context);
    case "suggestion": {
      const item = validId && store.getSuggestion(number);
      return suggestionCard(item?.user_id === user ? item : undefined, false);
    }
    case "suggest_begin":
      store.join(user);
      store.startDraft(user, "suggestion");
      return screen("Напиши предложение одним текстовым сообщением, до 1000 символов. Команда увидит его в панели Инея. Для отмены отправь /cancel.", [back("draft_cancel", "Отмена")]);
    case "draft_cancel":
      store.cancelDraft(user);
      return screen("Ввод отменён.", [[button("Мои предложения", "suggestions")], back()]);
    case "privacy":
      return screen("В профиле хранятся твой Telegram ID, прогресс, история начислений, закладки, записи на встречи и предложения. Для настроения Инея хранится счётчик реплик за текущий день. После закрытия опроса сохраняются общие итоги и число участий. Данные профиля можно удалить. Решения модераторов хранятся отдельно.", [
        [button("Удалить мои данные", "privacy_confirm")], back()
      ]);
    case "privacy_confirm":
      return screen("Удалить прогресс, историю начислений, голоса, закладки, записи и предложения? Это действие нельзя отменить.", [
        [button("Подтвердить удаление", "privacy_delete")], back("privacy", "← Отмена")
      ]);
    case "privacy_delete":
      store.deleteUser(user, mascotKey(config, user));
      return screen("Данные профиля удалены.");
    case "admin":
      return screen("Панель команды", [
        [button("Создать встречу", "event_begin"), button("Управление встречами", "admin_events")],
        [button("Статьи", "ed:open"), button("Предложения", "inbox")],
        [button("Управление опросами", "poll_admin"), button("Итоги теста", "stats")], back()
      ]);
    case "stats": {
      const result = store.stats(steps.length);
      return screen([
        "Итоги теста", "", `Пользователей в базе: ${result.users}`, `Завершили все первые шаги: ${result.onboarded}`,
        `Закладок: ${result.bookmarks}`, `Записей на ближайшие встречи: ${result.registrations}`,
        `Предложений на рассмотрении: ${result.pending}`, `Предложений рассмотрено: ${result.reviewed}`
      ].join("\n"), [back("admin", "← Панель команды")]);
    }
    case "event_begin":
      store.join(user);
      store.startDraft(user, "event");
      return screen(eventInput(config), [back("draft_cancel", "Отмена")]);
    case "event_confirm_cancel": {
      const event = validId && store.getEvent(number, user);
      if (!event || event.cancelled_at || event.starts_at <= Date.now()) return eventCard(event, true, config);
      return screen(`Отменить встречу «${event.title}»? У записавшихся она появится как отменённая в /my_events.`, [
        [button("Подтвердить отмену", `event_cancel:${number}`)], back(`admin_event:${number}`, "← К встрече")
      ]);
    }
    case "event_cancel":
      if (validId) store.cancelEvent(number);
      return eventCard(validId && store.getEvent(number, user), true, config);
    case "review":
    case "review_done":
      if (validId && page === "review_done") store.reviewSuggestion(number);
      return suggestionCard(validId && store.getSuggestion(number), true);
    default:
      return screen("Выбери команду из меню или отправь /start.");
  }
}

function consumeText(message, updateId, context) {
  const { user, store, admin, config } = context;
  const text = message.text?.trim();
  if (!text || text.startsWith("/")) return undefined;
  const eventKey = `${message.date}:${updateId}`;
  const duplicateSuggestion = store.suggestionFrom(user, message.message_id);
  if (duplicateSuggestion) return showPage(`suggestion:${duplicateSuggestion.id}`, context);
  const duplicateEvent = admin && store.eventFrom(eventKey);
  if (duplicateEvent) return showPage(`admin_event:${duplicateEvent.id}`, context);

  const draft = store.draft(user);
  if (draft === "poll" && admin) return setPoll(text, message.message_id, context);
  if (draft === "suggestion") {
    if (text.length > 1000) return screen("Предложение слишком длинное. Сократи его до 1000 символов или отправь /cancel.", [back("draft_cancel", "Отмена")]);
    const id = store.createSuggestion(user, message.message_id, text);
    if (!id) return screen("У тебя уже три предложения на рассмотрении. Дождись ответа команды.", [back("suggestions", "Мои предложения")]);
    return showPage(`suggestion:${id}`, context);
  }
  if (draft === "event" && admin) {
    const event = parseEvent(text);
    if (event.error) return screen(`${event.error}\n\n${eventInput(config)}`, [back("draft_cancel", "Отмена")]);
    const id = store.createEvent(user, eventKey, event);
    return showPage(`admin_event:${id}`, context);
  }
  return undefined;
}

module.exports = { botCommands, commandScreens, startScreens, consumeText, showPage, parseEvent };
