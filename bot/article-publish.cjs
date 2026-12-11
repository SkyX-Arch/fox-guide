"use strict";

const { execFile } = require("node:child_process");
const { mkdir, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { promisify } = require("node:util");
const exec = promisify(execFile);

function catalogFile(items) {
  return `"use strict";\n\nconst editorialMaterials = ${JSON.stringify(items, null, 2)};\n\n` +
    'if (typeof module !== "undefined" && module.exports) module.exports = editorialMaterials;\n';
}

async function publishArticleToGit(remote, article, markdown) {
  const file = `docs/articles/${article.id}.md`;
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(article.id) || article.source !== file.slice(5)) {
    throw new Error("Invalid article path");
  }
  const directory = await mkdtemp(join(tmpdir(), "fox-pages-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith("TELEGRAM_") && !key.startsWith("GIT_")));
  env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes";
  env.GIT_TERMINAL_PROMPT = "0";
  const hooks = join(directory, "hooks");
  const repo = join(directory, "checkout");
  const git = (cwd, ...args) => exec("git", ["-c", `core.hooksPath=${hooks}`, ...args], {
    cwd, env, timeout: 25000, maxBuffer: 128 * 1024, windowsHide: true
  });
  try {
    await mkdir(hooks);
    await git(directory, "clone", "--quiet", "--depth", "1", "--single-branch", "--branch", "main", "--", remote, repo);
    const catalog = join(repo, "docs", "editorial.js");
    const source = await readFile(catalog, "utf8");
    const encoded = source.match(/^const editorialMaterials = (\[[\s\S]*\]);$/m)?.[1];
    if (!encoded) throw new Error("Editorial catalog unavailable");
    const items = JSON.parse(encoded);
    const existing = items.find(item => item.id === article.id);
    if (existing) {
      const { publishedAt, ...metadata } = existing;
      if (JSON.stringify(metadata) !== JSON.stringify(article) || await readFile(join(repo, file), "utf8") !== markdown) {
        throw new Error("Article ID already exists");
      }
      return;
    }
    await writeFile(join(repo, file), markdown, { flag: "wx" });
    await writeFile(catalog, catalogFile([{ ...article, publishedAt: new Date().toISOString() }, ...items]));
    await git(repo, "add", "--", file, "docs/editorial.js");
    await git(repo, "-c", "user.name=Fox Guide", "-c", "user.email=fox-guide@users.noreply.github.com",
      "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", `Publish article ${article.id}`);
    await git(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

module.exports = { publishArticleToGit };
