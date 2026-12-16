import { t } from "./i18n";
import { toast } from "./components/toasts";

/**
 * After an update the server has new build files with new names. A tab that
 * was open before still asks for the old ones when it loads a part lazily
 * (Mermaid, whiteboards, …), and that fails. This is not an error in the
 * content: reloading the page loads the new version.
 */
export function isStaleBuild(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(msg);
}

let offered = false;

/** Offers once per page to reload after an update. */
export function offerReload() {
  if (offered) return;
  offered = true;
  toast(t("app.updated"), "ok", { label: t("app.reload"), run: () => location.reload() });
}

/** Vite reports failed lazy loads as vite:preloadError. */
export function watchStaleBuild() {
  window.addEventListener("vite:preloadError", (e) => {
    if (isStaleBuild((e as Event & { payload?: unknown }).payload)) offerReload();
  });
}

/**
 * Reloads the page once for a key (per tab); false when it already did, so a
 * broken build cannot loop.
 */
export function reloadOnce(key: string): boolean {
  try {
    const k = `phx-reload:${key}`;
    if (sessionStorage.getItem(k)) return false;
    sessionStorage.setItem(k, "1");
  } catch {
    return false;
  }
  location.reload();
  return true;
}
