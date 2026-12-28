import { LitElement, css, html, nothing } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { ApiError, api, type Doc } from "../api";
import { formatDate, t } from "../i18n";
import { icon } from "../icon";
import { docsVersion, navigate } from "../state";
import { onProjectChange } from "../project-live";
import { base } from "./shared";
import { toast } from "./toasts";
import { shortVariantTitles } from "../variant-titles";

/** One variant of a group (ADR-0122). */
export interface Variant {
  id: string; slug: string; title: string; type: string; label: string; updatedAt: string; archived?: boolean;
  /** Apps: when the preview picture was made, and whether it shows an older version (or there is none). */
  previewAt?: string; previewStale?: boolean;
}

/** A variants group with its variants. */
export interface VariantsView {
  group: Doc; of: "app" | "whiteboard"; description?: string; variants: Variant[];
  chosen?: Variant; also?: Variant[]; decision?: string; decisionRef?: string; canEdit: boolean;
  /** The latest request to mix variants into a new one; done is the variant that answers it. */
  mix?: { variants: Variant[]; note: string; by?: string; at: string; done?: Variant };
}

/** "B and D", "B, C and D". */
export function joinLabels(items: string[]): string {
  if (items.length < 2) return items[0] ?? "";
  return t("variants.and", { a: items.slice(0, -1).join(", "), b: items[items.length - 1] });
}

type Mode = "tabs" | "compare" | "tiles";
const MODE_KEY = "phx.variants.view";

const savedMode = (): Mode => {
  const m = localStorage.getItem(MODE_KEY);
  return m === "compare" || m === "tiles" ? m : "tabs";
};

/** Adds a variant (a copy) to the group of an app or whiteboard, or makes one; returns the group's id. */
export async function addVariant(project: string, doc: string, from?: string): Promise<string | undefined> {
  try {
    const r = await api<VariantsView & { added: Doc }>("POST", `/projects/${project}/documents/${doc}/variants`, from ? { from } : {});
    const v = r.variants.find((x) => x.id === r.added.id);
    toast(t("variants.added", { label: v?.label ?? "", title: r.added.title }));
    docsVersion.set(docsVersion.get() + 1);
    return r.group.id;
  } catch (e) {
    toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    return undefined;
  }
}

/**
 * The page of a variants group: the variants as tabs, side by side or as
 * tiles; add a variant as a copy; choose one (records a decision).
 */
