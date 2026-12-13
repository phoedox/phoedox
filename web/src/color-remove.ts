// "Not a colour" (ADR-0110): changes a page so one colour code that was
// detected wrongly shows as plain text. In text the code gets a Markdown
// escape (\#cafe, rgb\(…)), which reads the same; in inline code a space
// before the closing backtick (`#fff `). Which place in the Markdown belongs
// to the chip is found by rendering: the change must remove exactly that
// chip and keep all others.
import { markdownHTML, withoutTitle } from "./md";

const CHIP = /<(?:span|code) class="color-code"><span class="color-swatch"[^>]*><\/span>([^<]*)<\/(?:span|code)>/g;

/** The colour codes a page shows as chips, in order. */
export function chipCodes(md: string, title: string): string[] {
  return [...markdownHTML(withoutTitle(md, title), "_").matchAll(CHIP)].map((m) => m[1]);
}

/** Ways to make the code at index at plain: escaped in text, a space in inline code. */
function variants(md: string, at: number, code: string): string[] {
  const end = at + code.length;
  const esc = code.startsWith("#") ? at : at + code.indexOf("(");
  // The space first: in inline code an escape would show as a backslash.
  return [md.slice(0, end) + " " + md.slice(end), md.slice(0, esc) + "\\" + md.slice(esc)];
}

/** The page's Markdown without the n-th chip (0-based), or undefined if it cannot be found. */
export function withoutColorChip(md: string, title: string, n: number): string | undefined {
  const before = chipCodes(md, title);
  const code = before[n];
  if (!code) return undefined;
  const want = before.slice(0, n).filter((c) => c === code).length; // the how-many-th chip of this code
  const count = (list: string[]) => list.filter((c) => c === code).length;
  // Each place whose change takes away one chip of this code (and no other)
  // is one of these chips; they come in the order of the chips.
  const places: string[] = [];
  for (let at = md.indexOf(code); at >= 0; at = md.indexOf(code, at + 1)) {
    const hit = variants(md, at, code).find((m) => {
      const after = chipCodes(m, title);
      return after.length === before.length - 1 && count(after) === count(before) - 1;
    });
    if (hit) places.push(hit);
  }
  const out = places[want];
  if (!out) return undefined;
  const expect = [...before.slice(0, n), ...before.slice(n + 1)];
  const after = chipCodes(out, title);
  return after.every((c, i) => c === expect[i]) ? out : undefined;
}
