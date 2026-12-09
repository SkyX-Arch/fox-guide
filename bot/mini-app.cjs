"use strict";

const { createHmac, timingSafeEqual } = require("node:crypto");
const { createServer } = require("node:http");
const { materials } = require("../docs/content.js");

const articleIds = new Set(materials.map(item => item.id));
const path = "/api/v1/bookmarks";
const sessionLifetime = 3600;

function miniAppUser(raw, secret, now = Math.floor(Date.now() / 1000)) {
  if (typeof raw !== "string" || raw.length > 8192) return undefined;
  const fields = new URLSearchParams(raw);
  if (new Set(fields.keys()).size !== [...fields.keys()].length) return undefined;
  const hash = fields.get("hash");
  const authDate = Number(fields.get("auth_date"));
  if (!/^[\da-f]{64}$/i.test(hash ?? "") || !Number.isSafeInteger(authDate) ||
      authDate < now - sessionLifetime || authDate > now + 60) return undefined;

  fields.delete("hash");
  fields.sort();
  const check = [...fields].map(([key, value]) => `${key}=${value}`).join("\n");
  const calculated = createHmac("sha256", secret).update(check).digest();
  if (!timingSafeEqual(Buffer.from(hash, "hex"), calculated)) return undefined;
  try {
    const user = JSON.parse(fields.get("user"));
    return Number.isSafeInteger(user?.id) && user.id > 0 && !user.is_bot ? user.id : undefined;
  } catch {
    return undefined;
  }
}

function miniAppHandler(config, store) {
  const origin = new URL(config.webAppUrl).origin;
  const secret = createHmac("sha256", "WebAppData").update(config.token).digest();

  return (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, {
        "Cache-Control": "no-store",
        ...(request.headers.origin === origin && { "Access-Control-Allow-Origin": origin }),
        ...(request.method === "OPTIONS" && {
          "Access-Control-Allow-Methods": "GET, PUT, DELETE",
          "Access-Control-Allow-Headers": "Authorization",
          Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers"
        }),
        ...(request.method !== "OPTIONS" && { Vary: "Origin" }),
        ...(body && { "Content-Type": "application/json; charset=utf-8" })
      });
      response.end(body ? JSON.stringify(body) : undefined);
    };

    if (request.headers.origin !== origin) return send(403, { error: "origin" });
    const url = request.url;
    const article = url.startsWith(`${path}/`) ? url.slice(path.length + 1) : undefined;
    if (url !== path && !articleIds.has(article)) return send(404, { error: "not_found" });
    if (request.method === "OPTIONS") return send(204);

    const read = url === path && request.method === "GET";
    const add = article && request.method === "PUT";
    const remove = article && request.method === "DELETE";
    if (!read && !add && !remove) return send(405, { error: "method" });
    if (request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) !== 0) {
      return send(400, { error: "unexpected_body" });
    }
    const authorization = request.headers.authorization;
    const user = authorization?.startsWith("tma ") ? miniAppUser(authorization.slice(4), secret) : undefined;
    if (!user) return send(401, { error: "telegram_session" });
    try {
      if (add) store.join(user);
      if (add || remove) store.saveArticle(user, article, Boolean(add));
      return send(200, { saves: store.bookmarks(user).filter(id => articleIds.has(id)) });
    } catch {
      return send(500, { error: "storage" });
    }
  };
}

function startMiniAppApi(config, store) {
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000, maxHeaderSize: 12288 },
    miniAppHandler(config, store));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.apiPort, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server);
    });
  });
}

module.exports = { miniAppHandler, startMiniAppApi };
