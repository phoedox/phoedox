// Whole-row links in tables. A stretched link (a::after with inset: 0 inside a
// tr with position: relative) needs the row to be the containing block, which
// Safari (and Chrome before 91) does not do: the last row's link then covers
// the whole page and catches every click. Rows open their link by a click
// handler instead.

/** Whether a click on a row should open the row's link: a plain left click
 * that did not land on a link, button or form field and did not select text. */
export function opensRow(e: { button: number; defaultPrevented: boolean }, path: readonly EventTarget[], selected: string): boolean {
  if (e.button !== 0 || e.defaultPrevented || selected) return false;
  return !path.some((n) => {
    const tag = (n as { tagName?: string }).tagName;
    return tag === "A" || tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "LABEL";
  });
}

/** Click handler for a table row: opens the link matching `selector` inside it
 * (in a new tab with Ctrl/⌘ like a link would). */
export function rowClick(selector: string) {
  return (e: MouseEvent) => {
    if (!opensRow(e, e.composedPath(), getSelection()?.toString() ?? "")) return;
    const a = (e.currentTarget as HTMLElement).querySelector<HTMLAnchorElement>(selector);
    if (!a) return;
    if (e.metaKey || e.ctrlKey) window.open(a.href, "_blank", "noopener");
    else a.click();
  };
}
