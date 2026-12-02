// HTML screens of prototypes on the board: drawn as a still picture (an SVG
// image with the HTML in a foreignObject). Pictures never run scripts or
// load anything; playing runs the screen in a sandboxed frame
// (player/proto-player.js). Screens that build their content with scripts
// run once in that same sandbox (opaque origin, no network) for the board:
// the picture shows the page as their scripts left it (snapshotHTML).
import "../player/proto-player.js";

const THEME_VARS = ["bg", "surface", "surface2", "fg", "muted", "line", "accent", "accent-soft", "on-color", "good", "bad", "warn", "font-body", "font-display", "font-mono"];
const PAL = ["gray", "red", "orange", "yellow", "green", "blue", "purple", "pink"];

const cache = new Map<string, string>();

function themeVars(): string {
  const cs = getComputedStyle(document.documentElement);
  return [...THEME_VARS, ...PAL.flatMap((c) => [`tc-${c}`, `tb-${c}`])]
    .map((v) => { const x = cs.getPropertyValue(`--${v}`).trim(); return x ? `--${v}:${x};` : ""; }).join("");
}

const truthy = (v: unknown) => (Array.isArray(v) ? v.length > 0 : !!v && v !== "false" && v !== "0");

/** Whether a data-show condition holds ("var", "!var", "var=value"). */
export function holds(cond: string, vars: Record<string, unknown>): boolean {
  let c = cond.trim();
  if (!c) return true;
  const neg = c.startsWith("!");
  if (neg) c = c.slice(1);
  const i = c.indexOf("=");
  const r = i < 0 ? truthy(vars[c]) : String(vars[c.slice(0, i)] ?? "") === c.slice(i + 1);
  return neg ? !r : r;
}

/** Removes what could run or load something (a picture would ignore it anyway) and shows the variables' start values. */
export function stillMarkup(html: string, vars: Record<string, unknown> = {}): { css: string; body: string } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll<HTMLElement>("[data-show]").forEach((el) => { if (!holds(el.dataset.show ?? "", vars)) el.remove(); });
  doc.querySelectorAll<HTMLElement>("[data-text]").forEach((el) => {
    const v = vars[el.dataset.text ?? ""];
    if (v !== undefined) el.textContent = Array.isArray(v) ? v.join(", ") : String(v);
  });
  doc.querySelectorAll("script, iframe, object, embed, link, meta, base, noscript").forEach((n) => n.remove());
  for (const el of doc.querySelectorAll("*")) {
    for (const a of [...el.attributes]) {
      const v = a.value.trim().toLowerCase();
      if (a.name.startsWith("on") || ((a.name === "src" || a.name === "href" || a.name === "xlink:href") && !v.startsWith("data:") && !v.startsWith("#"))) el.removeAttribute(a.name);
    }
  }
  const css = [...doc.querySelectorAll("style")].map((s) => { const t = s.textContent ?? ""; s.remove(); return t; }).join("\n");
  const ser = new XMLSerializer();
  const body = ser.serializeToString(doc.body);
  return { css, body };
}

/** Whether a screen has scripts (then the board runs it once, snapshotHTML). */
export const screenRuns = (html: string) => /<script/i.test(html);

const snapshots = new Map<string, Promise<string | null>>();
const done = new Map<string, string | null>();
let running = 0;
const waiting: (() => void)[] = [];

/** The snapshot of a screen if it is ready (undefined while it runs or before). */
export function readySnapshot(html: string, w: number, h: number, state: Record<string, unknown> = {}): string | null | undefined {
  return done.get(`${w}x${h}|${themeVars()}|${JSON.stringify(state)}|${html}`);
}

/**
 * Runs a screen's scripts once in the player's sandboxed frame (hidden, w×h,
 * the variables' start values) and returns the page as they left it,
 * without scripts; null when it does not answer within a few seconds.
 * At most two run at a time; results are kept per screen, size, theme and state.
 */
