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
      let url;
      try { url = new URL(value, env.source); } catch { /* Leave malformed destinations inactive. */ }
      if (rule === "image" && url?.origin !== env.source.origin) {
        return articleMarkdown.utils.escapeHtml(token.content);
      }
      if (url && ["https:", "http:", "mailto:", "tel:"].includes(url.protocol)) {
        token.attrSet(attr, url.href);
        if (rule === "link_open" && url.origin !== env.source.origin) token.attrSet("rel", "noopener noreferrer");
      } else {
        token.attrs.splice(token.attrIndex(attr), 1);
      }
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
