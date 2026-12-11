"use strict";

const { spawn } = require("node:child_process");
const { sign, verify, createPrivateKey } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync } = require("node:fs");
const { BlockList, isIPv4 } = require("node:net");
const { join } = require("node:path");

const root = join(__dirname, "..");
const keys = join(root, "data", "api-launch-private.pem");
const reserved = new BlockList();
for (const [network, mask] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 3]
]) reserved.addSubnet(network, mask);

function publicProxyConfig(ip, port) {
  if (!ip) return undefined;
  if (!isIPv4(ip) || reserved.check(ip) || !port || port === 8443) {
    throw new Error("Для HTTPS-прокси укажи публичный IPv4 и отдельный локальный порт API, например 8787.");
  }
  try {
    const launchKey = createPrivateKey(readFileSync(keys));
    if (launchKey.asymmetricKeyType !== "ed25519") throw new Error();
    return { ip, launchKey };
  } catch {
    throw new Error("Для HTTPS-прокси нужен ключ подписи ссылки. Запусти node bot/setup-launch-key.cjs.");
  }
}

function signedLaunchTicket(config, user, now = Math.floor(Date.now() / 1000)) {
  if (!config.publicProxy) return undefined;
  const { ip, launchKey } = config.publicProxy;
  const ticket = Buffer.from(JSON.stringify({ ip, user, exp: now + 3600 }));
  const proof = sign(null, ticket, launchKey).toString("base64url");
  return `${ticket.toString("base64url")}.${proof}`;
}

function launchUrl(config, user, now) {
  const ticket = signedLaunchTicket(config, user, now);
  if (!ticket) return config.webAppUrl;
  const url = new URL(config.webAppUrl);
  url.hash = new URLSearchParams({ foxEndpoint: ticket }).toString();
  return url.href;
}

function directLaunchUrl(config, username, user, route) {
  const ticket = signedLaunchTicket(config, user);
  const packed = ticket && Buffer.from(ticket).toString("base64url");
  const url = new URL(`https://t.me/${username}`);
  url.searchParams.set("startapp", packed ? `${route}_${packed}` : route);
  return url.href;
}

function validLaunch(ticket, user, ip, key, now = Math.floor(Date.now() / 1000)) {
  if (typeof ticket !== "string" || !/^[\w-]{8,512}\.[\w-]{86}$/.test(ticket)) return false;
  const [body, signature] = ticket.split(".").map(part => Buffer.from(part, "base64url"));
  if (!verify(null, body, key, signature)) return false;
  try {
    const data = JSON.parse(body);
    return data.ip === ip && data.user === user && Number.isSafeInteger(data.exp) &&
      data.exp > now && data.exp <= now + 3660;
  } catch {
    return false;
  }
}

function startPublicProxy(config, onExit) {
  const localCaddy = join(root, "data", "tools", "caddy");
  const binary = existsSync(localCaddy) ? localCaddy : "caddy";
  const storage = join(root, "data", "proxy");
  mkdirSync(storage, { recursive: true, mode: 0o700 });
  const retained = ["PATH", "HOME", "SSL_CERT_FILE", "SSL_CERT_DIR", "TMPDIR"];
  const env = Object.fromEntries(retained.filter(key => process.env[key] !== undefined)
    .map(key => [key, process.env[key]]));
  Object.assign(env, {
    XDG_DATA_HOME: storage,
    XDG_CONFIG_HOME: storage,
    FOX_PUBLIC_IP: config.publicProxy.ip,
    FOX_API_PORT: String(config.apiPort)
  });

  const child = spawn(binary, ["run", "--adapter", "caddyfile", "--config", join(__dirname, "Caddyfile.ip")], {
    stdio: ["ignore", "inherit", "inherit"], env
  });
  let stopping = false;
  const closed = new Promise(resolve => {
    child.once("error", () => console.error("HTTPS-прокси не запустился. Проверь, установлен ли Caddy."));
    child.once("spawn", () => console.info("Запускаю Caddy для HTTPS на TCP 8443."));
    child.once("close", code => {
      if (!stopping) onExit();
      resolve();
    });
  });
  return async () => {
    stopping = true;
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 3000);
    try { await closed; } finally { clearTimeout(timeout); }
  };
}

module.exports = { directLaunchUrl, launchUrl, publicProxyConfig, signedLaunchTicket, startPublicProxy, validLaunch };
