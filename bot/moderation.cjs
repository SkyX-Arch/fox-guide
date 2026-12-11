"use strict";

const { isAdmin, humanAdministrator } = require("./team.cjs");
const { pollLink } = require("./engagement.cjs");
const moderationMenu = {
  warn: "Выдать предупреждение",
  warns: "Посмотреть предупреждения",
  unwarn: "Снять предупреждение",
  modinfo: "Посмотреть сводку по участнику",
  mute: "Выдать мут",
  unmute: "Снять мут",
  ban: "Заблокировать участника",
  unban: "Снять блокировку",
  kick: "Исключить участника",
  modexempt: "Добавить исключение из допуска",
  modunexempt: "Убрать исключение из допуска",
  modpoll: "Поделиться открытым опросом",
  modsettings: "Настройки модерации",
  modrules: "Настроить допуск по правилам",
  modinvite: "Создать приглашение с заявкой",
  xp: "Начислить опыт участнику",
  chatid: "Узнать ID группы"
};
const privateModerationCommands = new Set(["modinfo", "warns"]);
const sanctions = new Set(["warn", "unwarn", "mute", "unmute", "ban", "unban", "kick", "modexempt", "modunexempt"]);
const settingsCommands = new Set(["chatid", "modsettings", "modrules", "modinvite", "modpoll"]);
const groupTypes = new Set(["group", "supergroup"]);
const permissions = [
  "can_send_messages", "can_send_audios", "can_send_documents", "can_send_photos",
  "can_send_videos", "can_send_video_notes", "can_send_voice_notes", "can_send_polls",
  "can_send_other_messages", "can_add_web_page_previews", "can_react_to_messages",
  "can_change_info", "can_invite_users", "can_pin_messages", "can_manage_topics", "can_edit_tag"
];

const can = (member, permission) => member.status === "creator" || Boolean(member[permission]);
const unixNow = () => Math.floor(Date.now() / 1000);
const minuteMs = 60000;
const dayMs = 1440 * minuteMs;
const muteUnits = { м: 1, мин: 1, m: 1, ч: 60, h: 60, д: 1440, d: 1440 };
const singleLine = value => value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").replace(/\s+/gu, " ").trim();

function rulesUrl(text) {
  const url = URL.parse(text);
  return url?.protocol === "https:" && !url.username && !url.password && text.length <= 512 ? url.href : null;
}

async function sendRules(request, rules, api) {
  await api("sendMessage", {
    chat_id: request.user_chat_id,
    text: "Перед вступлением прочитай правила сообщества и подтверди, что согласен с ними.",
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [
      [{ text: "Читать правила", url: rules.rules_url }],
      [{ text: "Я согласен", callback_data: `gate:${request.chat.id}:${request.date}:${rules.revision}` }]
    ] }
  });
}

async function handleJoin(request, api, config, store) {
  const chat = request.chat.id;
  if (chat !== config.modChatId || request.from.is_bot) return;
  if (request.query_id) {
    await api("answerChatJoinRequestQuery", { chat_join_request_query_id: request.query_id, result: "queue" });
    return;
  }
  const rules = store.modSettings(chat);
  if (!rules?.rules_url) return;

  const user = request.from.id;
  if (store.exempt(chat, user) || store.accepted(chat, user, rules.revision)) {
    await api("approveChatJoinRequest", { chat_id: chat, user_id: user });
    store.clearJoinRequest(chat, user);
    return;
  }
  if (unixNow() - request.date >= 290) return;
  store.setJoinRequest(chat, user, request.user_chat_id, request.date, rules.revision);
  await sendRules(request, rules, api);
}

