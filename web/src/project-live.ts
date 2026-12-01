// Live updates of a project: one server-sent event stream per open project
// (GET /projects/{p}/live). Components subscribe to kinds of changes and
// reload their data through the API, which checks access again.
//
// Some proxies hold event streams back or block them. The stream greets with
// a "hello" event and pings every 25 s; when the greeting does not arrive or
// the pings stop, the page polls /live/poll instead (long polling with a
// cursor, so no change is lost).

import { api } from "./api";

export interface ProjectChange { kind: string; subject: string; actor: string }

/** Changes that alter the page tree, decisions, suggestions or the project itself. */
export const LIST_KINDS = /^(document\.(create|delete|restore|archive|update|draft_start|draft_cancel|draft_publish|restrict|translation|translation_delete|skill|skill_removed|share|unshare|restore_version)|decision\.|suggestion\.|project\.(update|image|image_delete|member|member_remove|template)|favorite\.)/;

/** Delivered when polling may have missed changes (e.g. after a server restart): lists reload. */
const RELOAD: ProjectChange = { kind: "project.update", subject: "", actor: "" };

/** How long the greeting may take, and how long the stream may stay silent (pings come every 25 s). */
const HELLO_MS = 8000;
const SILENT_MS = 65000;

interface Sub { re: RegExp; fn: (changes: ProjectChange[]) => void; delay: number; pending: ProjectChange[]; timer?: ReturnType<typeof setTimeout> }

const subs = new Set<Sub>();
let source: EventSource | undefined;
let watching = "";
let lastSeen = 0;
let watchdog: ReturnType<typeof setInterval> | undefined;
/** Bumped on every watch/stop; a poll loop of an older generation ends. */
let generation = 0;
/** Projects whose stream did not get through: they poll right away next time. */
const pollOnly = new Set<string>();

/** Opens the stream for a project (closing the one of another project). */
export function watchProject(slug: string) {
  if (slug === watching) return;
  stopWatching();
  if (!slug) return;
  watching = slug;
  const gen = generation;
  if (typeof EventSource === "undefined" || pollOnly.has(slug)) {
    void poll(slug, gen);
    return;
  }
  const started = Date.now();
  lastSeen = 0;
  source = new EventSource(`/api/v1/projects/${encodeURIComponent(slug)}/live`);
  const seen = () => (lastSeen = Date.now());
  source.addEventListener("hello", seen);
  source.addEventListener("ping", seen);
  source.addEventListener("change", (e) => {
    seen();
    try {
      deliver(JSON.parse((e as MessageEvent).data) as ProjectChange);
    } catch {
      /* ignore malformed events */
    }
  });
  watchdog = setInterval(() => {
    if (gen !== generation) return;
    const now = Date.now();
    // No greeting yet, or silent for longer than two pings: switch to polling.
    if ((!lastSeen && now - started > HELLO_MS) || (lastSeen && now - lastSeen > SILENT_MS)) {
      pollOnly.add(slug);
      source?.close();
      source = undefined;
      clearInterval(watchdog);
      watchdog = undefined;
      // Anything may have changed while nothing came through.
      deliver(RELOAD);
      void poll(slug, gen);
    }
  }, 2000);
}

export function stopWatching() {
  generation++;
  source?.close();
  source = undefined;
  clearInterval(watchdog);
  watchdog = undefined;
  watching = "";
}

/** Long polling: each request waits up to 25 s for changes after the cursor. */
async function poll(slug: string, gen: number) {
  let cursor = 0;
  let failures = 0;
  while (gen === generation) {
    try {
      const r = await api<{ changes: ProjectChange[]; cursor: number; reset?: boolean }>("GET",
        `/projects/${encodeURIComponent(slug)}/live/poll${cursor ? `?after=${cursor}` : ""}`);
      if (gen !== generation) return;
      failures = 0;
      if (r.reset) deliver(RELOAD);
      for (const c of r.changes ?? []) deliver(c);
      cursor = r.cursor;
    } catch {
      // Offline or the server restarts: wait a little longer each time (at most a minute).
      failures++;
      await new Promise((ok) => setTimeout(ok, Math.min(60000, 2000 * 2 ** Math.min(failures, 5))));
    }
  }
}

/** Calls fn with the changes whose kind matches re, at most every delay ms;
 * while the tab is hidden, changes wait until it is visible again.
 * Returns a function that unsubscribes. */
export function onProjectChange(re: RegExp, fn: (changes: ProjectChange[]) => void, delay = 400): () => void {
  const sub: Sub = { re, fn, delay, pending: [] };
  subs.add(sub);
  return () => {
    clearTimeout(sub.timer);
    subs.delete(sub);
  };
}

/** Hands a change to matching subscribers (exported for tests). */
export function deliver(c: ProjectChange) {
  for (const s of subs) {
    if (!s.re.test(c.kind)) continue;
    s.pending.push(c);
    schedule(s);
  }
}

function schedule(s: Sub) {
  if (s.timer !== undefined) return;
  s.timer = setTimeout(() => {
    s.timer = undefined;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      document.addEventListener("visibilitychange", () => schedule(s), { once: true });
      return;
    }
    const batch = s.pending;
    s.pending = [];
    if (batch.length && subs.has(s)) s.fn(batch);
  }, s.delay);
}
