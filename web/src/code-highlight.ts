// Colours for code blocks in the reading view (loaded on demand). The same
// parsers as the code editor (CodeMirror); colours come from the theme's
// palette tokens (--tc-*), set by class in the page's styles.
import { StreamLanguage, type Language, type StreamParser } from "@codemirror/language";
import { highlightTree, tagHighlighter, tags as tg } from "@lezer/highlight";
import type { Parser } from "@lezer/common";

/** Token classes (styled with --tc-* tokens where code blocks are shown). */
const classes = tagHighlighter([
  { tag: [tg.keyword, tg.controlKeyword, tg.moduleKeyword, tg.operatorKeyword, tg.definitionKeyword, tg.modifier], class: "hl-kw" },
  { tag: [tg.string, tg.special(tg.string), tg.regexp, tg.character, tg.attributeValue], class: "hl-str" },
  { tag: [tg.number, tg.bool, tg.null, tg.atom, tg.unit], class: "hl-num" },
  { tag: [tg.comment, tg.lineComment, tg.blockComment, tg.docComment], class: "hl-com" },
  { tag: [tg.tagName, tg.angleBracket, tg.heading], class: "hl-tag" },
  { tag: [tg.attributeName, tg.propertyName, tg.function(tg.variableName), tg.function(tg.propertyName)], class: "hl-prop" },
  { tag: [tg.typeName, tg.className, tg.namespace], class: "hl-type" },
  { tag: [tg.definition(tg.variableName), tg.special(tg.variableName)], class: "hl-def" },
  { tag: [tg.meta, tg.processingInstruction, tg.documentMeta, tg.operator], class: "hl-meta" },
  { tag: [tg.inserted], class: "hl-ins" },
  { tag: [tg.deleted, tg.invalid], class: "hl-del" },
]);

const stream = async (load: () => Promise<StreamParser<unknown>>) => StreamLanguage.define(await load()).parser;
const lezer = async (load: () => Promise<Language>) => (await load()).parser;

/** Parsers by language name (as after ``` in Markdown); aliases point to the same one. */
const parsers: Record<string, () => Promise<Parser>> = {
  shell: () => stream(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell),
  yaml: () => stream(async () => (await import("@codemirror/legacy-modes/mode/yaml")).yaml),
  python: () => stream(async () => (await import("@codemirror/legacy-modes/mode/python")).python),
  go: () => stream(async () => (await import("@codemirror/legacy-modes/mode/go")).go),
  toml: () => stream(async () => (await import("@codemirror/legacy-modes/mode/toml")).toml),
  ini: () => stream(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties),
  dockerfile: () => stream(async () => (await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile),
  nginx: () => stream(async () => (await import("@codemirror/legacy-modes/mode/nginx")).nginx),
  sql: () => stream(async () => (await import("@codemirror/legacy-modes/mode/sql")).standardSQL),
  powershell: () => stream(async () => (await import("@codemirror/legacy-modes/mode/powershell")).powerShell),
  rust: () => stream(async () => (await import("@codemirror/legacy-modes/mode/rust")).rust),
  diff: () => stream(async () => (await import("@codemirror/legacy-modes/mode/diff")).diff),
  xml: () => stream(async () => (await import("@codemirror/legacy-modes/mode/xml")).xml),
  javascript: () => lezer(async () => (await import("@codemirror/lang-javascript")).javascriptLanguage),
  typescript: () => lezer(async () => (await import("@codemirror/lang-javascript")).typescriptLanguage),
  jsx: () => lezer(async () => (await import("@codemirror/lang-javascript")).jsxLanguage),
  tsx: () => lezer(async () => (await import("@codemirror/lang-javascript")).tsxLanguage),
  json: () => lezer(async () => (await import("@codemirror/lang-json")).jsonLanguage),
  css: () => lezer(async () => (await import("@codemirror/lang-css")).cssLanguage),
  html: () => lezer(async () => (await import("@codemirror/lang-html")).htmlLanguage),
};

const aliases: Record<string, string> = {
  sh: "shell", bash: "shell", zsh: "shell", fish: "shell", console: "shell", shellsession: "shell", terminal: "shell",
  yml: "yaml", py: "python", golang: "go", conf: "ini", properties: "ini", env: "ini", docker: "dockerfile",
  ps: "powershell", ps1: "powershell", pwsh: "powershell", rs: "rust", patch: "diff",
  js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", json5: "json", jsonc: "json",
  scss: "css", htm: "html", svg: "xml",
};

/** The language a code block is written in, from its ``` name (or a guess for commands). */
export function codeLanguage(name: string, text: string): string {
  const n = name.trim().toLowerCase();
  if (n) return aliases[n] ?? (n in parsers ? n : "");
  return looksLikeCommands(text) ? "shell" : "";
}

/** Commands people paste into a terminal: most lines start with a known program or a prompt. */
const COMMAND = /^\s*(\$\s|#\s|sudo|cd|ls|mkdir|rm|cp|mv|cat|echo|export|source|git|uv|pip|pipx|python3?|npm|npx|bun|pnpm|yarn|go|cargo|docker|podman|kubectl|helm|apt(-get)?|dnf|yum|pacman|brew|systemctl|journalctl|curl|wget|ssh|scp|chmod|chown|tar|unzip|make|set|fish|bash|nano|vim)\b/;
export function looksLikeCommands(text: string): boolean {
  const lines = text.split("\n").filter((l) => l.trim());
  if (!lines.length || lines.length > 200) return false;
  return lines.filter((l) => COMMAND.test(l)).length / lines.length >= 0.6;
}

type Range = { from: number; to: number; cls: string };

/**
 * The program each shell line runs (after a prompt, sudo or env settings), so
 * commands stand out; the shell parser itself only knows builtins.
 */
export function commandRanges(text: string): Range[] {
  const out: Range[] = [];
  let start = 0;
  for (const line of text.split("\n")) {
    const m = /^(\s*(?:\$\s+)?(?:sudo\s+(?:-\S+\s+)*)?(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)([A-Za-z0-9_./~+-]+)/.exec(line);
    if (m && !line.trimStart().startsWith("#")) out.push({ from: start + m[1].length, to: start + m[1].length + m[2].length, cls: "hl-cmd" });
    start += line.length + 1;
  }
  return out;
}

/** Token ranges of a text, without overlaps (earlier ranges win). */
export function tokenRanges(text: string, parser: Parser, lang: string): Range[] {
  const ranges: Range[] = [];
  highlightTree(parser.parse(text), classes, (from, to, cls) => ranges.push({ from, to, cls }));
  if (lang !== "shell") return ranges;
  const cmds = commandRanges(text).filter((c) => !ranges.some((r) => r.from < c.to && c.from < r.to));
  return [...ranges, ...cmds].sort((a, b) => a.from - b.from);
}

/** Colours the text of a code element (only its text: no HTML is parsed). */
export async function highlightCode(code: HTMLElement, lang: string): Promise<boolean> {
  const load = parsers[lang];
  if (!load) return false;
  const text = code.textContent ?? "";
  const parser = await load();
  const out = document.createDocumentFragment();
  let at = 0;
  for (const { from, to, cls } of tokenRanges(text, parser, lang)) {
    if (from < at) continue;
    if (from > at) out.append(text.slice(at, from));
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = text.slice(from, to);
    out.append(span);
    at = to;
  }
  if (at < text.length) out.append(text.slice(at));
  if (code.textContent !== text) return false; // changed meanwhile
  code.replaceChildren(out);
  return true;
}
