import "./duplicates";
import { LitElement, css, html, nothing, svg } from "lit";
import { ApiError, api, type Edge, type Entity } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { bounds, layout, type Pos } from "../graph-layout";
import { RING_STEP, degrees, mergeEdges, neighbourGroups, neighbourhood, placeLabels, ringLayout, type Group, type Head, type LabelBox, type Pair } from "../graph-focus";
import { findKind, groupColor, kindName, loadModel, relLabel, type Model } from "../model";
import { navigate } from "../state";
import { base } from "./shared";

type Graph = { entities: Entity[]; edges: Edge[] };
type Scope = "local" | "all";

/** From this many entries the graph opens around one entry instead of showing everything. */
export const LOCAL_FROM = 150;
const R = 15; // node radius in layout units
const FONT = 11; // label size on screen, in pixels
const MS = 380;

const ease = (t: number) => 1 - Math.pow(1 - t, 4);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The knowledge graph of a project. Large projects open around one entry
 * (with one or more steps of neighbours); the whole graph is a switch away.
 * Selecting an entry puts its neighbours on a ring around it, grouped by
 * relation; labels never overlap.
 */
export class PhxGraphView extends LitElement {
  static properties = {
    project: {}, embedded: { type: Boolean, reflect: true }, g: { state: true }, model: { state: true }, off: { state: true }, offRel: { state: true },
    query: { state: true }, sel: { state: true }, scope: { state: true }, depth: { state: true }, error: { state: true }, frame: { state: true },
  };
  static styles = [base, css`
    :host { display: block; }
    .head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
    .head h1 { margin-right: auto; }
    .bar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; }
    .bar input { max-width: 240px; }
    .kf { all: unset; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; padding: 3px 9px; border-radius: 999px; cursor: pointer;
      border: 1px solid var(--line); color: var(--fg); background: var(--surface); transition: opacity var(--dur-fast) ease; }
    .kf[aria-pressed="false"] { opacity: .45; }
    .kf:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .kf .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
    .kf.rel .dot { border-radius: calc(var(--radius) * 0.25); background: var(--muted); }
    .seg { display: inline-flex; border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
    .seg button { border: 0; border-radius: 0; padding: 4px 10px; font-size: 12.5px; background: none; color: var(--muted); }
    .seg button[aria-pressed=true] { background: var(--surface2); color: var(--fg); }
    .steps { display: inline-flex; align-items: center; gap: 4px; font-size: 12.5px; color: var(--muted); }
    .steps button { padding: 2px 8px; }
    .steps b { color: var(--fg); min-width: 1ch; text-align: center; }
    .stage { position: relative; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.5); background: var(--surface); overflow: hidden; }
    svg.g { display: block; width: 100%; height: min(70vh, 720px); touch-action: none; cursor: grab; user-select: none; }
    svg.g.panning { cursor: grabbing; }
    svg.g:focus { outline: none; }
    .nd { cursor: pointer; transition: opacity var(--dur-fast) ease; }
    .nd circle { fill: var(--surface); stroke: var(--c); stroke-width: 2; }
    .nd.sel circle { fill: color-mix(in srgb, var(--c) 18%, var(--surface)); stroke-width: 3; }
    .nd.hit circle { stroke: var(--accent); stroke-width: 3; }
    .nd .ico { color: var(--c); }
    .nd:focus { outline: none; }
    .nd:focus-visible circle { stroke: var(--accent); stroke-width: 3.5; }
    text.lb { fill: var(--fg); paint-order: stroke; stroke: var(--surface); stroke-linejoin: round; pointer-events: none; }
    text.lb.sel { font-weight: 600; }
    text.gh { fill: var(--muted); font-weight: 600; text-anchor: middle; paint-order: stroke; stroke: var(--surface); stroke-linejoin: round; pointer-events: none; }
    .dim { opacity: .08; }
    line.ed { stroke: var(--line); stroke-width: 1.2; transition: opacity var(--dur-fast) ease; }
    line.ed.on { stroke: var(--muted); stroke-width: 1.6; }
    line.ed.dim { opacity: .25; }
    .zoom { position: absolute; right: 10px; top: 10px; display: flex; flex-direction: column; gap: 4px; }
    .zoom button { padding: 5px 8px; }
    .card { position: absolute; left: 10px; bottom: 10px; max-width: min(340px, calc(100% - 20px)); padding: 12px 14px; box-shadow: 0 6px 24px color-mix(in srgb, var(--shade) 12%, transparent);
      transition: opacity var(--dur) var(--ease-out), transform var(--dur) var(--ease-out);
      @starting-style { opacity: 0; transform: translateY(6px); } }
    .card h3 { font-size: 16px; margin-bottom: 4px; }
    .card .row { gap: 6px; }
    .count { position: absolute; left: 12px; top: 10px; font-size: 12px; color: var(--muted); pointer-events: none; }
    .empty { padding: 40px 20px; text-align: center; }
    @media (prefers-reduced-motion: reduce) { .card { transition: opacity var(--dur) ease; @starting-style { opacity: 0; transform: none; } } }
  `];
  project = "";
  embedded = false;
  g?: Graph;
  model?: Model;
  /** Kinds and relations switched off in the filters. */
  off = new Set<string>();
  offRel = new Set<string>();
  query = "";
  /** The selected entry; in the local scope it is also the centre. */
  sel = "";
  scope: Scope = "all";
  depth = 1;
  error = "";
  frame = 0;
  private pairs: Pair[] = [];
  private deg = new Map<string, number>();
  private global?: Map<string, Pos>;
  /** Shown positions, where the animation goes, and where it came from. */
  private cur = new Map<string, Pos>();
  private target = new Map<string, Pos>();
  private from = new Map<string, Pos>();
  private heads: Head[] = [];
  /** Neighbours on the ring, in ring order. */
  private ring: string[] = [];
  private center?: Pos;
  /** Entries in the current scope (local) or all of them. */
  private ids = new Set<string>();
  private trail: string[] = [];
  private view = { k: 1, x: 0, y: 0 };
  private viewFrom = { k: 1, x: 0, y: 0 };
  private viewTo = { k: 1, x: 0, y: 0 };
  private t0 = 0;
  private raf = 0;
  private size = { w: 1000, h: 700 };
  private ro?: ResizeObserver;
  private loaded = "";
  private pan?: { id: number; x: number; y: number; vx: number; vy: number; moved: number };
  private reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  disconnectedCallback() {
    super.disconnectedCallback();
    this.ro?.disconnect();
    cancelAnimationFrame(this.raf);
  }