async function handleConsent(callback, api, config, store) {
  const match = callback.data.match(/^gate:(-\d+):(\d+):(\d+)$/);
  const [, id, date, revision] = match ?? [];
  const chat = Number(id);
  const user = callback.from?.id;
  const reply = (text, show_alert) => api("answerCallbackQuery", { callback_query_id: callback.id, text, show_alert });

  if (chat !== config.modChatId || !callback.message?.chat || !Number.isSafeInteger(user)) {
    return reply("Эта кнопка больше не действует.", true);
  }
  const pending = store.joinRequest(chat, user);
  const rules = store.modSettings(chat);
  if (!pending || pending.user_chat_id !== callback.message.chat.id || pending.requested_at !== Number(date) ||
      pending.revision !== Number(revision) || !rules?.rules_url || rules.revision !== Number(revision)) {
    return reply("Открой актуальное сообщение о вступлении или обратись к команде.", true);
  }
  store.acceptRules(chat, user, rules.revision);
  try {
    await api("approveChatJoinRequest", { chat_id: chat, user_id: user });
  } catch (error) {
    if (![400, 403].includes(error.code)) throw error;
    return reply("Согласие сохранено. Допуск в чат проверит команда.", true);
  }
  store.clearJoinRequest(chat, user);
  await reply("Правила приняты. Добро пожаловать!");
  await api("editMessageText", {
    chat_id: pending.user_chat_id,
    message_id: callback.message.message_id,
    text: "Правила приняты. Добро пожаловать в сообщество!"
  });
}

function targetFrom(message, argument) {
  const reply = message.reply_to_message;
  if (reply && !reply.sender_chat && Number.isSafeInteger(reply.from?.id) && reply.from.id > 0) {
    return { user: reply.from.id, identity: reply.from, remainder: argument };
  }
  const [id] = argument.split(/\s+/, 1);
  const number = Number(id);
  return /^\d+$/.test(id) && Number.isSafeInteger(number) && number > 0
    ? { user: number, remainder: argument.slice(id.length).trim() }
    : {};
}

function moderatorSubject(target, member) {
  const verified = member?.user?.id === target.user ? member.user : null;
  const identity = verified?.first_name ? verified : target.identity ?? verified;
  const handle = (verified ?? identity)?.username;
  const username = typeof handle === "string" && /^[A-Za-z0-9_]{1,32}$/.test(handle) ? handle : "";
  const fullName = singleLine([identity?.first_name, identity?.last_name]
    .filter(part => typeof part === "string").join(" "));
  const name = fullName.length > 120 ? `${fullName.slice(0, 119).toWellFormed()}…` : fullName;
  const label = [name, username && `@${username}`].filter(Boolean).join(" · ") || `Участник · ID ${target.user}`;
  const url = verified && username ? `https://t.me/${username}` : identity ? `tg://user?id=${target.user}` : null;
  return { label, url };
}

function muteTime(token) {
  if (/^[+-]?\d+$/.test(token)) return Number(token);
  if (/^(?:\d+(?:мин|[мчдmhd]))+$/iu.test(token)) {
    let minutes = 0;
    for (const [, value, unit] of token.toLowerCase().matchAll(/(\d+)(мин|[мчдmhd])/gu)) {
      minutes += Number(value) * muteUnits[unit];
    }
    return minutes;
  }
  return /^[+-]?\d+(?:[.,]\d+)?(?:мин|[мчдmhd])/iu.test(token) ? NaN : null;
}

function durationLabel(minutes) {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const rest = minutes % 60;
  return [days && `${days} д.`, hours && `${hours} ч.`, rest && `${rest} мин.`].filter(Boolean).join(" ");
}

function moderationDate(timestamp, config) {
  return new Intl.DateTimeFormat("ru", {
    timeZone: config.timeZone, dateStyle: "medium", timeStyle: "short"
  }).format(timestamp);
}

function warningDetails({ count, nextExpiry }, config, canMute, now) {
  const threshold = config.warnThreshold;
  const remaining = Math.max(0, threshold - count);
  const warningWord = { one: "предупреждение", few: "предупреждения", many: "предупреждений" };
  const goal = !threshold ? "Автомут выключен."
    : !canMute ? "Автомут доступен в супергруппе."
    : !remaining ? `Порог автомута достигнут (${count}/${threshold}).`
    : `До автомута — ${remaining} ${warningWord[new Intl.PluralRules("ru").select(remaining)]}.`;
  const next = nextExpiry === null ? "" : `Ближайшее снятие — ${moderationDate(nextExpiry, config)} ` +
    `(через ${durationLabel(Math.max(1, Math.ceil((nextExpiry - now) / minuteMs)))}).`;
  return [count ? `Активных предупреждений — ${count}.` : "Активных предупреждений нет.", goal, next].filter(Boolean).join("\n");
}

