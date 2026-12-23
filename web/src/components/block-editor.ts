// A full-screen editor for content blocks (charts, Mermaid diagrams, the
// other registered blocks and plugin blocks): on the left a form (charts)
// or the source in the code editor, on the right a live preview with the
// problems of the source. openBlockEditor() resolves with the new source,
// or undefined when cancelled.
import { LitElement, css, html, nothing } from "lit";
import { blockDef } from "../blocks";
import type { ChartSpec } from "../chart";
import { chartSource } from "../chart-form-model";
import { t, type Key } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";
import "./code-editor";
import "./chart-form";
import "./gantt-form";
import { isGantt, parseGantt, serializeGantt, type GanttPlan } from "../mermaid-gantt";
import { GALLERY, parseMermaid, supportedKinds, writeMermaid, type Model } from "../mermaid-forms";
import "./mermaid-form";
import "./zoom-pane";

/** Whether a Mermaid source opens in a form (Gantt or a kind with a form). */
const mermaidHasForm = (src: string) => isGantt(src) || !!parseMermaid(src);
import "./block-view";
import "./blocks";
import "./plugin-block";

export interface BlockEditorOptions {
  kind: string;
  source: string;
  /** Shown above (e.g. "Chart"); default: the block's name. */
  title?: string;
  hint?: string;
  project?: string;
  doc?: string;
  /** Kinds to choose from (a new block on a whiteboard). */
  kinds?: { kind: string; label: string; example: string; plugin?: boolean }[];
  /** A plugin block (preview by its plugin). */
  plugin?: boolean;
}

export interface BlockEditorResult { kind: string; source: string }

export function openBlockEditor(o: BlockEditorOptions): Promise<BlockEditorResult | undefined> {
  return new Promise((resolve) => {
    const el = document.createElement("phx-block-editor") as PhxBlockEditor;
    el.opts = o;
    el.kind = o.kind;
    el.src = o.source;
    el.plugin = !!o.plugin;
    el.done = (r) => {
      el.remove();
      resolve(r);
    };
    document.body.append(el);
  });
}

export class PhxBlockEditor extends LitElement {
  static properties = { kind: { state: true }, src: { state: true }, view: { state: true }, preview: { state: true }, plugin: { state: true }, gallery: { state: true }, supported: { state: true } };
  static styles = [base, css`
    dialog { width: 100vw; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: var(--bg); color: var(--fg); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 40%, transparent); }
    .wrap { display: grid; grid-template-rows: auto 1fr; height: 100%; }
    header { display: flex; gap: 10px; align-items: center; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--surface); flex-wrap: wrap; }
    header h2 { margin: 0; font-size: 17px; display: flex; gap: 8px; align-items: center; }
    header .sp { flex: 1; }
    .seg { display: inline-flex; border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
    .seg button { border: 0; border-radius: 0; background: transparent; color: var(--muted); padding: 5px 12px; font-size: 13px; display: inline-flex; gap: 5px; align-items: center; }
    .seg button[aria-pressed="true"] { background: var(--accent-soft); color: var(--fg); }
    main { display: grid; grid-template-columns: minmax(340px, 46%) 1fr; min-height: 0; }
    .left { min-height: 0; overflow: auto; border-right: 1px solid var(--line); }
    .left.form { padding: 14px; }
    .left phx-code-editor { height: 100%; }
    .right { min-height: 0; overflow: auto; padding: 18px 22px; display: grid; align-content: start; gap: 10px; }
    .hint { color: var(--muted); font-size: 13px; margin: 0; max-width: 80ch; }
    .problem { border: 1px solid var(--line); border-left: 3px solid var(--bad); border-radius: 0 var(--radius) var(--radius) 0; padding: 8px 12px; background: var(--surface); font-size: 13px; }
    .problem b { color: var(--bad); }
    .card { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.5); background: var(--surface); padding: 16px; min-height: 200px; --zoom-max: calc(100dvh - 170px); }
    select { width: auto; }
    .switch { margin: 0 0 10px; }
    .switch button { font-size: 13px; display: inline-flex; gap: 6px; align-items: center; }
    .gallery { display: grid; gap: 12px; }
    .gallery > button.ghost { justify-self: start; }
    .kinds { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
    .kindbtn { display: grid; gap: 2px; text-align: left; padding: 10px 12px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); background: var(--surface); color: var(--fg); font-size: 13px; }
    .kindbtn span { color: var(--muted); font-size: 11.5px; font-weight: 400; }
    @media (hover: hover) and (pointer: fine) { .kindbtn:hover { border-color: var(--accent); } }
    @media (max-width: 860px) { main { grid-template-columns: 1fr; grid-template-rows: 1fr 1fr; } .left { border-right: 0; border-bottom: 1px solid var(--line); } }
  `];
  opts!: BlockEditorOptions;
  kind = "";
  src = "";
  plugin = false;
  /** form (charts) or source. */
  view: "form" | "source" = "form";
  /** Mermaid: the gallery of diagram kinds is open. */
  gallery = false;
  /** Gallery ids this Mermaid version can draw (checked once). */
  supported?: Set<string>;
  /** The source shown in the preview (follows the text with a short delay). */
  preview = "";
  done!: (r: BlockEditorResult | undefined) => void;
  private start = "";
  private timer?: number;