  async willUpdate() {
    if (this.loaded === this.project) return;
    this.loaded = this.project;
    try {
      const [g, m] = await Promise.all([api<Graph>("GET", `/projects/${this.project}/graph`), loadModel(this.project)]);
      g.entities ??= [];
      g.edges ??= [];
      this.pairs = mergeEdges(g.edges);
      this.deg = degrees(this.pairs);
      this.global = undefined;
      this.cur.clear();
      this.trail = [];
      this.scope = g.entities.length >= LOCAL_FROM ? "local" : "all";
      this.sel = this.scope === "local" ? this.start(g.entities) : "";
      this.model = m;
      this.g = g;
      this.arrange(false);
    } catch (e) {
      this.error = e instanceof ApiError ? e.text : t("error.unknown");
    }
  }

  updated() {
    const st = this.renderRoot.querySelector<HTMLElement>(".stage");
    if (st && !this.ro) {
      this.ro = new ResizeObserver(() => {
        const svgEl = this.renderRoot.querySelector("svg.g");
        if (!svgEl) return;
        const r = svgEl.getBoundingClientRect();
        if (r.width < 10 || (Math.abs(r.width - this.size.w) < 1 && Math.abs(r.height - this.size.h) < 1)) return;
        this.size = { w: r.width, h: r.height };
        this.view = this.viewTo = this.fit();
        this.frame++;
      });
      this.ro.observe(st);
    }
  }

  /** The entry a large graph opens around: ?entry= in the address, else the best connected one. */
  private start(es: Entity[]) {
    const want = new URLSearchParams(location.search).get("entry");
    const hit = want && es.find((e) => e.slug === want || e.id === want);
    if (hit) return hit.id;
    let best = es[0]?.id ?? "";
    for (const e of es) if ((this.deg.get(e.id) ?? 0) > (this.deg.get(best) ?? 0)) best = e.id;
    return best;
  }

  /* ----------------------------------------------------------- filtering */