function subjectResponse({ label, url }, title, detail, reason = "") {
  return {
    text: `${title}\n${label}\n${detail}${reason ? `\nПричина — ${reason}` : ""}`,
    entities: [
      { type: "bold", offset: 0, length: title.length },
      ...(url ? [{ type: "text_link", offset: title.length + 1, length: label.length, url }] : [])
    ]
  };
}

async function privateModerationResponse(message, command, argument, api, config, store) {
  const chat = config.modChatId;
  const requester = message.from?.id;
  const privateChat = message.chat.type === "private";
  if (!privateModerationCommands.has(command) || !chat || config.disabledCommands?.has(command) ||
      message.sender_chat || message.from?.is_bot ||
      (privateChat ? message.chat.id !== requester : !groupTypes.has(message.chat.type) || message.chat.id !== chat)) return null;

  const member = id => api("getChatMember", { chat_id: chat, user_id: id }).catch(error => {
    if ([400, 403].includes(error.code)) return null;
    throw error;
  });
  const getActor = () => humanAdministrator(api, chat, requester);
  const canRead = actor => actor && (command !== "warns" || can(actor, "can_restrict_members"));
  const actor = await getActor();
  if (!canRead(actor)) return null;
  const target = targetFrom(privateChat ? {} : message, argument);
  if (!target.user || target.remainder) return { text: `Укажи числовой ID участника или ответь на его сообщение командой /${command} в группе.` };

  if (command === "warns") {
    const subject = moderatorSubject(target, await member(target.user));
    if (!canRead(await getActor())) return null;
    const now = Date.now();
    const supergroup = privateChat ? chat <= -1000000000000 : message.chat.type === "supergroup";
    return subjectResponse(subject, "📋 Предупреждения", warningDetails(store.warningStatus(chat, target.user, now), config, supergroup, now));
  }

  const { totals, warnings, recent } = store.moderationHistory(chat, target.user);
  const ids = [...new Set([target.user, ...recent.map(item => item.moderator_id)])];
  const people = new Map(await Promise.all(ids.map(async id => [id, id === requester ? actor : await member(id)])));
  if (!canRead(await getActor())) return null;
  const subject = moderatorSubject(target, people.get(target.user));
  const statuses = {
    creator: "владелец группы", administrator: "администратор", member: "в группе", restricted: "действуют ограничения",
    left: "вне группы", kicked: "заблокирован"
  };
  const status = statuses[people.get(target.user)?.status] ?? "статус недоступен";
  const names = {
    warn: "Предупреждение", unwarn: "Предупреждение снято", mute: "Мут", unmute: "Мут снят",
    ban: "Бан", unban: "Бан снят", kick: "Кик", modexempt: "Добавлено исключение", modunexempt: "Снято исключение"
  };
  const lines = [];
  const entities = [];
  let offset = 0;
  const line = (text, entity, prefix = "") => {
    if (entity) entities.push({ ...entity, offset: offset + prefix.length, length: text.length });
    lines.push(prefix + text);
    offset += prefix.length + text.length + 1;
  };
  const person = ({ label, url }, prefix = "") => line(label, url && { type: "text_link", url }, prefix);
  line("🦊 Сводка модерации", { type: "bold" });
  person(subject);
  line(`ID ${target.user} · ${status}`);
  line(`Варны в журнале Инея — ${warnings.count} активных, ${totals.issued} выдано.`);
  line(`Баны — ${totals.bans} · кики — ${totals.kicks} · муты — ${totals.mutes}.`);
  if (warnings.nextExpiry !== null) line(`Ближайшее снятие варна — ${moderationDate(warnings.nextExpiry, config)}.`);
  line("");
  line("Последние действия Инея", { type: "bold" });
  if (!recent.length) line("В журнале по этому участнику пока ничего нет.");
  for (const entry of recent) {
    line("");
    const action = entry.action === "warn" && entry.mute_until !== null ? "Предупреждение и автомут" : names[entry.action] ?? entry.action;
    line(`${moderationDate(entry.created_at, config)} · ${action}`, { type: "bold" });
    person(moderatorSubject({ user: entry.moderator_id }, people.get(entry.moderator_id)), "Модератор — ");
    line(`Причина — ${singleLine(entry.reason).slice(0, 500).toWellFormed() || "не указана"}`);
    if (entry.mute_until !== null) line(`Мут до ${moderationDate(entry.mute_until * 1000, config)}.`);
  }
  return { text: lines.join("\n"), entities };
}