  connectedCallback() {
    super.connectedCallback();
    this.start = this.kind + "\n" + this.src;
    this.preview = this.src;
    // Charts and Mermaid Gantt plans open in their form, everything else as source.
    if (!this.hasForm || (this.kind === "mermaid" && !mermaidHasForm(this.src))) this.view = "source";
  }

  firstUpdated() {
    this.renderRoot.querySelector<HTMLDialogElement>("dialog")?.showModal();
  }

  private get hasForm() {
    return this.kind === "chart" || this.kind === "mermaid";
  }

  /** The form side: the chart form, the Gantt form, or how to get there. */
  /** The gallery of Mermaid diagram kinds (only those this Mermaid version draws). */
  private galleryView() {
    if (!this.supported) void supportedKinds().then((ok) => (this.supported = ok));
    const ok = this.supported;
    const current = mermaidHasForm(this.src);
    return html`<div class="gallery">
      <p class="hint">${t(current ? "mmd.switch_hint" : "mmd.no_form")}</p>
      ${ok ? html`<div class="kinds">${GALLERY.filter((g) => ok.has(g.id)).map((g) => html`<button class="kindbtn" @click=${() => {
        if (this.src.trim() && this.kind + "\n" + this.src !== this.start && !confirm(t("mmd.replace"))) return;
        this.setSource(g.example, true);
        this.gallery = false;
        this.view = g.form ? "form" : "source";
      }}><b>${t(g.label as Key)}</b>${g.form ? nothing : html`<span>${t("mmd.source_only")}</span>`}</button>`)}</div>`
        : html`<p class="hint">${t("app.loading")}</p>`}
      ${current ? html`<button class="ghost" @click=${() => (this.gallery = false)}>${t("doc.cancel")}</button>` : nothing}
    </div>`;
  }

  private formView(chart: ChartSpec | undefined) {
    if (this.kind === "mermaid") {
      if (this.gallery || !mermaidHasForm(this.src)) return this.galleryView();
      const switcher = html`<p class="switch"><button class="ghost" @click=${() => (this.gallery = true)}>${icon("Shapes", 14)} ${t("mmd.switch")}</button></p>`;
      if (isGantt(this.src)) {
        return html`${switcher}<phx-gantt-form .plan=${parseGantt(this.src)} @change=${(e: CustomEvent<GanttPlan>) => this.setSource(serializeGantt(e.detail))}></phx-gantt-form>`;
      }
      const p = parseMermaid(this.src)!;
      return html`${switcher}<phx-mermaid-form .kind=${p.kind} .model=${p.model} @change=${(e: CustomEvent<Model>) => this.setSource(writeMermaid(p.kind, e.detail))}></phx-mermaid-form>`;
    }
    return chart
      ? html`<phx-chart-form .spec=${chart} @change=${(e: CustomEvent<ChartSpec>) => this.setSource(chartSource(e.detail))}></phx-chart-form>`
      : html`<p class="problem"><b>${t("blockedit.form_needs_json")}</b></p>`;
  }

  /** The chart in the source, if it is valid JSON (else the form waits for the source). */
  private get chart(): ChartSpec | undefined {
    try {
      const v = JSON.parse(this.src);
      return v && typeof v === "object" && !Array.isArray(v) ? (v as ChartSpec) : undefined;
    } catch {
      return undefined;
    }
  }

  private setSource(s: string, now = false) {
    this.src = s;
    clearTimeout(this.timer);
    if (now) this.preview = s;
    else this.timer = window.setTimeout(() => (this.preview = this.src), 250);
  }

