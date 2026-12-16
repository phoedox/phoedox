// Pictures of single blocks of a page (Gantt charts, diagrams, tables …),
// made in the browser. The block is copied through its shadow roots into a
// self-contained tree with inline styles, embedded pictures and fonts. A
// block that is one SVG stays a real vector picture; anything else is wrapped
// in an SVG foreignObject and drawn onto a canvas for PNG, JPEG or WebP.

export type ImageFormat = "png" | "jpeg" | "webp" | "svg";

/** Blocks of a page that can be saved as a picture ("Export as image", block_picture). */
export const EXPORTABLE = ["phx-mermaid", "phx-chart", "phx-block", "phx-plugin-block", "phx-dbmodel", "phx-compare", "phx-steps", "phx-tabs", "phx-status",
  "phx-entity-card", "phx-query-block", "phx-calendar-block", "phx-math", "phx-board-embed", "table", "pre"].join(",");

/** The kind of a block: its block kind (chart, gantt …) or its element name. */
export function blockKind(block: Element): string {
  return (block as HTMLElement).dataset?.kind || block.localName.replace(/^phx-/, "").replace(/-block$/, "");
}

export interface SnapshotOptions {
  format: ImageFormat;
  /** CSS colour behind the block; null keeps it transparent (not for JPEG). */
  background: string | null;
  /** Pixel ratio of raster pictures (1–4). */
  scale: number;
  /** Room around the block in CSS pixels. */
  padding: number;
}

export interface Snapshot {
  blob: Blob;
  width: number;
  height: number;
  /** True when the SVG holds only vector shapes (no embedded HTML). */
  vector: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SKIP = new Set(["SCRIPT", "STYLE", "LINK", "TEMPLATE", "NOSCRIPT", "META", "TITLE"]);
const MIME: Record<Exclude<ImageFormat, "svg">, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };

/** Styles that make SVG shapes look as they do on the page. */
const SVG_PROPS = [
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap",
  "stroke-linejoin", "stroke-miterlimit", "opacity", "color", "font-family", "font-size", "font-weight", "font-style", "letter-spacing",
  "text-anchor", "dominant-baseline", "alignment-baseline", "text-decoration", "visibility", "display", "marker-start", "marker-mid", "marker-end",
  "paint-order", "mix-blend-mode", "filter", "clip-path", "mask", "white-space",
];
/** Never copied: they only matter for interaction or animation. */
const IGNORED = new Set(["cursor", "pointer-events", "user-select", "-webkit-user-select", "transition", "transition-property", "transition-duration",
  "transition-delay", "transition-timing-function", "animation", "animation-name", "animation-duration", "will-change", "caret-color", "touch-action"]);

let defaultsDoc: Document | undefined;
const defaults = new Map<string, Map<string, string>>();

/** The browser's own styles of a tag, without the app's style sheets. */
function defaultStyle(tag: string): Map<string, string> {
  let d = defaults.get(tag);
  if (d) return d;
  if (!defaultsDoc) {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
    document.body.append(frame);
    defaultsDoc = frame.contentDocument!;
    defaultsDoc.open();
    defaultsDoc.write("<!doctype html><html><body></body></html>");
    defaultsDoc.close();
  }
  const el = defaultsDoc.createElement(tag);
  defaultsDoc.body.append(el);
  const cs = defaultsDoc.defaultView!.getComputedStyle(el);
  d = new Map();
  for (let i = 0; i < cs.length; i++) d.set(cs[i], cs.getPropertyValue(cs[i]));
  el.remove();
  defaults.set(tag, d);
  return d;
}

/** Inline style text of an HTML element: what differs from the browser default. */
function htmlStyle(src: Element, tag: string, pseudo?: string): string {
  const cs = getComputedStyle(src, pseudo);
  const def = defaultStyle(tag);
  const out: string[] = [];
  for (let i = 0; i < cs.length; i++) {
    const p = cs[i];
    if (IGNORED.has(p) || p.startsWith("--")) continue;
    const v = cs.getPropertyValue(p);
    if (v !== def.get(p)) out.push(`${p}:${v}`);
  }
  return out.join(";");
}