async function applyGroupAction(command, untilDate, payload, api) {
  if (command === "ban") await api("banChatMember", payload);
  if (command === "kick") await api("banChatMember", { ...payload, until_date: unixNow() + 60 });
  if (command === "unban") await api("unbanChatMember", { ...payload, only_if_banned: true });
  if (command === "mute" || command === "unmute") {
    const lift = command === "unmute";
    await api("restrictChatMember", {
      ...payload,
      permissions: Object.fromEntries(permissions.map(name => [name, lift])),
      use_independent_chat_permissions: true,
      ...(lift ? {} : { until_date: untilDate })
    });
  }
}

async function groupCommand(message, api, config, store, username) {
  if (!groupTypes.has(message.chat?.type) || !message.text?.startsWith("/") ||
      message.sender_chat || message.from?.is_bot || !Number.isSafeInteger(message.from?.id) || message.from.id <= 0) return;
  const match = message.text.match(/^\/([a-z_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/i);
  if (!match) return;
  const command = match[1].toLowerCase();
  if (match[2] && match[2].toLowerCase() !== username.toLowerCase()) return;
  if (!settingsCommands.has(command) && !sanctions.has(command) && !privateModerationCommands.has(command) && command !== "xp") return;

  const chat = message.chat.id;
  const admin = message.from.id;
  if (command !== "chatid" && chat !== config.modChatId) return;
  const say = (text, buttons, entities) => api("sendMessage", {
    chat_id: chat, text,
    ...(buttons && { reply_markup: { inline_keyboard: buttons } }),
    ...(entities && { entities }),
    ...(message.is_topic_message ? { message_thread_id: message.message_thread_id } : {}),
    link_preview_options: { is_disabled: true }
  });
  const sayAbout = (...args) => {
    const { text, entities } = subjectResponse(...args);
    return say(text, undefined, entities);
  };

  const getActor = () => humanAdministrator(api, chat, admin);
  try {
    if (privateModerationCommands.has(command)) {
      const report = await privateModerationResponse(message, command, match[3]?.trim() ?? "", api, config, store);
      if (!report) return;
      try {
        return await api("sendMessage", { chat_id: admin, ...report, link_preview_options: { is_disabled: true } });
      } catch (error) {
        if (![400, 403].includes(error.code)) throw error;
        return say(`Открой личный чат с Инеем и отправь /start, затем повтори /${command} с ID участника.`);
      }
    }
    const actor = await getActor();
    if (!actor) return;
    if (command === "chatid") return say(`ID этого чата: ${chat}`);
    if (config.disabledCommands?.has(command)) return say("Эта команда отключена в настройках Инея.");
    const argument = match[3]?.trim() ?? "";
    if (command === "xp") {
      const target = targetFrom(message, argument);
      const { user, remainder } = target;
      const match = remainder?.match(/^(\d+)\s+([\s\S]+)$/);
      const points = Number(match?.[1]);
      const reason = match?.[2].trim();
      const maximum = config.xpManualMax ?? 100;
      if (!user || !Number.isSafeInteger(points) || points < 1 || points > maximum || !reason || reason.length > 200) {
        return say(`Ответь на сообщение командой /xp <1–${maximum}> <причина> или укажи ID перед баллами. Причина — до 200 символов.`);
      }
      if (user === admin) return say("Начислять опыт себе нельзя.");
      const recipient = await api("getChatMember", { chat_id: chat, user_id: user });
      if (recipient.user?.is_bot || !["creator", "administrator", "member", "restricted"].includes(recipient.status) ||
          (recipient.status === "restricted" && !recipient.is_member)) return say("Начислять опыт можно участникам этой группы.");
      if (!await getActor()) return;
      if (!store.grantExperience(chat, message.message_id, user, admin, points, reason)) return;
      return sayAbout(moderatorSubject(target, recipient), "🐾 Опыт начислен", `+${points} опыта. Причина появится в профиле.`);
    }
    if (command === "modpoll") {
      const poll = store.currentPoll();
      if (!poll) return say("Сейчас нет открытых опросов. Открой голосование через /poll_admin в личном чате с Инеем.");
      return say(`Открыт опрос\n\n${poll.title}`, [[
        { text: "Проголосовать", url: pollLink(username, poll.id) }
      ]]);
    }
    const managesRules = settingsCommands.has(command) || ["modexempt", "modunexempt"].includes(command);
    const permission = managesRules ? "can_invite_users" : "can_restrict_members";
    if (!can(actor, permission)) {
      return say("Для этой команды нужны соответствующие права администратора Telegram.");
    }

    const rules = store.modSettings(chat);
    if (command === "modsettings") {
      return say([
        `Допуск по правилам: ${rules?.rules_url ? `включён · версия ${rules.revision}` : "выключен"}`,
        "Настройка: /modrules <HTTPS-ссылка> · /modrules off · /modinvite",
        "Санкции: /warn · /warns · /unwarn · /mute [срок] · /unmute · /ban · /unban · /kick",
        `Срок предупреждения — ${config.warningDays ?? 7} д. Для мута можно указать, например, 30м или 2ч30м.`,
        `Мут по умолчанию: ${config.defaultMute ?? 60} мин. Автомут: ${config.warnThreshold ? `после ${config.warnThreshold} предупреждений на ${config.warningMute} мин.` : "выключен"}`,
        "Интерактив: /modpoll — поделиться открытым опросом · /xp <баллы> <причина>",
        "Анонимные жалобы: /reports",
        "Личная сводка об участнике — /modinfo.",
        "Исключения из допуска: /modexempt · /modunexempt",
        ...(config.disabledCommands?.size ? [`Отключены в настройках: ${[...config.disabledCommands].map(name => `/${name}`).join(", ")}`] : []),
        "Укажи ID или ответь на сообщение участника. Причину допиши в конце, например /mute 2ч Спам в чате."
      ].join("\n"));
    }
    if (command === "modrules") {
      if (config.gate && config.gate !== "chat") return say("Допуск управляется настройками Инея. Измени режим в окне запуска.");
      const url = argument === "off" ? null : rulesUrl(argument);
      if (argument !== "off" && !url) return say("Используй /modrules <HTTPS-ссылка> или /modrules off.");
      if (rules?.rules_url !== url) store.setRules(chat, url);
      return say(url ? "Допуск включён. Через /modinvite можно создать приглашение с заявкой." : "Допуск по правилам выключен. Открытые заявки доступны команде.");
    }
    if (command === "modinvite") {
      if (!rules?.rules_url) return say("Сначала настрой правила через /modrules.");
      const invite = await api("createChatInviteLink", { chat_id: chat, name: "Иней · допуск", creates_join_request: true });
      try {
        await api("sendMessage", { chat_id: admin, text: `Ссылка для приглашения с заявкой:\n${invite.invite_link}` });
      } catch (error) {
        await api("revokeChatInviteLink", { chat_id: chat, invite_link: invite.invite_link });
        throw error;
      }
      return say("Ссылка с заявкой отправлена тебе в личный чат.");
    }

    const target = targetFrom(message, argument);
    if (!target.user) return say("Ответь на сообщение участника или укажи его числовой ID.");
    const member = await api("getChatMember", { chat_id: chat, user_id: target.user });
    const currentActor = await getActor();
    if (!currentActor || !can(currentActor, permission)) return;
    const subject = moderatorSubject(target, member);
    const now = Date.now();
    const supergroup = message.chat.type === "supergroup";
    const warnings = () => store.warningStatus(chat, target.user, now);
    const describeWarnings = () => warningDetails(warnings(), config, supergroup, now);
    if (isAdmin(member) || member.user?.is_bot) return say("Эта команда применяется только к обычным участникам.");

    if (store.modAction(chat, message.message_id)) return;
    if (["mute", "unmute", "kick"].includes(command) && !supergroup) {
      return say("Эта команда доступна в супергруппе.");
    }

    if (command === "mute") {
      const [duration] = target.remainder.split(/\s+/, 1);
      const separated = target.remainder.match(/^([+-]?\d+)\s+(мин|[мчдmhd])(?=\s|$)/iu);
      target.minutes = config.defaultMute ?? 60;
      const minutes = muteTime(separated ? separated[1] + separated[2] : duration);
      if (minutes !== null) {
        if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 10080) {
          return say("Укажи длительность мута от 1 минуты до 7 дней. Например, 30м, 2ч30м или 1д.");
        }
        target.minutes = minutes;
        target.remainder = target.remainder.slice((separated?.[0] ?? duration).length).trim();
      }
    }
    const reason = singleLine(target.remainder.replace(/^(?:—|--)(?:\s+|$)/u, ""));
    if (reason.length > 500) return say("Сократи причину до 500 символов.");
    if (config.requireReason && ["warn", "mute", "ban", "kick"].includes(command) && !reason) {
      return say("Добавь причину в конце команды. Например, /warn Оскорбление участника.");
    }
    if (command === "modexempt" || command === "modunexempt") {
      if (!store.recordModAction(chat, message.message_id, target.user, admin, command, reason, now)) return;
      return command === "modexempt"
        ? sayAbout(subject, "🔑 Исключение из допуска", "Иней сможет одобрить заявку без нового подтверждения правил.", reason)
        : sayAbout(subject, "📖 Исключение снято", "При новой заявке действуют обычные правила допуска.", reason);
    }
    if (command === "kick" && !["member", "restricted"].includes(member.status)) {
      return sayAbout(subject, "🚪 Исключение из группы", "Исключить можно только участника группы.");
    }
    if (command === "unmute" && member.status !== "restricted") {
      return sayAbout(subject, "🔊 Ограничения на сообщения", "Индивидуальных ограничений нет.");
    }
    const payload = { chat_id: chat, user_id: target.user };
    const autoMute = command === "warn" && supergroup && member.status === "member" &&
      config.warnThreshold > 0 && warnings().count + 1 === config.warnThreshold;
    const untilDate = autoMute || command === "mute"
      ? unixNow() + (autoMute ? config.warningMute : target.minutes) * 60 : undefined;
    await applyGroupAction(autoMute ? "mute" : command, untilDate, payload, api);
    const expiry = now + (config.warningDays ?? 7) * dayMs;
    const recorded = store.recordModAction(chat, message.message_id, target.user, admin, command,
      reason, now, expiry, untilDate ?? null);
    if (!recorded && command === "unwarn") return sayAbout(subject, "📋 Предупреждения", describeWarnings());
    if (!recorded) return;
    if (command === "warn") return sayAbout(subject, "🦊 Предупреждение",
      `Срок нового предупреждения — до ${moderationDate(expiry, config)}.\n${describeWarnings()}` +
      (autoMute ? `\nАвтомут на ${durationLabel(config.warningMute)} До ${moderationDate(untilDate * 1000, config)}.` : ""), reason);
    if (command === "unwarn") return sayAbout(subject, "🌿 Предупреждение снято", describeWarnings(), reason);
    if (command === "mute") return sayAbout(subject, "🔇 Мут",
      `Срок — ${durationLabel(target.minutes)} До ${moderationDate(untilDate * 1000, config)}.`, reason);
    const status = {
      unmute: ["🔊 Мут снят", "Можно снова писать в чате."],
      ban: ["⛔ Блокировка", "Вход в группу закрыт."],
      unban: ["🔓 Блокировка снята", "Можно снова вступить в группу."],
      kick: ["🚪 Исключение из группы", "Можно вернуться через минуту."]
    };
    return sayAbout(subject, ...status[command], reason);
  } catch (error) {
    if (![400, 403].includes(error.code)) throw error;
    return say("Telegram отклонил запрос. Проверь права Инея и доступность личного чата с ботом.");
  }
}

module.exports = { groupCommand, handleJoin, handleConsent, moderationMenu, privateModerationCommands, privateModerationResponse };
