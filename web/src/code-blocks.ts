// Code blocks in rendered Markdown get colours: the highlighter (and its
// parsers) load only when a page has code.

/** Colours the code blocks under root that have no colours yet. */
export function highlightBlocks(root: ParentNode) {
  const codes = [...root.querySelectorAll<HTMLElement>(".prose pre > code:not([data-hl])")];
  if (!codes.length) return;
  for (const c of codes) c.dataset.hl = "";
  void import("./code-highlight").then(({ codeLanguage, highlightCode }) => {
    for (const c of codes) {
      const name = /(?:^|\s)language-(\S+)/.exec(c.className)?.[1] ?? "";
      const lang = codeLanguage(name, c.textContent ?? "");
      c.dataset.hl = lang;
      if (lang) void highlightCode(c, lang).catch(() => undefined);
    }
  });
}