function svgStyle(src: Element): string {
  const cs = getComputedStyle(src);
  return SVG_PROPS.map((p) => [p, cs.getPropertyValue(p)] as const).filter(([, v]) => v !== "").map(([p, v]) => `${p}:${v}`).join(";");
}

const urls = new Map<string, Promise<string>>();

/** A same-origin (or CORS) picture or font as data: URL; "" when it cannot be read. */
function dataURL(url: string): Promise<string> {
  if (!url || url.startsWith("data:")) return Promise.resolve(url);
  let p = urls.get(url);
  if (!p) {
    p = fetch(url, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => new Promise<string>((ok) => {
        const fr = new FileReader();
        fr.onload = () => ok(String(fr.result));
        fr.onerror = () => ok("");
        fr.readAsDataURL(b);
      }))
      .catch(() => "");
    urls.set(url, p);
  }
  return p;
}

interface Ctx { pending: Promise<void>[]; fonts: Set<string>; box?: DOMRect; skipped?: number; wrap?: number }

/** Scrolled content wider than this (CSS pixels) wraps in a picture instead of
 *  growing: a one-line SVG or minified JSON would need a canvas far beyond what
 *  browsers draw. */
export const MAX_SCROLL_WIDTH = 2400;
/** Largest canvas a picture is drawn on: side and area that every current
 *  browser (Safari is the strictest) still draws. */
const MAX_CANVAS_SIDE = 16384;
const MAX_CANVAS_AREA = 16_777_216;

/**
 * Controls are left out of pictures: action buttons (class "ghost", as in
 * Phoedox and the official plugins), toolbars, and anything a block marks
 * with data-export="skip" or the class phx-no-export. Buttons that are the
 * content (a poll's options) stay.
 */
export function isControl(el: Element): boolean {
  if (el.getAttribute("data-export") === "skip" || el.classList.contains("phx-no-export")) return true;
  if (el.getAttribute("role") === "toolbar") return true;
  return el.localName === "button" && el.classList.contains("ghost");
}

/** The nodes an element shows: its shadow tree (with slots filled) or its children. */
function shown(el: Element): Node[] {
  const root = (el as HTMLElement).shadowRoot;
  return [...(root ?? el).childNodes];
}

function copyChildren(nodes: Iterable<Node>, into: Element, ctx: Ctx) {
  for (const n of nodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      into.append(n.textContent ?? "");
    } else if (n instanceof HTMLSlotElement) {
      const assigned = n.assignedNodes({ flatten: true });
      copyChildren(assigned.length ? assigned : n.childNodes, into, ctx);
    } else if (n instanceof Element) {
      const c = copy(n, ctx);
      if (c) into.append(c);
    }
  }
}