  private visible() {
    const es = (this.g?.entities ?? []).filter((e) => !this.off.has(e.kind));
    const ids = new Set(es.map((e) => e.id));
    const pairs: Pair[] = [];
    for (const p of this.pairs) {
      if (!ids.has(p.a) || !ids.has(p.b)) continue;
      const rels = p.rels.filter((r) => !this.offRel.has(r.rel));
      if (rels.length) pairs.push(rels.length === p.rels.length ? p : { ...p, rels });
    }
    return { es, ids, pairs };
  }

  /* -------------------------------------------------------------- layout */

  /** Works out where everything goes for the current scope, selection and filters, then moves there. */
  private arrange(animate = true) {
    if (!this.g) return;
    const { es, ids, pairs } = this.visible();
    const target = new Map<string, Pos>();
    this.heads = [];
    this.ring = [];
    this.center = undefined;
    if (this.sel && !ids.has(this.sel)) this.sel = this.scope === "local" ? this.start(es) : "";
    if (this.scope === "local" && this.sel) {
      const near = neighbourhood(this.sel, pairs, this.depth);
      this.ids = new Set(near.keys());
      const c = { x: 0, y: 0 };
      const inner = pairs.filter((p) => near.has(p.a) && near.has(p.b));
      const ring = ringLayout(c, neighbourGroups(this.sel, inner), this.byName);
      const fixed = new Map(ring.pos).set(this.sel, c);
      const outer = [...near.keys()].filter((id) => !fixed.has(id));
      if (outer.length) {
        // Further steps start just outside the neighbour that leads to them and spread from there.
        const init = new Map<string, Pos>();
        for (const id of outer) {
          const via = inner.find((p) => (p.a === id && fixed.has(p.b)) || (p.b === id && fixed.has(p.a)));
          const q = via ? fixed.get(via.a === id ? via.b : via.a)! : c;
          const d = Math.hypot(q.x, q.y) || 1;
          init.set(id, { x: q.x + (q.x / d) * 90 + (Math.random() - 0.5) * 20, y: q.y + (q.y / d) * 90 + (Math.random() - 0.5) * 20 });
        }
        const placed = layout([...near.keys()], inner.map((p) => [p.a, p.b]), { fixed, init, gravity: 0, iterations: 160, k: 70 });
        for (const [id, p] of placed) target.set(id, p);
      } else {
        for (const [id, p] of fixed) target.set(id, p);
      }
      this.heads = ring.heads;
      this.ring = [...ring.pos.keys()];
      this.center = c;
    } else {
      this.global ??= layout(this.g.entities.map((e) => e.id), this.pairs.map((p) => [p.a, p.b]));
      this.ids = ids;
      for (const id of ids) target.set(id, this.global.get(id)!);
      if (this.sel) {
        const c = this.cur.get(this.sel) ?? this.global.get(this.sel)!;
        const ring = ringLayout(c, neighbourGroups(this.sel, pairs), this.byName);
        target.set(this.sel, c);
        for (const [id, p] of ring.pos) target.set(id, p);
        this.heads = ring.heads;
        this.ring = [...ring.pos.keys()];
        this.center = c;
      }
    }
    this.move(target, animate);
  }

  private byName = (a: string, b: string) => {
    const n = (id: string) => this.g?.entities.find((e) => e.id === id)?.name ?? "";
    return n(a).localeCompare(n(b));
  };