export function snapshotHTML(html: string, w: number, h: number, state: Record<string, unknown> = {}): Promise<string | null> {
  const key = `${w}x${h}|${themeVars()}|${JSON.stringify(state)}|${html}`;
  let p = snapshots.get(key);
  if (p) return p;
  const proto = (globalThis as { PhxProto?: { htmlScreenDoc?: (m: string, host: Element) => string } }).PhxProto;
  const mkDoc = proto?.htmlScreenDoc;
  if (!mkDoc || typeof document === "undefined") return Promise.resolve(null);
  p = (async () => {
    if (running >= 2) await new Promise<void>((r) => waiting.push(r));
    running++;
    try {
      const id = Math.random().toString(36).slice(2);
      // Shortly after loading: the page as it is now, canvases as pictures. (No
      // requestAnimationFrame: browsers do not run it in hidden frames.)
      const grab = `<script>(function(){function send(){try{var d=document.documentElement.cloneNode(true);var src=document.querySelectorAll("canvas"),dst=d.querySelectorAll("canvas");` +
        `for(var i=0;i<src.length&&i<dst.length;i++){try{var im=document.createElement("img");im.src=src[i].toDataURL();im.style.cssText=src[i].style.cssText;im.width=src[i].width;im.height=src[i].height;dst[i].replaceWith(im)}catch(e){}}` +
        `Array.prototype.forEach.call(d.querySelectorAll("script"),function(s){s.remove()});parent.postMessage({phxSnapshot:"${id}",html:"<!doctype html>"+d.outerHTML},"*")}catch(e){parent.postMessage({phxSnapshot:"${id}",html:""},"*")}}` +
        `function go(){setTimeout(send,350)}if(document.readyState==="complete")go();else addEventListener("load",go)})();<\/script>`;
      let doc = mkDoc(html, document.documentElement);
      doc = /<\/body>/i.test(doc) ? doc.replace(/<\/body>(?![\s\S]*<\/body>)/i, grab + "</body>") : doc + grab;
      const fr = document.createElement("iframe");
      fr.setAttribute("sandbox", "allow-scripts");
      fr.setAttribute("aria-hidden", "true");
      fr.tabIndex = -1;
      fr.style.cssText = `position:fixed;left:-${w + 100}px;top:0;width:${w}px;height:${h}px;border:0;opacity:0;pointer-events:none`;
      const result = await new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => finish(null), 4000);
        function finish(v: string | null) {
          clearTimeout(timer);
          removeEventListener("message", onMsg);
          fr.remove();
          resolve(v);
        }
        function onMsg(e: MessageEvent) {
          if (e.source !== fr.contentWindow || !e.data) return;
          // The bridge asks for the variables like in play mode.
          if (e.data.ready) fr.contentWindow?.postMessage({ phxState: JSON.parse(JSON.stringify(state)) }, "*");
          if (e.data.phxSnapshot === id) finish(typeof e.data.html === "string" && e.data.html ? e.data.html : null);
        }
        addEventListener("message", onMsg);
        fr.srcdoc = doc;
        document.body.append(fr);
      });
      done.set(key, result);
      return result;
    } finally {
      running--;
      waiting.shift()?.();
    }
  })();
  snapshots.set(key, p);
  if (snapshots.size > 64) snapshots.delete(snapshots.keys().next().value!);
  return p;
}

/** A data: URL of the HTML drawn at w×h in the current theme. */
export function htmlScreenImage(html: string, w: number, h: number, state: Record<string, unknown> = {}): string {
  const vars = themeVars();
  const key = `${w}x${h}|${vars}|${JSON.stringify(state)}|${html}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { css, body } = stillMarkup(html, state);
  const esc = (s: string) => s.replace(/]]>/g, "]]&gt;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="${w}" height="${h}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;overflow:hidden">` +
    `<style><![CDATA[:root,body{${vars}}body{margin:0;min-height:100%;font-family:var(--font-body,system-ui,sans-serif);color:var(--fg);background:var(--surface);font-size:15px;line-height:1.45}[hidden]{display:none!important}${esc(css)}]]></style>` +
    `${body}</div></foreignObject></svg>`;
  const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  if (cache.size > 64) cache.delete(cache.keys().next().value!);
  cache.set(key, url);
  return url;
}

// ---- bitmaps for zoomed-out boards ---------------------------------------------

/**
 * Scales at which screens are drawn as bitmaps. A screen drawn as SVG with
 * HTML inside is laid out and rasterized again on every pan and zoom step,
 * which makes boards with many screens lag; a bitmap only gets scaled. Above
 * the largest scale only a few screens fit into view, so they stay vector.
 */
const BITMAP_SCALES = [0.125, 0.25, 0.5];

/** The bitmap scale for a board zoom (null: draw the screen as vector). */
export function bitmapScale(zoom: number, dpr = globalThis.devicePixelRatio || 1): number | null {
  const need = zoom * dpr;
  return BITMAP_SCALES.find((s) => need <= s) ?? null;
}

const bitmaps = new Map<string, string>(); // `${scale}|${svg URL}` → blob: URL
const bitmapJobs = new Map<string, Promise<string | null>>();
let rastering = 0;
const rasterQueue: (() => void)[] = [];

/** A ready bitmap of a screen picture: at this scale, else at any scale (best first). */
export function readyBitmap(svgURL: string, scale: number): string | undefined {
  for (const s of [scale, ...[...BITMAP_SCALES].reverse()]) {
    const k = `${s}|${svgURL}`, hit = bitmaps.get(k);
    if (hit) {
      // Recently shown bitmaps are the last to be forgotten.
      bitmaps.delete(k);
      bitmaps.set(k, hit);
      return hit;
    }
  }
  return undefined;
}