/** A static copy of an element with its looks inlined; null for what is not shown. */
function copy(src: Element, ctx: Ctx): Element | null {
  if (SKIP.has(src.tagName.toUpperCase())) return null;
  if (isControl(src)) {
    ctx.skipped = (ctx.skipped ?? 0) + 1;
    return null;
  }
  const cs = getComputedStyle(src);
  if (cs.display === "none") return null;
  // Hidden tooltips and popovers would only make the picture larger.
  const invisible = cs.visibility === "hidden" || cs.opacity === "0";
  if (invisible && (src instanceof SVGElement || cs.position === "absolute" || cs.position === "fixed")) return null;
  ctx.fonts.add(cs.fontFamily);
  if (src instanceof SVGElement) {
    const el = document.createElementNS(SVG_NS, src.localName);
    for (const a of src.attributes) if (a.name !== "class" && a.name !== "style") el.setAttributeNS(a.namespaceURI, a.name, a.value);
    if (src.localName !== "defs") el.setAttribute("style", svgStyle(src));
    // An SVG inside HTML keeps the size it is shown at: width="100%" with a
    // max-width style (Mermaid) would otherwise grow to the full width.
    if (src instanceof SVGSVGElement && !src.ownerSVGElement) {
      const r = src.getBoundingClientRect();
      el.setAttribute("width", String(Math.ceil(r.width)));
      el.setAttribute("height", String(Math.ceil(r.height)));
    }
    if (src.localName === "image") {
      const href = src.getAttribute("href") ?? src.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "";
      ctx.pending.push(dataURL(new URL(href, location.href).href).then((u) => el.setAttribute("href", u)));
    }
    copyChildren(src.localName === "foreignObject" ? src.childNodes : shown(src), el, ctx);
    return el;
  }
  const tag = src.localName;
  if (tag === "img") {
    const img = src as HTMLImageElement;
    const el = document.createElement("img");
    el.setAttribute("style", htmlStyle(src, "img") + `;width:${img.width}px;height:${img.height}px`);
    if (img.alt) el.alt = img.alt;
    ctx.pending.push(dataURL(img.currentSrc || img.src).then((u) => { if (u) el.src = u; }));
    return el;
  }
  if (tag === "canvas") {
    const el = document.createElement("img");
    el.setAttribute("style", htmlStyle(src, "img"));
    try {
      el.src = (src as HTMLCanvasElement).toDataURL("image/png");
    } catch {
      /* a canvas with pictures of other sites cannot be read */
    }
    return el;
  }
  if (tag === "iframe" || tag === "video" || tag === "object" || tag === "embed") {
    const el = document.createElement("div");
    el.setAttribute("style", htmlStyle(src, "div") + `;width:${(src as HTMLElement).offsetWidth}px;height:${(src as HTMLElement).offsetHeight}px;background:color-mix(in srgb, currentColor 8%, transparent)`);
    return el;
  }
  // Own elements (phx-…) become plain boxes, so nothing upgrades them again.
  const as = tag.includes("-") ? (cs.display.startsWith("inline") ? "span" : "div") : tag;
  const el = document.createElement(as);
  for (const a of ["colspan", "rowspan", "dir", "lang", "open"]) if (src.hasAttribute(a)) el.setAttribute(a, src.getAttribute(a)!);
  let style = htmlStyle(src, as);
  // Wrappers as large as the block itself lose their outer spacing.
  const r = src.getBoundingClientRect();
  const b = ctx.box;
  if (b && Math.abs(r.top - b.top) < 1 && Math.abs(r.left - b.left) < 1 && Math.abs(r.width - b.width) < 1 && Math.abs(r.height - b.height) < 1) {
    style += ";margin:0";
    // The card a block sits in on the page (surface, border, shadow) is not
    // part of the picture: a transparent picture stays transparent. Tables
    // and code keep their look, it is their content.
    if (tag !== "table" && tag !== "pre") style += ";background:none;border-color:transparent;box-shadow:none";
  }
  // Scrolled content is shown in full; very long lines wrap at the width the
  // block has on the page instead.
  const h = src as HTMLElement;
  let wraps = false;
  if (ctx.wrap && /^(pre|nowrap)$/.test(cs.whiteSpace)) style += ";white-space:pre-wrap;overflow-wrap:anywhere";
  if (/(auto|scroll|hidden)/.test(cs.overflowX + cs.overflowY) && (h.scrollWidth > h.clientWidth + 1 || h.scrollHeight > h.clientHeight + 1)) {
    wraps = h.scrollWidth > Math.max(MAX_SCROLL_WIDTH, h.clientWidth);
    style += wraps
      ? `;overflow:visible;width:${r.width}px;box-sizing:border-box;max-width:none;height:auto;max-height:none;white-space:pre-wrap;overflow-wrap:anywhere`
      : `;overflow:visible;width:${h.scrollWidth}px;max-width:none;height:auto;max-height:none`;
  }
  el.setAttribute("style", style);
  if (src instanceof HTMLTextAreaElement) {
    el.textContent = src.value;
    return el;
  }
  if (src instanceof HTMLInputElement) {
    if (src.type) el.setAttribute("type", src.type);
    if (src.checked) el.setAttribute("checked", "");
    el.setAttribute("value", src.value);
    return el;
  }
  // Text that style sheets add before or after the content (::before, ::after).
  const pseudo = (which: "::before" | "::after") => {
    const pc = getComputedStyle(src, which).content;
    if (!pc || pc === "none" || pc === "normal" || !/^["']/.test(pc)) return undefined;
    const span = document.createElement("span");
    span.setAttribute("style", htmlStyle(src, "span", which));
    span.textContent = pc.slice(1, -1).replace(/\\([0-9a-f]{1,6}) ?/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)));
    return span;
  };
  const before = pseudo("::before");
  if (before) el.append(before);
  const skipped = ctx.skipped ?? 0;
  if (wraps) ctx.wrap = (ctx.wrap ?? 0) + 1;
  copyChildren(shown(src), el, ctx);
  if (wraps) ctx.wrap!--;
  // A row that held only controls (a block's footer) leaves no empty gap.
  if ((ctx.skipped ?? 0) > skipped && !el.textContent?.trim() && !el.querySelector("img,svg,canvas,input,textarea")) return null;
  const after = pseudo("::after");
  if (after) el.append(after);
  return el;
}

