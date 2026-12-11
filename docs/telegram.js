"use strict";

const launchFragment = new URLSearchParams((location.hash ?? "").slice(1));
const launchQuery = new URLSearchParams(location.search);
const launchData = new URLSearchParams(launchFragment.get("tgWebAppData") ?? launchQuery.get("tgWebAppData") ?? "");
const directLaunch = readDirectLaunch(launchData.get("start_param") ?? launchQuery.get("tgWebAppStartParam") ??
  launchFragment.get("tgWebAppStartParam"));
const launchTicket = launchFragment.get("foxEndpoint") ?? directLaunch?.ticket;

function decodeBase64Url(value) {
  return atob(value.replace(/-/g, "+").replace(/_/g, "/"));
}

function readDirectLaunch(value) {
  if (!value || value.length > 512) return null;
  const match = /^(?:(polls|materials|profile)|article_([a-z0-9][a-z0-9-]{0,47}))(?:_([\w-]{1,480}))?$/.exec(value);
  if (!match) return null;
  const [, view, id, packed] = match;
  try {
    const ticket = packed ? decodeBase64Url(packed) : undefined;
    if (ticket && !/^[\w-]{8,512}\.[\w-]{86}$/.test(ticket)) return null;
    return { view: view ?? "article", id, ticket };
  } catch {
    return null;
  }
}

function botLink(action = "") {
  const url = new URL(`https://t.me/${foxConfig.botUsername}`);
  if (action) url.searchParams.set("start", action);
  return url.href;
}

async function telegramApp() {
  const sdk = window.Telegram?.WebApp ?? await loadTelegramSdk();
  if (sdk?.isVersionAtLeast?.("6.1")) sdk.setBackgroundColor?.("#0d1423");
  if (sdk?.isVersionAtLeast?.("6.9")) sdk.setHeaderColor?.("#0d1423");
  if (sdk?.isVersionAtLeast?.("7.10")) sdk.setBottomBarColor?.("#0d1423");
  sdk?.ready();
  return sdk;
}

