// Colour codes on pages (ADR-0110): #bdbdbd, rgb(…), hsl(…), oklch(…) …
// anywhere in text or inline code show a swatch of the colour on a chip.
// Only what is clearly a colour counts, and only characters that cannot
// break out of the style attribute the swatch uses.

const HEX = "#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})";
const FUNC = "(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\([-+0-9a-zA-Z.,%/ ]{1,80}\\)";

/** A colour code at the start of text, not followed by a word character. */
const AT_START = new RegExp(`^(?:${HEX}|${FUNC})(?![\\w-])`);
/** Where a colour code may start in running text: not inside a word, a URL or an entity. */
const IN_TEXT = new RegExp(`(^|[^\\w&#/=\\\\-])(?:#[0-9a-fA-F]{3}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\()`, "g");
const WHOLE = new RegExp(`^(?:${HEX}|${FUNC})$`);

/** The colour if s is exactly one colour code (no spaces around it: `#fff `
 * is how a page marks a code that is no colour), else "". */
export function colorCode(s: string): string {
  if (!WHOLE.test(s)) return "";
  return parsable(s) ? s : "";
}

/** In running text, short hex codes need a letter: #123 is a number (ticket, issue), #fff a colour. */
function plausibleInText(code: string): boolean {
  if (!code.startsWith("#")) return true;
  const digits = code.slice(1);
  return digits.length >= 6 || /[a-fA-F]/.test(digits);
}

/** The colour code at the start of text (in running text), or "". */
export function colorAt(src: string): string {
  const m = AT_START.exec(src);
  if (!m || !plausibleInText(m[0])) return "";
  return parsable(m[0]) ? m[0] : "";
}

/** Index of the next place a colour code could start in src, or undefined. */
export function colorStart(src: string): number | undefined {
  IN_TEXT.lastIndex = 0;
  const m = IN_TEXT.exec(src);
  return m ? m.index + m[1].length : undefined;
}

/** The browser's check where there is one (rgb(1 2) is no colour); tests have none. */
function parsable(v: string): boolean {
  const css = (globalThis as { CSS?: { supports?: (p: string, v: string) => boolean } }).CSS;
  return css?.supports ? css.supports("color", v) : true;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** HTML of a colour code: its swatch, then the text; code = inline code. */
export function colorChipHTML(color: string, code: boolean): string {
  const tag = code ? "code" : "span";
  return `<${tag} class="color-code"><span class="color-swatch" style="background:${esc(color)}" aria-hidden="true"></span>${esc(color)}</${tag}>`;
}
