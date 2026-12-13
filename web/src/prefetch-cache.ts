// The cache behind prefetching pages (prefetch.ts): GET requests started
// before a page view needs them, each used once and only while fresh.
import { ApiError, api, type Doc } from "./api";

/** How long a prefetched answer may be used. */
export const TTL = 15_000;

interface Entry { at: number; res: Promise<unknown> }
const cache = new Map<string, Entry>();

/** The API path of a page in a language ("" = main language). */
export function docPath(project: string, ref: string, lang: string): string {
  return `/projects/${project}/documents/${ref}${lang ? `?lang=${lang}` : ""}`;
}

/** The page a link opens in the current project: /p/<project>/d/<ref>, nothing after it. */
export function pageLink(href: string, origin: string, project: string | undefined): { project: string; ref: string } | null {
  if (!project) return null;
  let u: URL;
  try {
    u = new URL(href, origin);
  } catch {
    return null;
  }
  if (u.origin !== origin) return null;
  const m = /^\/p\/([^/]+)\/d\/([^/]+)\/?$/.exec(u.pathname);
  if (!m || m[1] !== project) return null;
  return { project: m[1], ref: m[2] };
}

function prefetchGet(path: string, now: number): Promise<unknown> | undefined {
  const e = cache.get(path);
  if (e && now - e.at < TTL) return undefined;
  const res = api("GET", path);
  // A clear answer is kept (no draft: 404); a network or server failure is
  // not, so the page view asks again.
  res.catch((e) => {
    if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500) cache.delete(path);
  });
  cache.set(path, { at: now, res });
  return res;
}

/** Starts loading a page (and its draft when withDraft says so) unless that runs already. */
export function prefetchPage(project: string, ref: string, lang: string, withDraft: (d: Doc) => boolean, now = Date.now()) {
  const doc = prefetchGet(docPath(project, ref, lang), now) as Promise<Doc> | undefined;
  doc?.then((d) => {
    if (withDraft(d)) prefetchGet(`/projects/${project}/documents/${d.id}/draft`, now);
  }, () => {});
}

/** A prefetched GET, once (later views load fresh), or a new request. */
export function cachedGet<T>(path: string, now = Date.now()): Promise<T> {
  const e = cache.get(path);
  cache.delete(path);
  if (e && now - e.at < TTL) return e.res as Promise<T>;
  return api<T>("GET", path);
}

/** Drops every prefetched answer (a page changed meanwhile). */
export function forgetPrefetched() {
  cache.clear();
}
