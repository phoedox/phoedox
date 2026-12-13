// Prefetching pages (ADR-0109): when the pointer rests on a link to a page (or presses
// it, or the link gets keyboard focus), the page is loaded already, so the
// page view opens without showing the loading text. A pointer that only
// passes over a list loads nothing: it has to stay HOVER_DELAY ms.
import type { Doc } from "./api";
import { pluginDocType } from "./plugin-docs";
import { forgetPrefetched, pageLink, prefetchPage } from "./prefetch-cache";
import { onProjectChange } from "./project-live";
import { contentLocale, currentProject } from "./state";

export { cachedGet, docPath } from "./prefetch-cache";

/** How long the pointer has to rest on a link before its page loads. */
export const HOVER_DELAY = 80;

/** Whether the page view shows editors the page's open draft (ADR-0027). */
export function showsDraft(doc: Doc): boolean {
  return (doc.type === "markdown" || !!pluginDocType(doc.type)?.drafts) && ["editor", "owner"].includes(doc.role ?? currentProject.get()?.role ?? "");
}

/** The link under an event, also inside shadow roots. */
function linkOf(e: Event): HTMLAnchorElement | undefined {
  return e.composedPath().find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement && !!n.href);
}

function prefetchLink(a: HTMLAnchorElement) {
  const proj = currentProject.get();
  const p = pageLink(a.href, location.origin, proj?.slug);
  if (!p || !proj) return;
  if (location.pathname.startsWith(`/p/${p.project}/d/${p.ref}`)) return; // the open page
  // The language the page view asks for (doc-view.ts).
  const lang = proj.mainLocale ? contentLocale.get() || proj.mainLocale : "";
  prefetchPage(p.project, p.ref, lang, showsDraft);
}

let started = false;

/** Listens for pointers and focus on page links (once, for the whole app). */
export function watchPrefetch() {
  if (started) return;
  started = true;
  // A page changed (by anyone): prefetched copies may be old now.
  onProjectChange(/^document\./, forgetPrefetched, 0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over: HTMLAnchorElement | undefined;
  // pointermove, not pointerover: moving between elements inside one shadow
  // root (the whole app) sends no pointerover to the document.
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return; // touch: pointerdown is enough
    const a = linkOf(e);
    if (a === over) return;
    clearTimeout(timer);
    over = a;
    if (a) timer = setTimeout(() => prefetchLink(a), HOVER_DELAY);
  }, { passive: true });
  document.addEventListener("pointerdown", (e) => {
    const a = linkOf(e);
    if (a) prefetchLink(a);
  }, { passive: true, capture: true });
  document.addEventListener("focusin", (e) => {
    const a = linkOf(e);
    if (a) prefetchLink(a);
  });
}