/** Draws a screen picture (htmlScreenImage) into a bitmap at a scale; three at a time. */
export function screenBitmap(svgURL: string, w: number, h: number, scale: number): Promise<string | null> {
  const key = `${scale}|${svgURL}`;
  const hit = bitmaps.get(key);
  if (hit) return Promise.resolve(hit);
  let job = bitmapJobs.get(key);
  if (job) return job;
  if (typeof document === "undefined") return Promise.resolve(null);
  job = (async () => {
    if (rastering >= 3) await new Promise<void>((r) => rasterQueue.push(r));
    rastering++;
    try {
      const img = new Image();
      img.src = svgURL;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r));
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      bitmaps.set(key, url);
      // Keep memory bounded: forget the oldest bitmaps.
      while (bitmaps.size > 160) {
        const [k, u] = bitmaps.entries().next().value!;
        bitmaps.delete(k);
        URL.revokeObjectURL(u);
      }
      return url;
    } catch {
      return null;
    } finally {
      bitmapJobs.delete(key);
      rastering--;
      rasterQueue.shift()?.();
    }
  })();
  bitmapJobs.set(key, job);
  return job;
}

// ---- pictures for server-side screenshots -------------------------------------

let fontCSS: Promise<string> | undefined;

/** The app's body and display fonts as @font-face rules with data: URLs (pictures cannot load files). */
function inlineFonts(): Promise<string> {
  fontCSS ??= (async () => {
    const cs = getComputedStyle(document.documentElement);
    const wanted = `${cs.getPropertyValue("--font-body")},${cs.getPropertyValue("--font-display")}`.toLowerCase();
    const rules: CSSFontFaceRule[] = [];
    for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
      let list: CSSRuleList;
      try { list = sheet.cssRules; } catch { continue; }
      for (const r of list) if (r instanceof CSSFontFaceRule) rules.push(r);
    }
    const out: string[] = [];
    for (const r of rules) {
      const fam = r.style.getPropertyValue("font-family").replace(/["']/g, "").trim();
      const url = /url\(["']?([^"')]+)["']?\)/.exec(r.style.getPropertyValue("src"))?.[1];
      if (!fam || !url || !wanted.includes(fam.toLowerCase())) continue;
      try {
        const b = await (await fetch(url)).blob();
        const data = await new Promise<string>((ok) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result)); fr.readAsDataURL(b); });
        out.push(`@font-face{font-family:"${fam}";src:url(${data}) format("woff2");font-weight:${r.style.getPropertyValue("font-weight") || "400"}}`);
      } catch { /* the picture falls back to system fonts */ }
    }
    return out.join("");
  })();
  return fontCSS;
}

/** Whether the app shows the dark theme now. */
export function darkTheme(): boolean {
  const t = document.documentElement.dataset.theme;
  return t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
}

async function sha256hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The server's file name of a screen's picture (internal/core/screen_pictures.go). */
export async function screenPictureName(frameID: string, html: string, w: number, h: number, dark: boolean): Promise<string> {
  const key = `${html}|${w}x${h}${screenRuns(html) ? "|run" : ""}`;
  return `screen-${(await sha256hex(frameID)).slice(0, 8)}-${(await sha256hex(key)).slice(0, 16)}-${dark ? "dark" : "light"}.png`;
}

/** A PNG of an HTML screen as the board shows it, with the app's fonts. */
export async function screenPicturePNG(html: string, w: number, h: number, state: Record<string, unknown> = {}): Promise<Blob> {
  if (screenRuns(html)) html = (await snapshotHTML(html, w, h, state)) ?? html;
  const fonts = await inlineFonts();
  const { css, body } = stillMarkup(html, state);
  const esc = (s: string) => s.replace(/]]>/g, "]]&gt;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="${w}" height="${h}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;overflow:hidden">` +
    `<style><![CDATA[${esc(fonts)}:root,body{${themeVars()}}body{margin:0;min-height:100%;font-family:var(--font-body,system-ui,sans-serif);color:var(--fg);background:var(--surface);font-size:15px;line-height:1.45}[hidden]{display:none!important}${esc(css)}]]></style>` +
    `${body}</div></foreignObject></svg>`;
  const img = new Image();
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  await img.decode();
  await new Promise((r) => setTimeout(r, 60)); // fonts inside the picture
  const c = document.createElement("canvas");
  c.width = Math.round(w);
  c.height = Math.round(h);
  const g = c.getContext("2d")!;
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() || "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("no picture"))), "image/png"));
}