/** The SVG a block consists of, when it is nothing but one picture. */
export function soleSvg(el: Element): SVGSVGElement | undefined {
  const all: SVGSVGElement[] = [];
  const walk = (n: Element) => {
    for (const c of shown(n)) {
      if (!(c instanceof Element)) continue;
      if (c instanceof SVGSVGElement) all.push(c);
      else if (!SKIP.has(c.tagName.toUpperCase())) walk(c);
    }
    if (n instanceof HTMLSlotElement) for (const c of n.assignedElements({ flatten: true })) walk(c);
  };
  walk(el);
  const area = (r: DOMRect) => r.width * r.height;
  const box = area(el.getBoundingClientRect());
  const big = all.filter((s) => area(s.getBoundingClientRect()) > box * 0.6);
  if (big.length !== 1) return undefined;
  // Text or controls next to the picture need the HTML route.
  const text = (n: Node): string => n instanceof SVGSVGElement ? "" : n.nodeType === Node.TEXT_NODE ? n.textContent ?? "" :
    n instanceof Element && !SKIP.has(n.tagName.toUpperCase()) && getComputedStyle(n).display !== "none" ? shown(n).map(text).join("") : "";
  return text(el).trim() ? undefined : big[0];
}

let fontCss: Promise<Map<string, string[]>> | undefined;