  private problem(): string {
    if (this.kind === "mermaid" || this.plugin) return "";
    const def = blockDef(this.kind);
    if (!def) return "";
    const { model, problems } = def.parse(this.src);
    if (model) return "";
    const p = problems[0];
    return p ? [t(p.key as Key, p.params ?? {}), p.detail].filter(Boolean).join(" – ") : t("block.cannot_show");
  }

  private close(apply: boolean) {
    if (!apply && this.kind + "\n" + this.src !== this.start && !confirm(t("blockedit.discard"))) return;
    this.renderRoot.querySelector<HTMLDialogElement>("dialog")?.close();
    this.done(apply ? { kind: this.kind, source: this.src.trim() } : undefined);
  }

  private previewView() {
    const p = this.preview;
    if (this.kind === "mermaid") return html`<phx-mermaid data-src=${p}></phx-mermaid>`;
    if (this.plugin) return html`<phx-plugin-block data-kind=${this.kind} data-src=${p} data-project=${this.opts.project ?? ""}></phx-plugin-block>`;
    return html`<phx-block data-kind=${this.kind} data-src=${p} data-project=${this.opts.project ?? ""} data-doc=${this.opts.doc ?? ""}></phx-block>`;
  }

  render() {
    const o = this.opts;
    const def = blockDef(this.kind);
    const title = o.title ?? (def ? t(def.label as Key) : this.kind);
    const problem = this.problem();
    const chart = this.view === "form" ? this.chart : undefined;
    const lang = this.kind === "chart" ? "json" : "text";
    return html`<dialog aria-labelledby="be-title" @cancel=${(e: Event) => { e.preventDefault(); this.close(false); }}>
      <div class="wrap">
        <header>
          <h2 id="be-title">${icon(def?.icon ?? "Shapes", 18)} ${title}</h2>
          ${o.kinds?.length ? html`<select aria-label=${t("wb.block_kind")} @change=${(e: Event) => {
            const k = o.kinds!.find((x) => x.kind === (e.target as HTMLSelectElement).value);
            if (!k) return;
            this.kind = k.kind;
            this.plugin = !!k.plugin;
            this.view = k.kind === "chart" || (k.kind === "mermaid" && mermaidHasForm(k.example)) ? "form" : "source";
            this.setSource(k.example, true);
          }}>${o.kinds.map((k) => html`<option value=${k.kind} ?selected=${k.kind === this.kind}>${k.label}</option>`)}</select>` : nothing}
          ${this.hasForm ? html`<div class="seg" role="group" aria-label=${t("blockedit.view")}>
            <button aria-pressed=${this.view === "form" ? "true" : "false"} @click=${() => (this.view = "form")}>${icon("SlidersHorizontal", 14)} ${t("blockedit.form")}</button>
            <button aria-pressed=${this.view === "source" ? "true" : "false"} @click=${() => (this.view = "source")}>${icon("Code", 14)} ${t("blockedit.source")}</button>
          </div>` : nothing}
          <span class="sp"></span>
          <button class="ghost" @click=${() => this.close(false)}>${t("doc.cancel")}</button>
          <button ?disabled=${!!problem || !this.src.trim()} @click=${() => this.close(true)}>${icon("Check", 14)} ${t("blockedit.apply")}</button>
        </header>
        <main>
          ${this.view === "form" && this.hasForm
            ? html`<div class="left form">${this.formView(chart)}</div>`
            : html`<div class="left"><phx-code-editor .lang=${lang} .label=${t("block.source")} .value=${this.src}
                @input=${(e: Event) => this.setSource((e.target as HTMLInputElement).value)}></phx-code-editor></div>`}
          <div class="right">
            ${(o.hint || def) && !(this.view === "form" && this.hasForm) ? html`<p class="hint">${o.hint ?? t(def!.hint as Key)}</p>` : nothing}
            ${problem ? html`<div class="problem" role="alert"><b>${t("block.cannot_show")}:</b> ${problem}</div>` : nothing}
            <div class="card" aria-label=${t("blockedit.preview")}><phx-zoom-pane>${this.previewView()}</phx-zoom-pane></div>
          </div>
        </main>
      </div>
    </dialog>`;
  }
}
customElements.get("phx-block-editor") || customElements.define("phx-block-editor", PhxBlockEditor);
