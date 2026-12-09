"use strict";

function botLink(action = "") {
  const url = new URL(`https://t.me/${foxConfig.botUsername}`);
  if (action) url.searchParams.set("start", action);
  return url.href;
}

async function telegramApp() {
  const sdk = window.Telegram?.WebApp ?? await loadTelegramSdk();
  sdk?.ready();
  return sdk;
}

async function createBookmarkClient() {
  if (location.protocol !== "https:" || !foxConfig.apiOrigin) return null;
  const origin = new URL(foxConfig.apiOrigin);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" ||
      origin.search || origin.hash) {
    throw new Error("Для синхронизации нужен публичный HTTPS-адрес API.");
  }

  const sdk = await telegramApp();
  if (!sdk?.initData) return null;
  const authorization = `tma ${sdk.initData}`;

  return async (method = "GET", id) => {
    const path = `/api/v1/bookmarks${id ? `/${encodeURIComponent(id)}` : ""}`;
    const response = await fetch(new URL(path, origin), {
      method,
      headers: { Authorization: authorization },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000)
    });
    if (response.status === 401) throw new Error("Открой Лиса заново из чата Telegram.");
    if (!response.ok) throw new Error("Закладки Telegram сейчас недоступны.");
    const result = await response.json();
    if (!Array.isArray(result?.saves)) throw new Error("Лис получил неожиданный ответ от API.");
    return result.saves;
  };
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
