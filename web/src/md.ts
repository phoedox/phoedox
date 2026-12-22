import { pluginBlock } from "./plugin-blocks";
import DOMPurify from "dompurify";
import { blockDef } from "./blocks";
import { Marked, type Tokens } from "marked";
import { iconSVG } from "./icon";
import { colorAt, colorChipHTML, colorCode, colorStart } from "./color-code";
import { CALLOUT_START, COLOR_SPAN, INLINE_MATH, TIME, UNDERLINE, parseCallout, parseColorAttrs } from "./syntax";

// Same rule as the server (internal/graph): a mention starts the text or
// follows a character that cannot be part of an e-mail address; code is
// never searched.
const mentionAt = /^@(?:([a-z0-9-]+)\/)?([a-z0-9]+(?:-[a-z0-9]+)*)/;
const mentionStart = /(^|[^\w@./-])@[a-z0-9]/g;

const WIKI_LINK = /^\[\[([^\]|\n]+?)(?:\|([^\]\n]+))?\]\]/;

/** URL of a [[ref]] link: /p/<project>/d/<ref>; the server resolves slugs
 * in any case, ADR numbers and title prefixes. */
export function wikiHref(ref: string, project: string): string {
  let p = project;
  let r = ref.trim();
  const slash = r.indexOf("/");
  if (slash > 0 && /^[a-z0-9-]+$/.test(r.slice(0, slash))) {
    p = r.slice(0, slash);
    r = r.slice(slash + 1);
  }
  return `/p/${encodeURIComponent(p)}/d/${encodeURIComponent(r)}`;
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Request blocks (```request or ```http) become interactive elements; the
// index matches the server's numbering (internal/requests.Blocks).
let requestIndex = 0;
/** Number of the next task list box while rendering (data-task). */
let taskIndex = 0;
let context = { project: "", doc: "" };
/** First index in src where re (unanchored) matches, for marked's start(). */
const startAt = (src: string, re: RegExp) => {
  const i = src.search(re);
  return i < 0 ? undefined : i;
};

/** A short stable hash (for keys of blocks without an id). */
function hashText(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const marked = new Marked({
  // Mentions as an inline token: code spans and blocks keep "@x" as text.
  extensions: [{
    // > [!note] / > [!callout icon=User color=orange] (ADR-0031)
    name: "callout",
    level: "block",
    start: (src: string) => startAt(src, /^> \[!/m),
    tokenizer(src: string) {
      const lines = src.split("\n");
      // One callout from line i: its attributes, inner text and the next line.
      const one = (i: number) => {
        const m = CALLOUT_START.exec(lines[i] ?? "");
        const attrs = m && parseCallout(m[1], m[2], m[3] ?? "", m[4] ?? "");
        if (!attrs) return undefined;
        let n = i + 1;
        while (n < lines.length && /^>( |$)/.test(lines[n])) n++;
        return { attrs, inner: lines.slice(i + 1, n).map((l) => l.replace(/^> ?/, "")).join("\n"), end: n };
      };
      const first = one(0);
      if (!first) return undefined;
      if (first.attrs.kind === "tab") {
        // Tabs that follow each other (blank lines between are fine) form one group.
        const tabs = [first];
        let end = first.end;
        for (;;) {
          let j = end;
          while (j < lines.length && lines[j].trim() === "") j++;
          const next = one(j);
          if (!next || next.attrs.kind !== "tab") break;
          tabs.push(next);
          end = next.end;
        }
        const raw = lines.slice(0, end).join("\n") + (end < lines.length ? "\n" : "");
        return { type: "callout", raw, attrs: first.attrs, tabs: tabs.map((t) => ({ title: t.attrs.title ?? "", tokens: this.lexer.blockTokens(t.inner, []) })) };
      }
      const raw = lines.slice(0, first.end).join("\n") + (first.end < lines.length ? "\n" : "");
      return { type: "callout", raw, attrs: first.attrs, tokens: this.lexer.blockTokens(first.inner, []) };
    },
    renderer(tok: any) {
      const a = tok.attrs;
      if (tok.tabs) {
        // Without JavaScript (print, feeds) the tabs show one after another with their title.
        return `<phx-tabs>${tok.tabs.map((tb: any) => `<section class="tab" data-title="${escape(tb.title)}"><h4 class="tab-h">${escape(tb.title)}</h4>${this.parser.parse(tb.tokens)}</section>`).join("")}</phx-tabs>`;
      }
      const ic = a.iconColor ? ` ic-${a.iconColor}` : "";
      const head = `<span class="ci${ic}">${iconSVG(a.icon, 18)}</span>`;
      const body = this.parser.parse(tok.tokens);
      if (a.kind === "steps") {
        const key = a.id || `t${hashText(a.title ?? body)}`;
        return `<phx-steps data-project="${escape(context.project)}" data-doc="${escape(context.doc)}" data-key="${escape(key)}"><div class="callout cb-${a.color}" data-kind="steps">${head}<div class="cc">${a.title ? `<div class="ct">${escape(a.title)}</div>` : ""}${body}</div></div></phx-steps>`;
      }
      if (a.fold) {
        return `<details class="callout fold cb-${a.color}" data-kind="${escape(a.kind)}"${a.fold === "+" ? " open" : ""}><summary>${head}<span class="ct">${escape(a.title || a.kind)}</span></summary><div class="cc">${body}</div></details>`;
      }
      return `<div class="callout cb-${a.color}" data-kind="${escape(a.kind)}">${head}<div class="cc">${a.title ? `<div class="ct">${escape(a.title)}</div>` : ""}${body}</div></div>`;
    },
  }, {
    name: "colorspan",
    level: "inline",
    start: (src: string) => startAt(src, /\[[^\]\n]+\]\{(?:color|bg)=/),
    tokenizer(src: string) {
      const m = COLOR_SPAN.exec(src);
      if (!m) return undefined;
      return { type: "colorspan", raw: m[0], attrs: parseColorAttrs(m[2]), tokens: this.lexer.inlineTokens(m[1]) };
    },
    renderer(tok: any) {
      const cls = [tok.attrs.color && `tc-${tok.attrs.color}`, tok.attrs.bg && `tb-${tok.attrs.bg}`].filter(Boolean).join(" ");
      return `<span class="${cls}">${this.parser.parseInline(tok.tokens)}</span>`;
    },
  }, {
    name: "underline",
    level: "inline",
    start: (src: string) => startAt(src, /\+\+\S/),
    tokenizer(src: string) {
      const m = UNDERLINE.exec(src);
      return m ? { type: "underline", raw: m[0], tokens: this.lexer.inlineTokens(m[1]) } : undefined;
    },
    renderer(tok: any) {
      return `<u>${this.parser.parseInline(tok.tokens)}</u>`;
    },
  }, {
    name: "imath",
    level: "inline",
    start: (src: string) => startAt(src, /\$[^\s$]/),
    tokenizer(src: string) {
      const m = INLINE_MATH.exec(src);
      return m ? { type: "imath", raw: m[0], tex: m[1] } : undefined;
    },
    renderer(tok: any) {
      return `<phx-math data-tex="${escape(tok.tex)}">${escape(tok.tex)}</phx-math>`;
    },
  }, {
    name: "time",
    level: "inline",
    start: (src: string) => startAt(src, /<time datetime=/),
    tokenizer(src: string) {
      const m = TIME.exec(src);
      return m ? { type: "time", raw: m[0], datetime: m[1], kind: m[2] ?? "date", text: m[3] } : undefined;
    },
    renderer(tok: any) {
      return `<phx-time datetime="${escape(tok.datetime)}" data-kind="${tok.kind}">${escape(tok.text)}</phx-time>`;
    },
  }, {
    // [[ref]] or [[ref|label]]: a link to a page or decision of this project
    // (or "project/ref"). ref is a slug, a decision number (ADR-0007) or the
    // start of a title ("D-321"); the page route resolves it.
    name: "wikilink",
    level: "inline",
    start: (src: string) => startAt(src, /\[\[/),
    tokenizer(src: string) {
      const m = WIKI_LINK.exec(src);
      return m ? { type: "wikilink", raw: m[0], ref: m[1].trim(), label: (m[2] ?? "").trim() } : undefined;
    },
    renderer(tok: any) {
      return `<a href="${escape(wikiHref(tok.ref, context.project))}" class="pagelink">${escape(tok.label || tok.ref)}</a>`;
    },
  }, {
    // A colour code in running text (#bdbdbd, rgb(…), oklch(…)): a swatch on a chip.
    name: "colorcode",
    level: "inline",
    start: (src: string) => colorStart(src),
    tokenizer(src: string) {
      const c = colorAt(src);
      return c ? { type: "colorcode", raw: c, color: c } : undefined;
    },
    renderer(tok: any) {
      return colorChipHTML(tok.color, false);
    },
  }, {
    name: "mention",
    level: "inline",
    start(src: string) {
      mentionStart.lastIndex = 0;
      const m = mentionStart.exec(src);
      return m ? m.index + m[1].length : undefined;
    },
    tokenizer(src: string) {
      const m = mentionAt.exec(src);
      if (m) return { type: "mention", raw: m[0], project: m[1] ?? "", slug: m[2] };
      return undefined;
    },
    renderer(tok: any) {
      const p = tok.project || context.project;
      return `<a href="/p/${escape(p)}/e/${escape(tok.slug)}" title="mention">@${tok.project ? escape(tok.project) + "/" : ""}${escape(tok.slug)}</a>`;
    },
  }],
  renderer: {
    // Task list boxes are numbered in order, so the page view can tick them off (task-toggle.ts).
    checkbox({ checked }: Tokens.Checkbox) {
      return `<input ${checked ? 'checked="" ' : ""}disabled="" type="checkbox" data-task="${taskIndex++}"> `;
    },
    codespan({ text }: Tokens.Codespan) {
      const c = colorCode(text);
      return c ? colorChipHTML(c, true) : false;
    },
    code({ text, lang }: Tokens.Code) {
      const kind = (lang ?? "").split(/\s/)[0];
      const value = text.trim();
      if (kind === "math") return `<phx-math data-tex="${escape(value)}" data-display="1"><pre>${escape(value)}</pre></phx-math>`;
      if (kind === "embed" || kind === "iframe") return `<phx-embed data-url="${escape(value)}" data-kind="${kind}"><a href="${escape(value)}">${escape(value)}</a></phx-embed>`;
      if (kind === "compare") return `<phx-compare><pre>${escape(value)}</pre></phx-compare>`;
      if (blockDef(kind)) return `<phx-block data-kind="${escape(kind)}" data-project="${escape(context.project)}" data-doc="${escape(context.doc)}"><pre>${escape(value)}</pre></phx-block>`;
      if (kind === "mermaid") return `<phx-mermaid><pre>${escape(value)}</pre></phx-mermaid>`;
      if (kind === "dbmodel") return `<phx-dbmodel data-project="${escape(context.project)}"><pre>${escape(value)}</pre></phx-dbmodel>`;
      if (kind === "status") return `<phx-status data-project="${escape(context.project)}"><pre>${escape(value)}</pre></phx-status>`;
      if (kind === "entity") return `<phx-entity-card data-project="${escape(context.project)}" data-src="${escape(value)}"></phx-entity-card>`;
      if (kind === "calendar") return `<phx-calendar-block data-src="${escape(value)}" data-project="${escape(context.project)}"><pre>${escape(value)}</pre></phx-calendar-block>`;
      if (kind === "map") return `<phx-map-block data-src="${escape(value)}" data-project="${escape(context.project)}"><pre>${escape(value)}</pre></phx-map-block>`;
      if (kind === "include") return `<phx-include data-page="${escape(value)}" data-project="${escape(context.project)}"></phx-include>`;
      if (kind === "query") return `<phx-query-block data-query="${escape(value)}" data-project="${escape(context.project)}"></phx-query-block>`;
      if (kind === "board") return `<phx-board-embed data-board="${escape(value)}" data-project="${escape(context.project)}"></phx-board-embed>`;
      if (kind === "app") return `<phx-app-embed data-app="${escape(value)}" data-project="${escape(context.project)}"></phx-app-embed>`;
      if (kind === "whiteboard") return `<phx-whiteboard-embed data-board="${escape(value)}" data-project="${escape(context.project)}"></phx-whiteboard-embed>`;
      if (kind && pluginBlock(kind)) return `<phx-plugin-block data-kind="${escape(kind)}" data-project="${escape(context.project)}" data-doc="${escape(context.doc)}"><pre>${escape(value)}</pre></phx-plugin-block>`;
      if (kind !== "request" && kind !== "http") return false;
      const i = requestIndex++;
      return `<phx-request-block data-index="${i}" data-project="${escape(context.project)}" data-doc="${escape(context.doc)}"><pre>${escape(text)}</pre></phx-request-block>`;
    },
  },
});

/** Renders Markdown to HTML without sanitising (for tests; use renderMarkdown). */
export function markdownHTML(md: string, project: string, doc = ""): string {
  requestIndex = 0;
  taskIndex = 0;
  context = { project, doc };
  return marked.parse(md ?? "", { async: false }) as string;
}

/** How many task list boxes (- [ ] / - [x]) the Markdown renders. */
export function taskCount(md: string): number {
  let n = 0;
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const tok = v as Record<string, unknown>;
      if (tok.type === "checkbox") n++;
      for (const k of ["tokens", "items", "tabs", "header", "rows"]) if (k in tok) walk(tok[k]);
    }
  };
  walk(marked.lexer(md ?? ""));
  return n;
}

/** Renders Markdown to sanitised HTML. */
export function renderMarkdown(md: string, project: string, doc = ""): string {
  const html = markdownHTML(md, project, doc);
  return DOMPurify.sanitize(html, { ADD_ATTR: ["target"], ADD_TAGS: ["phx-request-block", "phx-math", "phx-embed", "phx-time", "phx-board-embed", "phx-whiteboard-embed", "phx-app-embed", "phx-mermaid", "phx-chart", "phx-block", "phx-plugin-block", "phx-tabs", "phx-steps", "phx-compare", "details", "summary", "phx-dbmodel", "phx-status", "phx-entity-card", "phx-include", "phx-query-block", "phx-map-block", "phx-calendar-block"] });
}

/** Drops a leading "# Heading" that only repeats the page title. */
export function withoutTitle(md: string, title: string): string {
  const m = /^\s*#[ \t]+(.+?)[ \t#]*(?:\n|$)/.exec(md ?? "");
  const norm = (s: string) => s.replace(/[*_`]/g, "").trim().toLowerCase();
  return m && norm(m[1]) === norm(title) ? md.slice(m[0].length).replace(/^\s*\n/, "") : md;
}
