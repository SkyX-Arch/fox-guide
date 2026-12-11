"use strict";

const { createHmac, createPublicKey, timingSafeEqual } = require("node:crypto");
const { createServer } = require("node:http");
const { isIP } = require("node:net");
const { materials, communityDay } = require("../docs/content.js");
const { validLaunch } = require("./public-proxy.cjs");
const { telegramProfilePhoto } = require("./profile-photo.cjs");
const { botId } = require("./discovery.cjs");
const { pollSnapshot } = require("./engagement.cjs");
const { mascotKey } = require("./mascot.cjs");

const articleIds = new Set(materials.map(item => item.id));
const path = "/api/v1/bookmarks";
const profilePath = "/api/v1/profile";
const photoPath = "/api/v1/profile/photo";
const pollsPath = "/api/v1/polls";
const sessionLifetime = 3600;

function requestLimit(max, maxClients) {
  let minute;
  const counts = new Map();
  return client => {
    const current = Math.floor(Date.now() / 60000);
    if (minute !== current) {
      minute = current;
      counts.clear();
    }
    const count = counts.get(client);
    if ((count === undefined && counts.size >= maxClients) || count >= max) return false;
    counts.set(client, (count ?? 0) + 1);
    return true;
  };
}

function miniAppUser(raw, secret, now = Math.floor(Date.now() / 1000)) {
  if (typeof raw !== "string" || raw.length > 8192) return undefined;
  const fields = new URLSearchParams(raw);
  const keys = new Set();
  for (const [key, value] of fields) {
    if (!/^[a-z][a-z0-9_]*$/.test(key) || keys.has(key) || /[\r\n\0]/.test(value)) return undefined;
    keys.add(key);
  }
  const hash = fields.get("hash");
  const timestamp = fields.get("auth_date");
  const authDate = Number(timestamp);
  if (!/^[\da-f]{64}$/i.test(hash ?? "") || !/^[1-9]\d{0,15}$/.test(timestamp ?? "") || !Number.isSafeInteger(authDate) ||
      authDate < now - sessionLifetime || authDate > now + 60) return undefined;

  fields.delete("hash");
  fields.sort();
  const check = [...fields].map(([key, value]) => `${key}=${value}`).join("\n");
  const calculated = createHmac("sha256", secret).update(check).digest();
  if (!timingSafeEqual(Buffer.from(hash, "hex"), calculated)) return undefined;
  try {
    const user = JSON.parse(fields.get("user"));
    return Number.isSafeInteger(user?.id) && user.id > 0 && !user.is_bot ? user : undefined;
  } catch {
    return undefined;
  }
}

function profileIdentity(user) {
  const displayName = [user.first_name, user.last_name]
    .filter(value => typeof value === "string")
    .map(value => value.trim()).filter(Boolean).join(" ").slice(0, 128);
  const username = typeof user.username === "string" && /^[A-Za-z0-9_]{1,32}$/.test(user.username) ? user.username : "";
  const photo = typeof user.photo_url === "string" && user.photo_url.length <= 2048 ? URL.parse(user.photo_url) : null;
  const telegramPhoto = photo?.protocol === "https:" && !photo.username && !photo.password && !photo.port &&
    ((photo.hostname === "t.me" && photo.pathname.startsWith("/i/userpic/")) ||
      photo.hostname === "telegram.org" || photo.hostname.endsWith(".telegram.org") ||
      photo.hostname.endsWith(".telegram-cdn.org"));
  return { displayName, username, avatarUrl: telegramPhoto ? photo.href : "" };
}