export class PhxVariants extends LitElement {
  static properties = {
    project: {}, doc: { attribute: false }, view: { state: true }, mode: { state: true }, active: { state: true }, picked: { state: true },
    docs: { state: true }, svgs: { state: true }, busy: { state: true }, error: { state: true }, also: { state: true }, how: { state: true },
    making: { state: true }, broken: { state: true },
  };
  static styles = [base, css`
    :host { display: block; }
    .bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 12px; }
    .bar .sp { flex: 1; }
    .seg { display: inline-flex; border: 1px solid var(--line); border-radius: var(--radius, 8px); overflow: hidden; }
    .seg button { border: 0; border-radius: 0; background: none; color: var(--muted); display: inline-flex; gap: 6px; align-items: center; padding: 6px 10px; }
    .seg button + button { border-left: 1px solid var(--line); }
    .seg button[aria-pressed="true"] { background: var(--accent-soft); color: var(--fg); }
    .tabrow { display: flex; gap: 8px; align-items: flex-end; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 12px; }
    .tabrow .acts { display: flex; gap: 6px; margin-left: auto; padding-bottom: 6px; }
    [role="tablist"] { display: flex; gap: 4px; flex-wrap: wrap; min-width: 0; }
    [role="tab"] { border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: none; color: var(--muted); padding: 8px 12px; margin-bottom: -1px;
      display: inline-flex; gap: 8px; align-items: center; max-width: 280px; }
    [role="tab"] span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    [role="tab"][aria-selected="true"] { color: var(--fg); border-bottom-color: var(--accent); }
    .lbl { display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 999px; background: var(--surface2); color: var(--fg);
      font-size: 12px; font-weight: 600; flex: none; }
    [aria-selected="true"] .lbl, .tile.on .lbl { background: var(--accent); color: var(--on-color); }
    .panel-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; }
    .panel-head h2 { font-size: 16px; margin: 0; flex: 1; min-width: 0; }
    .picks { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; font-size: 13.5px; color: var(--muted); }
    .picks label { display: inline-flex; gap: 6px; align-items: center; border: 1px solid var(--line); border-radius: 999px; padding: 3px 10px 3px 6px; color: var(--fg); cursor: pointer; }
    .picks input { width: auto; margin: 0; }
    .cols { display: grid; gap: 14px; grid-template-columns: repeat(var(--n, 2), minmax(320px, 1fr)); overflow-x: auto; }
    .col { min-width: 0; display: grid; align-content: start; gap: 8px; }
    .col .panel-head h2 { font-size: 15px; }
    .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
    .tile { display: grid; grid-template-rows: auto auto; border: 1px solid var(--line); border-radius: var(--radius-card, 12px); background: var(--surface);
      overflow: hidden; text-align: left; padding: 0; color: var(--fg); cursor: pointer; }
    @media (hover: hover) and (pointer: fine) { .tile:hover { border-color: var(--muted); } }
    .tile .pic { aspect-ratio: 16 / 10; display: grid; place-items: center; background: var(--surface2); color: var(--muted); overflow: hidden; }
    .tile .pic img, .tile .pic svg, .tile .pic figure { width: 100%; height: 100%; object-fit: contain; display: block; margin: 0; }
    .tile .pic figcaption { display: none; }
    /* An app running out of sight so its preview picture can be made. */
    .shoot { position: fixed; left: -20000px; top: 0; width: 1280px; height: 800px; pointer-events: none; }
    .tile .pic figure svg { padding: 10px; box-sizing: border-box; }
    .tile .meta { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 8px; align-items: center; padding: 10px 12px; border-top: 1px solid var(--line); }
    .tile .meta b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tile .meta small { grid-column: 2; color: var(--muted); font-size: 12px; }
    .notice { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 10px 14px; margin: 0 0 14px; border-radius: 0 var(--radius) var(--radius) 0;
      background: var(--surface2); border-left: 3px solid var(--good); font-size: 14px; }
    .archived { display: grid; gap: 6px; margin-top: 8px; }
    .archived div { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--radius, 8px); }
    .archived div a { flex: 1; min-width: 0; }
    .empty { color: var(--muted); padding: 24px 0; }
    dialog { border: 1px solid var(--line); border-radius: var(--radius-card, 12px); background: var(--surface); color: var(--fg); padding: 20px; width: min(480px, 92vw); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    dialog h2 { font-size: 18px; margin: 0 0 8px; }
    dialog p { color: var(--muted); font-size: 14px; margin: 0 0 12px; }
    dialog label { display: grid; gap: 4px; font-size: 14px; }
    dialog .row { justify-content: flex-end; margin-top: 14px; }
    dialog fieldset { border: 0; padding: 0; margin: 0 0 12px; display: grid; gap: 8px; }
    dialog legend { font-size: 14px; padding: 0; margin-bottom: 6px; }
    dialog .picks { margin: 0; }
    dialog .how { display: grid; grid-template-columns: auto 1fr; column-gap: 8px; align-items: start; border: 1px solid var(--line); border-radius: var(--radius, 8px); padding: 10px 12px; cursor: pointer; }
    dialog .how input { width: auto; margin: 3px 0 0; }
    dialog .how small { grid-column: 2; color: var(--muted); font-size: 13px; }
    dialog .how:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); }
    .mixnote { border-left-color: var(--accent); }
    .mixnote q { flex-basis: 100%; quotes: none; white-space: pre-wrap; color: var(--fg); }
  `];

  project = "";
  doc?: Doc;
  view?: VariantsView;
  mode: Mode = savedMode();
  active = 0;
  picked: string[] = [];
  docs = new Map<string, Doc>();
  svgs = new Map<string, string>();
  busy = false;
  error = "";
  /** Further variants picked in the choose dialog, and what happens with them. */
  also: string[] = [];
  how: "keep" | "mix" = "keep";
  private loadedFor = "";
  private unlive?: () => void;
  /** The app variant whose preview picture is being made out of sight (tiles view). */
  making?: string;
  /** Variants whose picture could not be loaded or made. */
  broken = new Set<string>();
  private tried = new Set<string>();
  private makeTimer = 0;

