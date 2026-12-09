"use strict";

const { createPrivateKey, createPublicKey, generateKeyPairSync } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const directory = join(root, "data");
const path = join(directory, "api-launch-private.pem");
mkdirSync(directory, { recursive: true, mode: 0o700 });
if (!existsSync(path)) {
  const { privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
}
const key = createPrivateKey(readFileSync(path));
if (key.asymmetricKeyType !== "ed25519") throw new Error("Ожидался ключ Ed25519.");
process.stdout.write(createPublicKey(key).export({ format: "jwk" }).x + "\n");