  /** Animates the shown positions and the camera to a new arrangement. */
  private move(target: Map<string, Pos>, animate: boolean) {
    const origin = this.center ?? { x: 0, y: 0 };
    this.from = new Map();
    for (const [id, p] of target) this.from.set(id, this.cur.get(id) ?? (this.cur.get(this.sel) ?? origin));
    this.target = target;
    this.viewFrom = { ...this.view };
    this.viewTo = this.fit();
    cancelAnimationFrame(this.raf);
    if (!animate || this.reduce || this.cur.size === 0) {
      this.cur = new Map(target);
      this.view = this.viewTo;
      this.frame++;
      return;
    }
    this.t0 = performance.now();
    const step = (now: number) => {
      const e = ease(Math.min(1, (now - this.t0) / MS));
      const cur = new Map<string, Pos>();
      for (const [id, to] of this.target) {
        const f = this.from.get(id)!;
        cur.set(id, { x: f.x + (to.x - f.x) * e, y: f.y + (to.y - f.y) * e });
      }
      this.cur = cur;
      const a = this.viewFrom, b = this.viewTo;
      this.view = { k: a.k + (b.k - a.k) * e, x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e };
      this.frame++;
      if (e < 1) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  /** The camera that shows the current focus (or everything). */
  private fit() {
    const { w, h } = this.size;
    let pts = [...this.target.values()];
    if (this.scope === "all" && this.sel && this.center) {
      const near = new Set([this.sel, ...neighbourGroups(this.sel, this.visible().pairs).flatMap((g) => g.ids)]);
      pts = [...near].map((id) => this.target.get(id)!).filter(Boolean);
    }
    const b = bounds(pts, R + 4);
    // Room for labels (they keep their size on screen): beside the ring, outwards around a big ring, below nodes.
    const radial = this.ring.length > 16;
    const padX = this.center ? 2 * 150 : 80, padY = radial ? 2 * 130 : 50;
    const k = Math.max(0.05, Math.min((w - padX) / b.w, (h - padY) / b.h, this.center ? 1.6 : 1.2));
    return { k, x: w / 2 - (b.x + b.w / 2) * k, y: h / 2 - (b.y + b.h / 2) * k };
  }

  /* ---------------------------------------------------------- interaction */

  private choose(id: string) {
    if (id === this.sel) return;
    if (this.sel) this.trail = [...this.trail.slice(-30), this.sel];
    this.sel = id;
    this.arrange();
  }

  private back() {
    const prev = this.trail.pop();
    if (prev) this.sel = prev;
    else if (this.scope === "all") this.sel = "";
    else return;
    this.trail = [...this.trail];
    this.arrange();
  }

  private setScope(s: Scope) {
    if (s === this.scope) return;
    this.scope = s;
    if (s === "local" && !this.sel) this.sel = this.start(this.visible().es);
    if (s === "all") { this.sel = ""; this.trail = []; }
    this.cur = new Map([...this.cur].filter(([id]) => s === "local" && id === this.sel));
    this.arrange();
  }

  private toggle(set: "off" | "offRel", key: string) {
    const h = new Set(this[set]);
    if (h.has(key)) h.delete(key);
    else h.add(key);
    this[set] = h;
    this.arrange();
  }

  private zoomBy(f: number, cx = this.size.w / 2, cy = this.size.h / 2) {
    cancelAnimationFrame(this.raf);
    this.cur = new Map(this.target);
    const k = Math.min(8, Math.max(0.05, this.view.k * f));
    const r = k / this.view.k;
    this.view = this.viewTo = { k, x: cx - (cx - this.view.x) * r, y: cy - (cy - this.view.y) * r };
    this.frame++;
  }

  /** A pointer position in the SVG's pixels. */
  private point(e: { clientX: number; clientY: number }) {
    const r = (this.renderRoot.querySelector("svg.g") as SVGSVGElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = this.point(e);
    this.zoomBy(Math.exp(-e.deltaY * 0.0015), p.x, p.y);
  };

  private onDown = (e: PointerEvent) => {
    if ((e.target as Element).closest(".nd")) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const p = this.point(e);
    this.pan = { id: e.pointerId, x: p.x, y: p.y, vx: this.view.x, vy: this.view.y, moved: 0 };
    this.requestUpdate();
  };

  private onMove = (e: PointerEvent) => {
    if (!this.pan || e.pointerId !== this.pan.id) return;
    const p = this.point(e);
    const dx = p.x - this.pan.x, dy = p.y - this.pan.y;
    this.pan.moved = Math.max(this.pan.moved, Math.abs(dx) + Math.abs(dy));
    this.view = this.viewTo = { ...this.view, x: this.pan.vx + dx, y: this.pan.vy + dy };
    this.frame++;
  };

  private onUp = (e: PointerEvent) => {
    if (this.pan?.id !== e.pointerId) return;
    const still = this.pan.moved < 3;
    this.pan = undefined;
    if (still && !(e.target as Element).closest(".nd") && this.scope === "all" && this.sel) {
      this.sel = "";
      this.trail = [];
      this.arrange();
    }
    this.requestUpdate();
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && (this.trail.length || (this.scope === "all" && this.sel))) { e.preventDefault(); this.back(); }
  };

  private open(e: Entity) {
    navigate(`/p/${this.project}/e/${e.slug}`);
  }

  private onSearchKey(e: KeyboardEvent, matches: Entity[]) {
    if (e.key === "Enter" && matches[0]) this.choose(matches[0].id);
  }

  /* ------------------------------------------------------------- drawing */

  private headText(g: Group, name: string) {
    const n = clip(name, 22);
    const parts = [];
    if (g.out.length) parts.push(t("graph.group_out", { name: n, rel: g.out.map(relLabel).join(", ") }));
    if (g.in.length) parts.push(t("graph.group_in", { name: n, rel: g.in.map(relLabel).join(", ") }));
    return parts.join(" · ");
  }

  /** Which labels fit, at the current zoom, without overlapping. */
  private labels(shown: Entity[], focus: Set<string> | undefined, matchIds: Set<string>, headTexts: string[]) {
    const k = this.view.k, f = FONT / k, cw = f * 0.6, lh = f * 1.35;
    const boxes: LabelBox[] = [];
    const sides = new Map<string, "start" | "end" | "middle">();
    const turn = new Map<string, number>();
    const c = this.center;
    // Group headings first: they explain the ring.
    this.heads.forEach((h, i) => {
      const w = headTexts[i].length * cw;
      boxes.push({ id: `#${i}`, x: h.x - w / 2, y: h.y - lh * 0.75, w, h: lh });
    });
    const prio = (id: string) => (id === this.sel ? 4 : matchIds.has(id) ? 3 : focus?.has(id) ? 2 : 0) * 1e6 + (this.deg.get(id) ?? 0);
    const ring = new Set(this.ring);
    // A big ring writes its labels outwards like spokes; when they get too tight, every n-th one stays.
    const radial = this.ring.length > 16;
    const every = Math.max(1, Math.ceil((FONT * 1.3) / (RING_STEP * k)));
    if (c && radial) this.ring.forEach((id, i) => {
      const p = this.cur.get(id);
      if (!p || i % every) return;
      const deg = (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
      const right = Math.abs(deg) <= 90;
      sides.set(id, right ? "start" : "end");
      turn.set(id, right ? deg : deg + 180);
    });
    for (const e of [...shown].sort((a, b) => prio(b.id) - prio(a.id))) {
      if (focus && !focus.has(e.id) && this.scope === "all") continue; // faded entries stay quiet
      const p = this.cur.get(e.id);
      if (!p) continue;
      const text = clip(e.name, 28), w = text.length * cw;
      if (radial && ring.has(e.id)) continue;
      if (c && ring.has(e.id) && e.id !== this.sel) {
        const right = p.x >= c.x;
        sides.set(e.id, right ? "start" : "end");
        boxes.push({ id: e.id, x: right ? p.x + R + 3 / k : p.x - R - 3 / k - w, y: p.y - lh / 2, w, h: lh });
      } else {
        sides.set(e.id, "middle");
        boxes.push({ id: e.id, x: p.x - w / 2, y: p.y + R + 2 / k, w, h: lh });
      }
    }
    // Node circles block labels too.
    const circles: LabelBox[] = shown.filter((e) => this.cur.has(e.id) && (!focus || focus.has(e.id) || this.scope === "local"))
      .map((e) => { const p = this.cur.get(e.id)!; return { id: `o${e.id}`, x: p.x - R, y: p.y - R, w: 2 * R, h: 2 * R }; });
    const keep = placeLabels([...circles, ...boxes], Math.max(20, 80 / k));
    for (const id of turn.keys()) keep.add(id);
    return { keep, sides, turn, f, lh };
  }

  render() {
    if (this.error) return html`<p class="error">${this.error}</p>`;
    if (!this.g || !this.model) return html`<p class="muted">${t("app.loading")}</p>`;
    const { entities } = this.g;
    const head = this.embedded ? "" : html`<div class="head"><h1>${t("graph.title")}</h1></div>`;
    if (!entities.length) {
      return html`<div class="enter">${head}<div class="stage empty"><p class="muted">${t("graph.empty")}</p>
        <a class="btn" href="/p/${this.project}/new-entity">${icon("Plus", 14)} ${t("entity.new")}</a></div></div>`;
    }
    const byId = new Map(entities.map((e) => [e.id, e]));
    const kinds = [...new Set(entities.map((e) => e.kind))];
    const relCount = new Map<string, number>();
    for (const p of this.pairs) for (const r of p.rels) relCount.set(r.rel, (relCount.get(r.rel) ?? 0) + 1);
    const { es, pairs } = this.visible();
    const shown = es.filter((e) => this.ids.has(e.id) && this.cur.has(e.id));
    const q = this.query.trim().toLowerCase();
    const matches = q ? es.filter((e) => e.name.toLowerCase().includes(q) || e.slug.includes(q)) : [];
    const matchIds = new Set(matches.map((e) => e.id));
    const groups = this.sel ? neighbourGroups(this.sel, pairs.filter((p) => this.ids.has(p.a) && this.ids.has(p.b))) : [];
    const near = new Set<string>(this.sel ? [this.sel, ...groups.flatMap((g) => g.ids)] : []);
    const focus = this.sel ? near : q ? matchIds : undefined;
    const selEntity = byId.get(this.sel);
    const headTexts = this.heads.map((h) => this.headText(h.group, selEntity?.name ?? ""));
    const { keep, sides, turn, f, lh } = this.labels(shown, focus, matchIds, headTexts);
    const P = (id: string) => this.cur.get(id);
    const { k, x, y } = this.view;
    const relTitle = (p: Pair) => p.rels.map((r) => {
      const [a, b] = r.from === p.a ? [p.a, p.b] : [p.b, p.a];
      return `${byId.get(a)?.name} ${relLabel(r.rel)} ${byId.get(b)?.name}`;
    }).join("\n");
    const big = entities.length > 30;
    return html`<div class="enter">
      ${head}<phx-duplicates .project=${this.project} @changed=${() => { this.loaded = ""; this.requestUpdate(); }}></phx-duplicates>
      <div class="bar">
        <input type="search" placeholder=${t("graph.search")} aria-label=${t("graph.search")} .value=${this.query}
          @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)} @keydown=${(e: KeyboardEvent) => this.onSearchKey(e, matches)}>
        ${big ? html`<span class="seg" role="group" aria-label=${t("graph.scope")}>
          <button aria-pressed=${String(this.scope === "local")} @click=${() => this.setScope("local")}>${t("graph.local")}</button>
          <button aria-pressed=${String(this.scope === "all")} @click=${() => this.setScope("all")}>${t("graph.whole")}</button>
        </span>` : nothing}
        ${this.scope === "local" ? html`<span class="steps">${t("graph.steps")}
          <button class="ghost" aria-label=${t("graph.steps_less")} ?disabled=${this.depth <= 1} @click=${() => { this.depth--; this.arrange(); }}>−</button>
          <b>${this.depth}</b>
          <button class="ghost" aria-label=${t("graph.steps_more")} ?disabled=${this.depth >= 3} @click=${() => { this.depth++; this.arrange(); }}>${icon("Plus", 12)}</button></span>` : nothing}
      </div>
      <div class="bar">
        ${kinds.map((id) => {
          const kd = findKind(this.model, id);
          return html`<button class="kf" aria-pressed=${!this.off.has(id)} style="--c:${groupColor[kd?.group ?? "custom"]}" @click=${() => this.toggle("off", id)}>
            <span class="dot"></span>${kindName(kd, id)} <span class="muted">${entities.filter((e) => e.kind === id).length}</span></button>`;
        })}
        ${relCount.size > 1 ? [...relCount].sort((a, b) => b[1] - a[1]).map(([rel, n]) => html`<button class="kf rel" aria-pressed=${!this.offRel.has(rel)}
          @click=${() => this.toggle("offRel", rel)}><span class="dot"></span>${relLabel(rel)} <span class="muted">${n}</span></button>`) : nothing}
      </div>
      <div class="stage">
        <svg class=${this.pan ? "g panning" : "g"} viewBox="0 0 ${this.size.w} ${this.size.h}" tabindex="-1"
          role="group" aria-label=${t("graph.label", { count: shown.length })}
          @wheel=${this.onWheel} @pointerdown=${this.onDown} @pointermove=${this.onMove} @pointerup=${this.onUp} @pointercancel=${this.onUp} @keydown=${this.onKey}>
          <rect width=${this.size.w} height=${this.size.h} fill="transparent"></rect>
          <g transform="translate(${x} ${y}) scale(${k})">
            ${pairs.map((p) => {
              const a = P(p.a), b = P(p.b);
              if (!a || !b || !this.ids.has(p.a) || !this.ids.has(p.b)) return nothing;
              const on = !!this.sel && (p.a === this.sel || p.b === this.sel);
              const dim = focus && !on && !(this.scope === "local" && near.size) && !(focus.has(p.a) && focus.has(p.b));
              return svg`<line class=${`ed${on ? " on" : ""}${dim ? " dim" : ""}`} x1=${a.x} y1=${a.y} x2=${b.x} y2=${b.y} stroke-width=${(on ? 1.6 : 1.2) / Math.max(k, 0.6)}><title>${relTitle(p)}</title></line>`;
            })}
            ${this.heads.map((h, i) => keep.has(`#${i}`) ? svg`<text class="gh" x=${h.x} y=${h.y} font-size=${f} stroke-width=${3 / k}>${headTexts[i]}</text>` : nothing)}
            ${shown.map((e) => {
              const p = P(e.id)!;
              const kd = findKind(this.model, e.kind);
              const faded = focus && !focus.has(e.id) && this.scope === "all";
              const cls = ["nd", e.id === this.sel ? "sel" : "", matchIds.has(e.id) ? "hit" : "", faded ? "dim" : ""].join(" ");
              return svg`<g class=${cls} transform="translate(${p.x} ${p.y})" style="--c:${groupColor[kd?.group ?? "custom"]}"
                tabindex=${shown.length <= 200 ? 0 : -1} role="button" aria-label="${e.name}, ${kindName(kd, e.kind)}"
                @click=${() => this.choose(e.id)} @dblclick=${() => this.open(e)}
                @keydown=${(ev: KeyboardEvent) => { if (ev.key === "Enter") this.sel === e.id ? this.open(e) : this.choose(e.id); }}>
                <circle r=${R}></circle><g transform="translate(-8 -8)">${icon(kd?.icon ?? "CircleAlert", 16)}</g></g>`;
            })}
            ${shown.map((e) => {
              if (!keep.has(e.id)) return nothing;
              const p = P(e.id)!;
              const side = sides.get(e.id) ?? "middle";
              const tx = side === "start" ? R + 3 / k : side === "end" ? -R - 3 / k : 0;
              const ty = side === "middle" ? R + 2 / k + lh * 0.78 : f * 0.36;
              const rot = turn.has(e.id) ? `rotate(${turn.get(e.id)})` : "";
              // Labels sit above all nodes so no circle covers them.
              return svg`<g transform="translate(${p.x} ${p.y})"><text class=${e.id === this.sel ? "lb sel" : "lb"} transform=${rot} x=${tx} y=${ty}
                text-anchor=${side} font-size=${f} stroke-width=${3 / k}>${clip(e.name, 28)}</text></g>`;
            })}
          </g>
        </svg>
        ${this.scope === "local" ? html`<p class="count">${t("graph.shown", { count: shown.length, total: entities.length })}</p>` : nothing}
        <div class="zoom">
          <button class="ghost" aria-label=${t("graph.zoom_in")} @click=${() => this.zoomBy(1.3)}>${icon("Plus", 14)}</button>
          <button class="ghost" aria-label=${t("graph.zoom_out")} @click=${() => this.zoomBy(1 / 1.3)}>−</button>
          <button class="ghost" aria-label=${t("graph.fit")} title=${t("graph.fit")} @click=${() => this.move(this.target, true)}>${icon("Maximize2", 14)}</button>
        </div>
        ${selEntity ? html`<div class="card">
          <h3>${selEntity.name}</h3>
          <p class="muted" style="margin:0 0 8px">${kindName(findKind(this.model, selEntity.kind), selEntity.kind)} · ${t("graph.relations", { count: near.size - 1 })}</p>
          <div class="row">
            ${this.trail.length ? html`<button class="ghost" @click=${() => this.back()}>${icon("ArrowLeft", 14)} ${t("graph.back")}</button>` : nothing}
            <a class="btn ghost" href="/p/${this.project}/e/${selEntity.slug}">${icon("ArrowRight", 14)} ${t("graph.open")}</a>
          </div>
        </div>` : nothing}
      </div>
      <p class="muted" style="font-size:12px">${t(this.scope === "local" ? "graph.hint_local" : "graph.hint")}</p>
    </div>`;
  }
}
customElements.define("phx-graph-view", PhxGraphView);