  connectedCallback() {
    super.connectedCallback();
    this.addEventListener("preview", this.onPreview as EventListener);
    // Variants added, chosen or restored elsewhere (an AI client, a colleague).
    this.unlive = onProjectChange(/^(variants\.|document\.(create|delete))/, () => void this.load());
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unlive?.();
    this.removeEventListener("preview", this.onPreview as EventListener);
    window.clearTimeout(this.makeTimer);
    this.making = undefined;
  }

  /** An app frame made (or did not need) a preview picture. */
  private onPreview = (e: CustomEvent<{ doc: string; saved: boolean }>) => {
    const id = e.detail.doc;
    if (e.detail.saved) void this.load();
    if (id !== this.making) return;
    this.tried.add(id);
    window.clearTimeout(this.makeTimer);
    this.making = undefined;
    if (!e.detail.saved) this.nextPreview();
  };

  /**
   * Pictures of app variants are made in the browser of someone who may edit
   * them, when the app runs. The tiles view runs the ones without a current
   * picture one after another out of sight, so the overview fills itself.
   */
  private nextPreview() {
    const v = this.view;
    if (!v || v.of !== "app" || !v.canEdit || v.chosen || this.mode !== "tiles" || this.making || !this.isConnected) return;
    const x = v.variants.find((y) => y.previewStale && !y.archived && !this.tried.has(y.id));
    if (!x) return;
    void import("./apps");
    this.making = x.id;
    this.makeTimer = window.setTimeout(() => {
      this.tried.add(x.id);
      if (!x.previewAt) this.broken = new Set(this.broken).add(x.id);
      this.making = undefined;
      this.nextPreview();
    }, 15000);
  }

  willUpdate(ch: Map<string, unknown>) {
    if ((ch.has("doc") || ch.has("project")) && this.doc && this.loadedFor !== this.doc.id) {
      this.loadedFor = this.doc.id;
      this.active = 0;
      this.picked = [];
      void this.load();
    }
  }

  private async load() {
    if (!this.doc) return;
    try {
      const v = await api<VariantsView>("GET", `/projects/${this.project}/documents/${this.doc.id}/variants`);
      const keep = this.view?.variants[this.active]?.id;
      this.names = shortVariantTitles(v.variants);
      this.view = v;
      const i = keep ? v.variants.findIndex((x) => x.id === keep) : -1;
      this.active = i >= 0 ? i : Math.min(this.active, Math.max(0, v.variants.length - 1));
      this.picked = this.picked.filter((id) => v.variants.some((x) => x.id === id));
      if (this.picked.length < 2) this.picked = v.variants.slice(0, Math.min(3, v.variants.length)).map((x) => x.id);
      this.error = "";
      this.prepare();
    } catch (e) {
      this.error = e instanceof ApiError ? e.text : t("error.unknown");
    }
  }

  /** Loads what the current view shows. */
  private prepare() {
    const v = this.view;
    if (!v || v.chosen) return;
    if (this.mode === "tabs" && v.variants[this.active]) void this.full(v.variants[this.active].id);
    if (this.mode === "compare") for (const id of this.picked) void this.full(id);
    if (this.mode === "tiles" && v.of === "whiteboard") for (const x of v.variants) void this.svg(x);
    if (this.mode === "tiles") this.nextPreview();
  }

  private async full(id: string) {
    if (this.docs.has(id)) return;
    const d = await api<Doc>("GET", `/projects/${this.project}/documents/${id}`).catch(() => undefined);
    if (d) this.docs = new Map(this.docs).set(id, d);
  }

  private async svg(x: Variant) {
    const key = x.id + "@" + x.updatedAt;
    if (this.svgs.has(key)) return;
    const r = await fetch(`/api/v1/projects/${this.project}/documents/${x.id}/whiteboard.svg`, { credentials: "same-origin" }).catch(() => undefined);
    const text = r?.ok ? await r.text() : "";
    // Only the board's own picture, drawn by the server from its elements (a figure with an svg).
    const head = text.trimStart();
    this.svgs = new Map(this.svgs).set(key, head.startsWith("<svg") || head.startsWith("<figure") ? text : "");
  }

  private setMode(m: Mode) {
    this.mode = m;
    localStorage.setItem(MODE_KEY, m);
    this.prepare();
  }