function miniAppHandler(config, store, telegramApi) {
  const origin = new URL(config.webAppUrl).origin;
  const secret = createHmac("sha256", "WebAppData").update(config.token).digest();
  const knownArticle = id => articleIds.has(id) || store.isPublishedArticle(botId(config), id);
  const publicKey = config.publicProxy && createPublicKey(config.publicProxy.launchKey);
  const allowClient = requestLimit(120, 4096);
  const allowUser = requestLimit(60, 4096);
  const photoDownloads = new Set();

  return (request, response) => {
    if (request.url === "/healthz" && ["GET", "HEAD"].includes(request.method)) {
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8"
      });
      return response.end(request.method === "HEAD" ? undefined : JSON.stringify({ ok: true }));
    }

    const send = (status, body, contentType = "application/json; charset=utf-8") => {
      response.writeHead(status, {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(status === 429 && { "Retry-After": "60" }),
        ...(request.headers.origin === origin && { "Access-Control-Allow-Origin": origin }),
        ...(request.method === "OPTIONS" && {
          "Access-Control-Allow-Methods": "GET, PUT, DELETE",
          "Access-Control-Allow-Headers": publicKey ? "Authorization, X-Fox-Launch" : "Authorization",
          "Access-Control-Max-Age": "300",
          Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers"
        }),
        ...(request.method !== "OPTIONS" && { Vary: "Origin" }),
        ...(body && { "Content-Type": contentType })
      });
      response.end(contentType === "image/jpeg" ? body : body ? JSON.stringify(body) : undefined);
    };

    if (request.headers.origin !== origin) return send(403, { error: "origin" });
    const url = request.url;
    const article = url.startsWith(`${path}/`) ? url.slice(path.length + 1) : undefined;
    const vote = url.match(/^\/api\/v1\/polls\/([1-9]\d{0,15})\/vote\/([0-5])$/);
    const articleRoute = typeof article === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(article);
    const list = url === path || url === profilePath || url === photoPath || url === pollsPath;
    if (!list && !vote && !articleRoute) return send(404, { error: "not_found" });
    const clientIp = request.headers["x-fox-client-ip"];
    if (publicKey && !allowClient(typeof clientIp === "string" && isIP(clientIp) ? clientIp : request.socket?.remoteAddress)) {
      return send(429, { error: "rate_limit" });
    }
    if (request.method === "OPTIONS") return send(204);

    const read = list && request.method === "GET";
    const add = articleRoute && request.method === "PUT";
    const remove = articleRoute && request.method === "DELETE";
    if (!read && !add && !remove && !(vote && request.method === "PUT")) return send(405, { error: "method" });
    if (request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) !== 0) {
      return send(400, { error: "unexpected_body" });
    }
    const authorization = request.headers.authorization;
    const account = authorization?.startsWith("tma ") ? miniAppUser(authorization.slice(4), secret) : undefined;
    if (!account) return send(401, { error: "telegram_session" });
    const user = account.id;
    if (publicKey && !validLaunch(request.headers["x-fox-launch"], user, config.publicProxy.ip, publicKey)) {
      return send(401, { error: "telegram_session" });
    }
    if (!allowUser(user)) return send(429, { error: "rate_limit" });
    if (url === photoPath) {
      if (!telegramApi) return send(204);
      if (photoDownloads.has(user) || photoDownloads.size >= 8) return send(429, { error: "rate_limit" });
      photoDownloads.add(user);
      const signal = AbortSignal.timeout(6000);
      return telegramProfilePhoto(user, (method, params) => telegramApi(method, params, signal), config.token, signal)
        .then(({ status, body }) => send(status, body, "image/jpeg"),
          error => send([400, 403].includes(error.code) ? 204 : 502))
        .finally(() => photoDownloads.delete(user));
    }
    try {
      if (articleRoute && !knownArticle(article)) return send(404, { error: "not_found" });
      if (url === profilePath) {
        const [event] = store.events(0, 1);
        return send(200, {
          profile: store.profile(user), identity: profileIdentity(account),
          mascot: { messages: store.mascotActivity(mascotKey(config, user), communityDay(new Date(), config.timeZone)) },
          upcomingEvent: event ? { id: event.id, title: event.title, startsAt: event.starts_at } : null
        });
      }
      if (url === pollsPath) {
        const last = store.currentPoll() ?? store.latestClosedPoll();
        const poll = last && store.publishedPoll(last.id);
        return send(200, { poll: pollSnapshot(store, user, poll) });
      }
      if (vote) {
        const id = Number(vote[1]);
        const choice = Number(vote[2]);
        const poll = Number.isSafeInteger(id) && store.publishedPoll(id);
        if (!poll) return send(404, { error: "not_found" });
        if (!store.voteInPoll(user, id, choice)) {
          const current = store.publishedPoll(id);
          if (current?.state === "closed") return send(409, { poll: pollSnapshot(store, user, current) });
          return send(422, { error: "choice" });
        }
        return send(200, { poll: pollSnapshot(store, user, store.publishedPoll(id)) });
      }
      if (add) store.join(user);
      if (add || remove) store.saveArticle(user, article, Boolean(add));
      return send(200, { saves: store.bookmarks(user).filter(knownArticle) });
    } catch {
      return send(500, { error: "storage" });
    }
  };
}

function startMiniAppApi(config, store, telegramApi) {
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000, maxHeaderSize: 12288 },
    miniAppHandler(config, store, telegramApi));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.apiPort, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server);
    });
  });
}

module.exports = { miniAppHandler, startMiniAppApi };
