/**
 * Short names for the variants of a group (ADR-0122). Variants are often
 * titled "Plugins page A: three tabs", "Plugins page B: store …": the words
 * all titles share before the label or a dash, and the label itself, repeat what the
 * tab already shows, so they are left out. Other titles stay as they are;
 * titles that would become empty too.
 */
export function shortVariantTitles(variants: { id: string; title: string; label: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  const words = variants.map((v) => v.title.trim().split(/\s+/));
  let common = 0;
  if (variants.length > 1) {
    const min = Math.min(...words.map((w) => w.length));
    while (common < min - 1 && words.every((w) => w[common].toLowerCase() === words[0][common].toLowerCase())) common++;
  }
  // "A: three tabs", "A – three tabs", "A three tabs" when the label is A.
  const lead = (label: string) => new RegExp(`^(?:variant\\s+)?${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s*[:\\-–—.)]\\s*|\\s+)`, "i");
  // The shared words go only when every title continues with its own label
  // or a separator ("Start screen – Cards").
  const sep = /^[:\-–—|·]\s*/;
  const rest = (i: number, from: number) => words[i].slice(from).join(" ");
  const sepWord = common > 0 && /^[:\-–—|·]$/.test(words[0][common - 1]);
  if (common && !sepWord && !variants.every((v, i) => lead(v.label).test(rest(i, common) + " ") || sep.test(rest(i, common)))) common = 0;
  variants.forEach((v, i) => {
    const s = (rest(i, common).replace(sep, "") + " ").replace(lead(v.label), "").trim();
    out.set(v.id, s ? s[0].toLocaleUpperCase() + s.slice(1) : v.title);
  });
  return out;
}