  private select(i: number, focus = false) {
    const v = this.view;
    if (!v || !v.variants.length) return;
    this.active = (i + v.variants.length) % v.variants.length;
    this.prepare();
    if (focus) void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(`[role="tab"][data-i="${this.active}"]`)?.focus());
  }

  private onTabKey(e: KeyboardEvent) {
    const n = this.view?.variants.length ?? 0;
    const k = { ArrowRight: this.active + 1, ArrowLeft: this.active - 1, Home: 0, End: n - 1 }[e.key];
    if (k === undefined) return;
    e.preventDefault();
    this.select(k, true);
  }

  private togglePick(id: string, on: boolean) {
    const order = this.view?.variants.map((x) => x.id) ?? [];
    const next = on ? [...this.picked, id] : this.picked.filter((x) => x !== id);
    this.picked = order.filter((x) => next.includes(x));
    this.prepare();
  }

  private async add() {
    const v = this.view;
    if (!v || !this.doc) return;
    this.busy = true;
    const from = this.mode === "tabs" ? v.variants[this.active]?.id : undefined;
    await addVariant(this.project, this.doc.id, from);
    this.busy = false;
    await this.load();
    if (this.view) this.select(this.view.variants.length - 1);
  }

  private choosing?: Variant;

  private openChoose(x: Variant) {
    this.choosing = x;
    this.also = [];
    this.how = "keep";
    this.requestUpdate();
    void this.updateComplete.then(() => {
      const d = this.renderRoot.querySelector<HTMLDialogElement>("dialog");
      const ta = d?.querySelector("textarea");
      if (ta) ta.value = "";
      d?.showModal();
    });
  }

  /** The chosen variant and the ones picked with it, in the group's order. */
  private together(): Variant[] {
    const x = this.choosing;
    return (this.view?.variants ?? []).filter((y) => y.id === x?.id || this.also.includes(y.id));
  }

  private async choose() {
    const x = this.choosing;
    if (!x || !this.doc) return;
    const text = this.renderRoot.querySelector<HTMLTextAreaElement>("dialog textarea")?.value.trim() ?? "";
    const all = this.together();
    const mix = all.length > 1 && this.how === "mix";
    if (mix && !text) {
      this.renderRoot.querySelector<HTMLTextAreaElement>("dialog textarea")?.focus();
      toast(t("validation.mix_note"), "error");
      return;
    }
    this.busy = true;
    try {
      const base = `/projects/${this.project}/documents/${this.doc.id}/variants`;
      if (mix) {
        this.view = await api<VariantsView>("POST", `${base}/mix`, { variants: all.map((y) => y.id), note: text });
        this.renderRoot.querySelector<HTMLDialogElement>("dialog")?.close();
        toast(t("variants.mix_toast"));
        return;
      }
      const v = await api<VariantsView>("POST", `${base}/choose`, { variant: x.id, variants: this.also, comment: text });
      this.renderRoot.querySelector<HTMLDialogElement>("dialog")?.close();
      toast(all.length > 1 ? t("variants.kept_toast", { titles: joinLabels(all.map((y) => `${y.title}`)), ref: v.decisionRef ?? "" })
        : t("variants.chosen_toast", { title: x.title, ref: v.decisionRef ?? "" }));
      docsVersion.set(docsVersion.get() + 1);
      navigate(`/p/${this.project}/d/${v.chosen?.id ?? x.id}`);
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private async copyMix() {
    const m = this.view?.mix;
    if (!m || !this.view) return;
    const list = joinLabels(m.variants.map((y) => `${y.label} (${y.title})`));
    const text = t("variants.mix_prompt", { project: this.project, group: this.view.group.title, list, note: m.note });
    try {
      await navigator.clipboard.writeText(text);
      toast(t("variants.mix_copied"));
    } catch {
      toast(t("error.unknown"), "error");
    }
  }

  private async cancelMix() {
    if (!this.doc) return;
    try {
      this.view = await api<VariantsView>("DELETE", `/projects/${this.project}/documents/${this.doc.id}/variants/mix`);
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  /** The open mix request, or the variant that answered it. */
  private mixNote(v: VariantsView) {
    const m = v.mix;
    if (!m) return nothing;
    const labels = joinLabels(m.variants.map((y) => y.label));
    if (m.done) {
      const i = v.variants.findIndex((y) => y.id === m.done!.id);
      return html`<div class="notice" role="status">${icon("Sparkles", 15)}
        <span>${t("variants.mix_done", { labels, label: m.done.label, title: m.done.title })}</span>
        ${i >= 0 ? html`<button class="ghost" @click=${() => { this.setMode("tabs"); this.select(i); }}>${t("variants.mix_show", { label: m.done.label })}</button>` : nothing}
        ${v.canEdit ? html`<button class="ghost" @click=${() => this.cancelMix()}>${t("variants.mix_dismiss")}</button>` : nothing}</div>`;
    }
    return html`<div class="notice mixnote" role="status">${icon("Blend", 15)}
      <span>${t("variants.mix_open", { labels, by: m.by || "–" })}</span>
      <button class="ghost" @click=${() => this.copyMix()}>${icon("Copy", 14)} ${t("variants.mix_copy")}</button>
      ${v.canEdit ? html`<button class="ghost" @click=${() => this.cancelMix()}>${t("variants.mix_cancel")}</button>` : nothing}
      <q>${m.note}</q></div>`;
  }

  /** The choose dialog: one variant, or several kept together or mixed. */
  private chooseDialog(x: Variant) {
    const v = this.view!;
    const others = v.variants.filter((y) => y.id !== x.id);
    const all = this.together();
    const many = all.length > 1;
    const labels = joinLabels(all.map((y) => y.label));
    const mix = many && this.how === "mix";
    return html`<h2>${t("variants.choose_title", { label: x.label, title: x.title })}</h2>
      ${many ? nothing : html`<p>${t("variants.choose_text", { title: x.title })}</p>`}
      ${others.length ? html`<fieldset>
        <legend>${t("variants.combine")}</legend>
        <div class="picks">${others.map((y) => html`<label><input type="checkbox" .checked=${this.also.includes(y.id)}
          @change=${(e: Event) => { const on = (e.target as HTMLInputElement).checked; this.also = on ? [...this.also, y.id] : this.also.filter((z) => z !== y.id); }}>
          <span class="lbl">${y.label}</span>${this.name(y)}</label>`)}</div>
        ${many ? nothing : html`<small class="muted">${t("variants.combine_help")}</small>`}
      </fieldset>` : nothing}
      ${many ? html`<fieldset role="radiogroup">
        <legend>${t("variants.mode")}</legend>
        <label class="how"><input type="radio" name="how" .checked=${this.how === "keep"} @change=${() => (this.how = "keep")}>
          <b>${t("variants.mode_keep")}</b><small>${t("variants.mode_keep_help", { labels })}</small></label>
        <label class="how"><input type="radio" name="how" .checked=${this.how === "mix"} @change=${() => (this.how = "mix")}>
          <b>${t("variants.mode_mix")}</b><small>${t("variants.mode_mix_help", { labels })}</small></label>
      </fieldset>` : nothing}
      <label>${mix ? t("variants.mix_note") : t("variants.comment")}<textarea rows="3" placeholder=${mix ? t("variants.mix_note_ph") : ""}></textarea></label>
      <div class="row">
        <button class="ghost" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("dialog")?.close()}>${t("doc.cancel")}</button>
        <button ?disabled=${this.busy} @click=${() => this.choose()}>${icon(mix ? "Blend" : "CircleCheck", 14)} ${mix ? t("variants.confirm_mix") : many ? t("variants.confirm_keep", { labels }) : t("variants.confirm")}</button>
      </div>`;
  }

  private async restore(x: Variant) {
    if (!this.doc) return;
    try {
      await api("POST", `/projects/${this.project}/documents/${this.doc.id}/variants/${x.id}/restore`, {});
      toast(t("variants.restored", { title: x.title }));
      docsVersion.set(docsVersion.get() + 1);
      await this.load();
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  /** A variant at full size: the app or the whiteboard itself. */
  /** The variant itself; its full toolbar is on its own page ("Open as page"). */
  private body(x: Variant) {
    const d = this.docs.get(x.id);
    if (!d) return html`<p class="muted">${t("app.loading")}</p>`;
    if (d.type === "whiteboard") {
      void import("./whiteboard");
      return html`<phx-whiteboard .project=${this.project} .doc=${d} ?canEdit=${["editor", "owner"].includes(d.role ?? "") && !!this.view?.canEdit}></phx-whiteboard>`;
    }
    void import("./apps");
    return html`<phx-app-view .project=${this.project} .doc=${d} bare></phx-app-view>`;
  }

  /** Short names for tabs, tiles and columns: without the words all titles share and the label. */
  private names = new Map<string, string>();
  private name(x: Variant) {
    return this.names.get(x.id) ?? x.title;
  }

  /** Open as page and choose: next to the tabs, or in a column's head when comparing. */
  private actions(x: Variant, small = false) {
    const v = this.view!;
    return html`<a class="btn ghost ${small ? "icon" : ""}" href="/p/${this.project}/d/${x.id}" title=${t("variants.open")} aria-label=${t("variants.open")}>${icon("ExternalLink", 14)}${small ? nothing : html` ${t("variants.open")}`}</a>
      ${v.canEdit ? html`<button class="ghost" ?disabled=${this.busy} @click=${() => this.openChoose(x)}>${icon("CircleCheck", 14)} ${t("variants.choose")}</button>` : nothing}`;
  }

  private head(x: Variant) {
    return html`<div class="panel-head">
      <span class="lbl">${x.label}</span>
      <h2 title=${x.title}>${this.name(x)}</h2>
      ${this.actions(x, true)}
    </div>`;
  }

  private tile(x: Variant) {
    const v = this.view!;
    let pic: unknown = icon(v.of === "app" ? "AppWindow" : "Presentation", 32);
    if (v.of === "app") {
      const waiting = x.previewStale && v.canEdit && !this.tried.has(x.id);
      pic = x.previewAt && !this.broken.has(x.id)
        ? html`<img loading="lazy" alt="" src="/api/v1/projects/${this.project}/apps/${x.id}/preview.png?t=${encodeURIComponent(x.previewAt)}"
            @error=${() => (this.broken = new Set(this.broken).add(x.id))}>`
        : html`<span>${waiting ? t("variants.preview_making") : t("variants.no_preview")}</span>`;
    } else {
      const s = this.svgs.get(x.id + "@" + x.updatedAt);
      if (s) pic = unsafeHTML(s);
    }
    return html`<button class="tile" @click=${() => { this.active = v.variants.indexOf(x); this.setMode("tabs"); }} title=${x.title}>
      <div class="pic">${pic}</div>
      <div class="meta"><span class="lbl">${x.label}</span><b>${this.name(x)}</b><small>${formatDate(x.updatedAt)}</small></div>
    </button>`;
  }

  private decided(v: VariantsView) {
    return html`<div class="notice" role="note">${icon("CircleCheck", 15)}
        <span>${v.also?.length ? t("variants.decided_many", { titles: joinLabels([v.chosen, ...v.also].map((y) => `${y?.title ?? ""}`)) })
          : t("variants.decided", { title: v.chosen?.title ?? "" })}</span>
        ${v.chosen ? html`<a class="btn ghost" href="/p/${this.project}/d/${v.chosen.id}">${v.also?.length ? v.chosen.title : t("variants.chosen_open")}</a>` : nothing}
        ${(v.also ?? []).map((y) => html`<a class="btn ghost" href="/p/${this.project}/d/${y.id}">${y.title}</a>`)}
        ${v.decision ? html`<a class="btn ghost" href="/p/${this.project}/d/${v.decision}">${icon("Scale", 14)} ${t("variants.decision", { ref: v.decisionRef ?? "" })}</a>` : nothing}
      </div>
      ${v.variants.length ? html`<h2 style="font-size:16px">${t("variants.archived")}</h2>
        <div class="archived">${v.variants.map((x) => html`<div><span class="lbl">${x.label}</span>
          <a href="/p/${this.project}/d/${x.id}">${x.title}</a>
          ${v.canEdit ? html`<button class="ghost" @click=${() => this.restore(x)}>${icon("RotateCcw", 14)} ${t("variants.restore")}</button>` : nothing}</div>`)}</div>` : nothing}`;
  }

  render() {
    if (this.error) return html`<p class="error">${this.error}</p>`;
    const v = this.view;
    if (!v) return html`<p class="muted">${t("app.loading")}</p>`;
    if (v.chosen) return this.decided(v);
    const cur = v.variants[this.active];
    const modes: [Mode, string, string][] = [["tabs", "PanelTop", t("variants.view_tabs")], ["compare", "Columns3", t("variants.view_compare")], ["tiles", "LayoutGrid", t("variants.view_tiles")]];
    return html`
      ${v.description ? html`<p class="muted">${v.description}</p>` : nothing}
      ${this.mixNote(v)}
      <div class="bar">
        <div class="seg" role="group" aria-label=${t("variants.view")}>
          ${modes.map(([m, ic, label]) => html`<button aria-pressed=${this.mode === m ? "true" : "false"} @click=${() => this.setMode(m)}>${icon(ic, 14)} ${label}</button>`)}
        </div>
        <span class="chip">${t("variants.count", { count: v.variants.length })}</span>
        <span class="sp"></span>
        ${v.canEdit && v.variants.length ? html`<button class="ghost" ?disabled=${this.busy} title=${t("variants.add_help")} @click=${() => this.add()}>${icon("CopyPlus", 14)} ${t("variants.add")}</button>` : nothing}
      </div>
      ${!v.variants.length ? html`<p class="empty">${t("variants.empty")}</p>`
      : this.mode === "tiles" ? html`<div class="tiles">${v.variants.map((x) => this.tile(x))}</div>
        ${this.making ? html`<div class="shoot" aria-hidden="true" inert><phx-wb-app .project=${this.project} .app=${this.making}></phx-wb-app></div>` : nothing}`
      : this.mode === "compare" ? html`
        <div class="picks" role="group" aria-label=${t("variants.compare_pick")}>${t("variants.compare_pick")}
          ${v.variants.map((x) => html`<label><input type="checkbox" .checked=${this.picked.includes(x.id)} @change=${(e: Event) => this.togglePick(x.id, (e.target as HTMLInputElement).checked)}>
            <span class="lbl">${x.label}</span>${this.name(x)}</label>`)}</div>
        ${this.picked.length < 2 ? html`<p class="muted">${t("variants.compare_hint")}</p>` : nothing}
        <div class="cols" style="--n:${Math.max(1, this.picked.length)}">${v.variants.filter((x) => this.picked.includes(x.id)).map((x) => html`<div class="col">${this.head(x)}${this.body(x)}</div>`)}</div>`
      : html`
        <div class="tabrow">
          <div role="tablist" aria-label=${v.group.title} @keydown=${this.onTabKey}>
            ${v.variants.map((x, i) => html`<button role="tab" data-i=${i} id="tab-${x.id}" aria-controls="panel" aria-selected=${i === this.active ? "true" : "false"}
              tabindex=${i === this.active ? 0 : -1} title=${x.title} @click=${() => this.select(i)}><span class="lbl">${x.label}</span><span>${this.name(x)}</span></button>`)}
          </div>
          ${cur ? html`<div class="acts">${this.actions(cur)}</div>` : nothing}
        </div>
        ${cur ? html`<div role="tabpanel" id="panel" aria-labelledby="tab-${cur.id}">${this.body(cur)}</div>` : nothing}`}
      <dialog @close=${() => (this.choosing = undefined)}>
        ${this.choosing ? this.chooseDialog(this.choosing) : nothing}
      </dialog>`;
  }
}
customElements.get("phx-variants") || customElements.define("phx-variants", PhxVariants);

/** On a variant's own page: which group it belongs to, with a way back. */
export class PhxVariantNote extends LitElement {
  static properties = { project: {}, doc: { attribute: false }, view: { state: true } };
  static styles = [base, css`
    :host { display: block; }
    .notice { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 8px 14px; margin: 0 0 14px; border-radius: 0 var(--radius) var(--radius) 0;
      background: var(--surface2); border-left: 3px solid var(--accent); font-size: 14px; }
    .lbl { display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 999px; background: var(--accent); color: var(--on-color); font-size: 12px; font-weight: 600; }
  `];
  project = "";
  doc?: Doc;
  view?: VariantsView;
  private loadedFor = "";

  willUpdate() {
    const d = this.doc;
    if (!d?.parentId || this.loadedFor === d.id) return;
    this.loadedFor = d.id;
    this.view = undefined;
    // Only groups answer; a board inside a page does not.
    void api<VariantsView>("GET", `/projects/${this.project}/documents/${d.parentId}/variants`).then((v) => (this.view = v)).catch(() => undefined);
  }

  render() {
    const v = this.view;
    const me = v?.variants.find((x) => x.id === this.doc?.id);
    if (!v || !me || v.chosen) return nothing;
    return html`<div class="notice" role="note">${icon("Layers", 15)}<span class="lbl">${me.label}</span>
      <span>${t("variants.note", { label: me.label, title: v.group.title, count: v.variants.length })}</span>
      <a class="btn ghost" href="/p/${this.project}/d/${v.group.id}">${t("variants.note_link")}</a></div>`;
  }
}
customElements.get("phx-variant-note") || customElements.define("phx-variant-note", PhxVariantNote);