/** @font-face rules of the page, by family (same-origin style sheets). */
function fontFaces(): Promise<Map<string, string[]>> {
  fontCss ??= (async () => {
    const out = new Map<string, string[]>();
    const sheets = [...document.styleSheets, ...document.adoptedStyleSheets];
    for (const s of sheets) {
      let rules: CSSRuleList;
      try {
        rules = s.cssRules;
      } catch {
        continue;
      }
      for (const r of rules) {
        if (!(r instanceof CSSFontFaceRule)) continue;
        const fam = r.style.getPropertyValue("font-family").replace(/["']/g, "").trim().toLowerCase();
        let css = r.cssText;
        const base = s.href ?? location.href;
        for (const m of css.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
          const u = await dataURL(new URL(m[1], base).href);
          if (u) css = css.replace(m[0], `url("${u}")`);
        }
        out.set(fam, [...(out.get(fam) ?? []), css]);
      }
    }
    return out;
  })();
  return fontCss;
}

async function embeddedFonts(used: Set<string>): Promise<string> {
  const faces = await fontFaces();
  const names = new Set([...used].flatMap((f) => f.split(",").map((x) => x.replace(/["']/g, "").trim().toLowerCase())));
  return [...faces].filter(([fam]) => names.has(fam)).flatMap(([, css]) => css).join("\n");
}


/** Makes a picture of a block on the page. */
export async function snapshot(el: Element, opt: SnapshotOptions): Promise<Snapshot> {
  const ctx: Ctx = { pending: [], fonts: new Set() };
  const pad = Math.max(0, opt.padding);
  const svgEl = soleSvg(el);
  const outer = document.createElementNS(SVG_NS, "svg");
  outer.setAttribute("xmlns", SVG_NS);
  let w: number, h: number;
  let content: Element;
  if (svgEl) {
    const r = svgEl.getBoundingClientRect();
    w = Math.ceil(r.width);
    h = Math.ceil(r.height);
    content = copy(svgEl, ctx)!;
    content.setAttribute("x", String(pad));
    content.setAttribute("y", String(pad));
    content.setAttribute("width", String(w));
    content.setAttribute("height", String(h));
    if (!content.getAttribute("viewBox")) {
      const vb = svgEl.viewBox.baseVal;
      content.setAttribute("viewBox", vb && vb.width ? `${vb.x} ${vb.y} ${vb.width} ${vb.height}` : `0 0 ${w} ${h}`);
    }
  } else {
    ctx.box = el.getBoundingClientRect();
    const root = copy(el, ctx) as HTMLElement | null;
    if (!root) throw new Error("nothing to show");
    root.style.margin = "0";
    root.style.display = "flow-root";
    // Measure the copy as it lays out on its own (scrolled parts shown in full).
    const probe = document.createElement("div");
    probe.style.cssText = `position:fixed;left:-100000px;top:0;width:${Math.ceil(el.getBoundingClientRect().width)}px`;
    probe.append(root);
    document.body.append(probe);
    root.style.width = `${Math.ceil(Math.max(el.getBoundingClientRect().width, root.scrollWidth))}px`;
    root.style.boxSizing = "border-box";
    w = Math.ceil(Math.max(root.scrollWidth, root.getBoundingClientRect().width));
    h = Math.ceil(root.getBoundingClientRect().height);
    probe.remove();
    const fo = document.createElementNS(SVG_NS, "foreignObject");
    fo.setAttribute("x", String(pad));
    fo.setAttribute("y", String(pad));
    fo.setAttribute("width", String(w));
    fo.setAttribute("height", String(h));
    const wrap = document.createElementNS(XHTML_NS, "div");
    wrap.setAttribute("style", `width:${w}px;height:${h}px`);
    wrap.append(root);
    fo.append(wrap);
    content = fo;
  }
  const W = w + 2 * pad;
  const H = h + 2 * pad;
  outer.setAttribute("width", String(W));
  outer.setAttribute("height", String(H));
  outer.setAttribute("viewBox", `0 0 ${W} ${H}`);
  await Promise.all(ctx.pending);
  const fonts = await embeddedFonts(ctx.fonts);
  if (fonts) {
    const st = document.createElementNS(SVG_NS, "style");
    st.textContent = fonts;
    outer.append(st);
  }
  const bg = opt.format === "jpeg" ? opt.background ?? "#ffffff" : opt.background;
  if (bg) {
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("width", "100%");
    rect.setAttribute("height", "100%");
    rect.setAttribute("fill", bg);
    outer.append(rect);
  }
  outer.append(content);
  const text = new XMLSerializer().serializeToString(outer);
  const svgText = `<?xml version="1.0" encoding="UTF-8"?>\n${text}`;
  if (opt.format === "svg") return { blob: new Blob([svgText], { type: "image/svg+xml" }), width: W, height: H, vector: !!svgEl };
  return rasterize(text, W, H, opt.format, opt.scale);
}

/** Pixel ratio for a W × H picture: the asked one (1–4), lowered so the canvas
 *  stays within what browsers draw. */
export function canvasScale(W: number, H: number, ratio: number): number {
  const asked = Math.min(4, Math.max(1, ratio));
  return Math.min(asked, MAX_CANVAS_SIDE / W, MAX_CANVAS_SIDE / H, Math.sqrt(MAX_CANVAS_AREA / (W * H)));
}

/** Draws an SVG picture (W × H CSS pixels) as PNG, JPEG or WebP at the given pixel ratio. */
export async function rasterize(text: string, W: number, H: number, format: Exclude<ImageFormat, "svg">, ratio: number): Promise<Snapshot> {
  const scale = canvasScale(W, H, ratio);
  const img = new Image();
  img.decoding = "sync";
  await new Promise<void>((ok, bad) => {
    img.onload = () => ok();
    img.onerror = () => bad(new Error("picture failed"));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const g = canvas.getContext("2d")!;
  g.scale(scale, scale);
  g.drawImage(img, 0, 0, W, H);
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, MIME[format], 0.92));
  if (!blob) throw new Error("picture failed");
  return { blob, width: canvas.width, height: canvas.height, vector: false };
}

/** Name for a downloaded picture: page slug, block kind, extension. */
export function pictureName(page: string, block: Element, format: ImageFormat): string {
  const kind = blockKind(block);
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${[clean(page), clean(kind)].filter(Boolean).join("-") || "block"}.${format === "jpeg" ? "jpg" : format}`;
}

