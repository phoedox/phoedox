// Links to addresses the server answers itself (files, downloads, exports,
// sign-in starts, status pages …) must leave the web app: its router would
// otherwise take the click and show "Not found".

/** Paths the server answers itself, never the web app's router. */
const SERVER_PATH = /^\/(api|mcp|rt|status|pub|cal|e|app-frame|applib)(\/|$)/;

export const isServerPath = (path: string) => SERVER_PATH.test(path);

interface LinkLike { tagName: string; origin: string; pathname: string; target: string; hasAttribute(n: string): boolean; getAttribute(n: string): string | null; setAttribute(n: string, v: string): void }

/**
 * Marks a link to a server path as external (rel="external"), which
 * @lit-labs/router leaves to the browser. Runs before the router sees the
 * click and changes nothing else, so the link opens or downloads as usual.
 */
export function markServerLink(path: EventTarget[], origin: string): boolean {
  const a = path.find((n) => (n as Partial<LinkLike>).tagName === "A") as LinkLike | undefined;
  if (!a || a.origin !== origin || !isServerPath(a.pathname)) return false;
  if (a.target !== "" || a.hasAttribute("download") || a.getAttribute("rel") === "external") return false;
  const rel = a.getAttribute("rel");
  a.setAttribute("rel", rel ? `${rel} external`.trim() : "external");
  // The router compares rel exactly; with other rel words it would still
  // take the click, so such a link opens in a new tab instead.
  if (rel) a.setAttribute("target", "_blank");
  return true;
}

let watching = false;

/** Watches clicks for the whole app (once). */
export function passServerLinks() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.addEventListener("click", (e) => markServerLink(e.composedPath(), location.origin), { capture: true });
}
