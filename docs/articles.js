"use strict";

const articleTexts = new Map();
const articleMarkdown = window.markdownit({ html: false, maxNesting: 30 });

for (const [rule, attr] of [["link_open", "href"], ["image", "src"]]) {
  const render = articleMarkdown.renderer.rules[rule] ??
    ((tokens, index, options, _env, renderer) => renderer.renderToken(tokens, index, options));
  articleMarkdown.renderer.rules[rule] = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const value = token.attrGet(attr);
    if (value && !value.startsWith("#")) {
      const url = new URL(value, env.source);
      if (rule === "image" && url.origin !== env.source.origin) {
        return articleMarkdown.utils.escapeHtml(token.content);
      }
      token.attrSet(attr, url.href);
    }
    return render(tokens, index, options, env, renderer);
  };
}

async function showArticleText(item, container) {
  const source = new URL(item.source, document.baseURI);
  if (!articleTexts.has(item.id)) {
    const text = fetch(source, { credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(8000) })
      .then(response => {
        if (!response.ok) throw new Error();
        return response.text();
      }).then(md => articleMarkdown.render(md, { source }));
    articleTexts.set(item.id, text);
  }
  try {
    const html = await articleTexts.get(item.id);
    if (container.isConnected) container.innerHTML = html;
  } catch {
    articleTexts.delete(item.id);
    if (container.isConnected) {
      container.querySelector("[data-article-status]").textContent = "Полный текст пока недоступен. Ниже краткая версия.";
    }
  } finally {
    if (container.isConnected) container.removeAttribute("aria-busy");
  }
}