async function createBookmarkClient() {
  if (location.protocol !== "https:" || !(launchTicket || foxConfig.apiOrigin)) return null;
  const sdk = await telegramApp();
  if (!sdk?.initData) return null;
  const origin = launchTicket ? await signedApiOrigin(sdk.initData) : new URL(foxConfig.apiOrigin);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" ||
      origin.search || origin.hash) {
    throw new Error("Для синхронизации нужен публичный HTTPS-адрес API.");
  }

  const authorization = `tma ${sdk.initData}`;

  async function request(path, method = "GET", allowedStatus) {
    const response = await fetch(new URL(path, origin), {
      method,
      headers: { Authorization: authorization, ...(launchTicket && { "X-Fox-Launch": launchTicket }) },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000)
    });
    if (response.status === 401) throw new Error("Открой Инея заново из чата Telegram.");
    if (response.status === 429) throw new Error("Слишком много запросов. Попробуй через минуту.");
    if (!response.ok && response.status !== allowedStatus) throw new Error("Иней сейчас недоступен. Попробуй ещё раз.");
    return response;
  }

  let photo;
  return {
    async bookmarks(method = "GET", id) {
      const path = `/api/v1/bookmarks${id ? `/${encodeURIComponent(id)}` : ""}`;
      const result = await (await request(path, method)).json();
      if (!Array.isArray(result?.saves)) throw new Error("Иней получил неожиданный ответ от API.");
      return result.saves;
    },
    async profile() {
      const { profile, identity, mascot, upcomingEvent } = await (await request("/api/v1/profile")).json();
      if (!profile || !["steps", "polls", "meetings", "bookmarks"].every(key => Number.isSafeInteger(profile[key]) && profile[key] >= 0)) {
        throw new Error("Статистика профиля недоступна.");
      }
      const recentGrants = Array.isArray(profile.recentGrants) ? profile.recentGrants.slice(0, 5).filter(item =>
        Number.isSafeInteger(item?.points) && item.points > 0 && typeof item.reason === "string" && item.reason.length <= 200
      ) : [];
      const experience = Object.fromEntries(["signups", "messages", "chatDays", "chatXp", "grants", "grantXp"].map(key =>
        [key, Number.isSafeInteger(profile[key]) && profile[key] >= 0 ? profile[key] : 0]
      ));
      const mascotMessages = Number.isInteger(mascot?.messages) && mascot.messages >= 0 && mascot.messages <= 8
        ? mascot.messages : undefined;
      const event = Number.isSafeInteger(upcomingEvent?.id) && upcomingEvent.id > 0 &&
        Number.isSafeInteger(upcomingEvent.startsAt) && typeof upcomingEvent.title === "string" && upcomingEvent.title.trim()
        ? upcomingEvent : null;
      return { ...profile, ...experience, recentGrants, identity, mascotMessages, upcomingEvent: event };
    },
    async poll(id, choice) {
      const path = "/api/v1/polls";
      const voting = id !== undefined;
      const response = voting ? await request(`${path}/${id}/vote/${choice}`, "PUT", 409) : await request(path);
      const { poll } = await response.json();
      if (poll !== null && (!Number.isSafeInteger(poll?.id) || poll.id < 1 || typeof poll.title !== "string" ||
          !["active", "closed"].includes(poll.state) || !Array.isArray(poll.choices) ||
          poll.choices.length < 2 || poll.choices.length > 6 || !poll.choices.every(choice => typeof choice === "string") ||
          !(poll.choice === null || (Number.isInteger(poll.choice) && poll.choice >= 0 && poll.choice < poll.choices.length)) ||
          !(poll.votes === null || (Array.isArray(poll.votes) && poll.votes.length === poll.choices.length &&
            poll.votes.every(votes => Number.isSafeInteger(votes) && votes >= 0))))) {
        throw new Error("Иней получил неожиданный ответ об опросе.");
      }
      return { poll, closedWhileVoting: response.status === 409 };
    },
    avatar() {
      photo ??= request("/api/v1/profile/photo").then(response =>
        response.headers.get("content-type") === "image/jpeg" ? response.blob() : null
      ).catch(() => {
        photo = undefined;
        return null;
      });
      return photo;
    }
  };
}

async function signedApiOrigin(initData) {
  try {
    if (!/^[\w-]{8,512}\.[\w-]{86}$/.test(launchTicket)) throw new Error();
    const [body, signature] = launchTicket.split(".");
    const fromBase64 = input => Uint8Array.from(decodeBase64Url(input), char => char.charCodeAt(0));
    const bytes = fromBase64(body);
    const key = await crypto.subtle.importKey("raw", fromBase64(foxConfig.launchPublicKey), "Ed25519", false, ["verify"]);
    if (!await crypto.subtle.verify("Ed25519", key, fromBase64(signature), bytes)) throw new Error();
    const { ip, user, exp } = JSON.parse(new TextDecoder().decode(bytes));
    const sender = JSON.parse(new URLSearchParams(initData).get("user"));
    if (!Number.isSafeInteger(exp) || exp <= Math.floor(Date.now() / 1000) ||
        !Number.isSafeInteger(user) || user <= 0 || user !== sender?.id ||
        !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) throw new Error();
    const origin = new URL(`https://${ip}`);
    if (origin.hostname !== ip) throw new Error();
    return origin;
  } catch {
    throw new Error("Ссылка на API недействительна или устарела. Открой Инея заново из Telegram.");
  }
}

function loadTelegramSdk() {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://telegram.org/js/telegram-web-app.js?65";
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error("Не удалось загрузить подключение к Telegram."));
    };
    const timer = setTimeout(fail, 5000);
    script.addEventListener("load", () => {
      clearTimeout(timer);
      resolve(window.Telegram?.WebApp);
    }, { once: true });
    script.addEventListener("error", fail, { once: true });
    document.head.append(script);
  });
}
