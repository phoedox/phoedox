import { LitElement, css, html, nothing } from "lit";
import { t, type Key } from "../i18n";
import { icon } from "../icon";
import { pictureName, snapshot, soleSvg, type ImageFormat, type Snapshot, type SnapshotOptions } from "../snapshot";
import { base } from "./shared";
import { toast } from "./toasts";

type Background = "transparent" | "light" | "dark";

const FORMATS: ImageFormat[] = ["png", "jpeg", "webp", "svg"];
const SCALES = [1, 2, 3];

/** Whether the page shows in dark colours now. */
function pageDark(): boolean {
  const d = document.documentElement.dataset.theme;
  return d === "dark" || (d !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
}

/**
 * Tells blocks that draw their colours once (Mermaid) that the light or dark
 * look changed, and waits until they have drawn again.
 */
async function themeChanged() {
  const wait: Promise<unknown>[] = [];
  dispatchEvent(new CustomEvent("phx-theme-change", { detail: { wait } }));
  await Promise.allSettled(wait);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

/** Something to export that draws itself (a whiteboard), instead of a block of a page. */
export interface ImageSource {
  /** File name without extension. */
  name: string;
  /** True when the SVG holds only vector shapes. */
  vector: boolean;
  render(o: SnapshotOptions): Promise<Snapshot>;
}

/**
 * "Export as image" for one block of a page or a whole whiteboard: format (PNG, JPEG, WebP, SVG),
 * background (transparent, light, dark) and size, with a preview; download
 * or copy. A light or dark background shows the page in those colours while
 * the dialog is open, so text and lines match the background.
 */
export class PhxImageExport extends LitElement {
  static properties = {
    format: { state: true }, background: { state: true }, ink: { state: true }, scale: { state: true },
    preview: { state: true }, shot: { state: true }, busy: { state: true }, failed: { state: true },
  };
  static styles = [base, css`
    dialog { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.75); padding: 20px 22px; width: min(720px, calc(100vw - 32px)); background: var(--bg); color: var(--fg); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    h2 { margin: 0 0 14px; font-size: 18px; display: flex; gap: 8px; align-items: center; }
    .grid { display: grid; grid-template-columns: minmax(0, 1fr) 250px; gap: 18px; align-items: start; }
    @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } }
    .pv { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); min-height: 180px; max-height: 60vh; overflow: auto; display: grid; place-items: center; padding: 12px;
      background-color: var(--surface);
      background-image: linear-gradient(45deg, var(--surface2) 25%, transparent 25%, transparent 75%, var(--surface2) 75%), linear-gradient(45deg, var(--surface2) 25%, transparent 25%, transparent 75%, var(--surface2) 75%);
      background-size: 16px 16px; background-position: 0 0, 8px 8px; }
    .pv img { max-width: 100%; height: auto; display: block; }
    .pv .muted { background: var(--surface); padding: 4px 8px; border-radius: calc(var(--radius) * 0.75); }
    fieldset { border: 0; padding: 0; margin: 0 0 14px; }
    legend { font-weight: 600; font-size: 13px; margin-bottom: 6px; padding: 0; }
    .seg { display: flex; flex-wrap: wrap; gap: 6px; }
    .seg label { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border: 1px solid var(--line); border-radius: var(--radius); cursor: pointer; font-size: 13px; background: var(--surface); }
    .seg label:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); }
    .seg label:has(input:disabled) { opacity: .5; cursor: not-allowed; }
    .seg label:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; }
    .seg input { position: absolute; opacity: 0; pointer-events: none; }
    .sw { width: 14px; height: 14px; border-radius: calc(var(--radius) * 0.5); border: 1px solid var(--line); flex: none; }
    .sw.transparent { background: repeating-conic-gradient(var(--surface2) 0 25%, var(--surface) 0 50%) 50% / 8px 8px; }
    .sw.light { background: #fff; }
    .sw.dark { background: #14110f; }
    .hint { color: var(--muted); font-size: 12.5px; margin: 4px 0 0; }
    .size { color: var(--muted); font-size: 12.5px; margin: 0 0 12px; }
    .actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; flex-wrap: wrap; }
  `];

  format: ImageFormat = "png";
  background: Background = "transparent";
  /** With a transparent background: text for light (dark text) or dark surfaces. */
  ink: "light" | "dark" = "light";
  scale = 2;
  preview = "";
  shot?: Snapshot;
  busy = false;
  failed = false;
  private target?: Element;
  private source?: ImageSource;
  private page = "";
  /** data-theme of the page before the dialog changed it (null: none set). */
  private savedTheme?: string | null;
  private run = 0;

  /** Opens the dialog for a block; page names the downloaded file. */
  open(target: Element, page: string) {
    this.target = target;
    this.source = undefined;
    this.page = page;
    this.show();
  }

  /** Opens the dialog for something that draws its own picture (a whiteboard). */
  openSource(source: ImageSource) {
    this.source = source;
    this.target = undefined;
    this.page = source.name;
    this.show();
  }

  private show() {
    const dark = pageDark();
    this.background = dark ? "dark" : "light";
    this.ink = dark ? "dark" : "light";
    this.format = "png";
    this.failed = false;
    this.updateComplete.then(() => {
      this.renderRoot.querySelector<HTMLDialogElement>("dialog")?.showModal();
      void this.make();
    });
  }

  private wantsDark(): boolean {
    return this.background === "transparent" ? this.ink === "dark" : this.background === "dark";
  }

  /** Shows the page in the colours the picture needs. */
  private async useColours() {
    const dark = this.wantsDark();
    if (pageDark() === dark) return;
    const root = document.documentElement;
    if (this.savedTheme === undefined) this.savedTheme = root.dataset.theme ?? null;
    root.dataset.theme = dark ? "dark" : "light";
    await themeChanged();
  }

  private async restoreColours() {
    if (this.savedTheme === undefined) return;
    const root = document.documentElement;
    if (this.savedTheme === null) delete root.dataset.theme;
    else root.dataset.theme = this.savedTheme;
    this.savedTheme = undefined;
    await themeChanged();
  }

  private async render1(format: ImageFormat): Promise<Snapshot> {
    await this.useColours();
    const bg = this.background === "transparent" ? null : getComputedStyle(document.body).backgroundColor;
    const o = { format, background: bg, scale: this.scale, padding: bgPadding(this.background) };
    return this.source ? this.source.render(o) : snapshot(this.target!, o);
  }

  private async make() {
    if (!this.target && !this.source) return;
    const run = ++this.run;
    this.busy = true;
    try {
      const shot = await this.render1(this.format);
      if (run !== this.run) return;
      if (this.preview) URL.revokeObjectURL(this.preview);
      this.preview = URL.createObjectURL(shot.blob);
      this.shot = shot;
      this.failed = false;
    } catch (e) {
      console.warn("image export", e);
      if (run === this.run) this.failed = true;
    } finally {
      if (run === this.run) this.busy = false;
    }
  }

  private set(change: Partial<Pick<PhxImageExport, "format" | "background" | "ink" | "scale">>) {
    Object.assign(this, change);
    // JPEG has no transparency.
    if (this.format === "jpeg" && this.background === "transparent") this.background = this.ink === "dark" ? "dark" : "light";
    void this.make();
  }

  private download() {
    if (!this.shot || (!this.target && !this.source)) return;
    const a = document.createElement("a");
    a.href = this.preview;
    a.download = this.target ? pictureName(this.page, this.target, this.format) : `${this.page || "picture"}.${this.format === "jpeg" ? "jpg" : this.format}`;
    a.click();
  }

  private async copy() {
    if (!this.target && !this.source) return;
    try {
      // The clipboard takes PNG pictures everywhere.
      const shot = this.format === "png" && this.shot ? this.shot : await this.render1("png");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": shot.blob })]);
      toast(t("imgexp.copied"));
    } catch {
      toast(t("imgexp.copy_failed"), "error");
    }
  }

  private async closed() {
    this.run++;
    if (this.preview) URL.revokeObjectURL(this.preview);
    this.preview = "";
    this.shot = undefined;
    this.target = undefined;
    this.source = undefined;
    await this.restoreColours();
  }

  private radio<T extends string | number>(name: string, value: T, current: T, label: unknown, onPick: () => void, disabled = false) {
    return html`<label><input type="radio" name=${name} .checked=${value === current} ?disabled=${disabled} @change=${onPick}>${label}</label>`;
  }

  render() {
    const vector = this.source ? this.source.vector : this.target ? !!soleSvg(this.target) : false;
    const raster = this.format !== "svg";
    const s = this.shot;
    return html`<dialog aria-labelledby="imgexp-title" @close=${this.closed}>
      <h2 id="imgexp-title">${icon("ImageDown", 18)} ${t("imgexp.title")}</h2>
      <div class="grid">
        <div class="pv" aria-live="polite">
          ${this.failed ? html`<span class="muted">${t("imgexp.failed")}</span>`
            : this.preview ? html`<img src=${this.preview} alt=${t("imgexp.preview")}>` : html`<span class="muted">${t("app.loading")}</span>`}
        </div>
        <div>
          <fieldset><legend>${t("imgexp.format")}</legend><div class="seg" role="radiogroup">
            ${FORMATS.map((f) => this.radio("fmt", f, this.format, t(`imgexp.fmt_${f}` as Key), () => this.set({ format: f })))}
          </div>
          ${this.format === "svg" && !vector ? html`<p class="hint">${t("imgexp.svg_html")}</p>` : nothing}
          ${this.format === "jpeg" ? html`<p class="hint">${t("imgexp.jpeg_bg")}</p>` : nothing}</fieldset>
          <fieldset><legend>${t("imgexp.background")}</legend><div class="seg" role="radiogroup">
            ${(["transparent", "light", "dark"] as Background[]).map((b) => this.radio("bg", b, this.background,
              html`<span class="sw ${b}" aria-hidden="true"></span>${t(`imgexp.bg_${b}` as Key)}`, () => this.set({ background: b }), b === "transparent" && this.format === "jpeg"))}
          </div></fieldset>
          ${this.background === "transparent" ? html`<fieldset><legend>${t("imgexp.ink")}</legend><div class="seg" role="radiogroup">
            ${(["light", "dark"] as const).map((k) => this.radio("ink", k, this.ink, t(`imgexp.ink_${k}` as Key), () => this.set({ ink: k })))}
          </div><p class="hint">${t("imgexp.ink_hint")}</p></fieldset>` : nothing}
          ${raster ? html`<fieldset><legend>${t("imgexp.scale")}</legend><div class="seg" role="radiogroup">
            ${SCALES.map((n) => this.radio("scale", n, this.scale, `${n}×`, () => this.set({ scale: n })))}
          </div></fieldset>` : nothing}
          ${s ? html`<p class="size">${t("imgexp.size", { w: s.width, h: s.height })}</p>` : nothing}
        </div>
      </div>
      <div class="actions">
        <button class="ghost" @click=${() => this.renderRoot.querySelector("dialog")?.close()}>${t("doc.cancel")}</button>
        <button class="ghost" ?disabled=${this.busy || this.failed || typeof ClipboardItem === "undefined"} @click=${this.copy}>${icon("Copy", 14)} ${t("imgexp.copy")}</button>
        <button ?disabled=${this.busy || this.failed || !s} @click=${this.download}>${icon("Download", 14)} ${t("imgexp.download")}</button>
      </div>
    </dialog>`;
  }
}

/** Some room around the block when it has a background; none when transparent. */
function bgPadding(b: Background): number {
  return b === "transparent" ? 0 : 16;
}

customElements.get("phx-image-export") || customElements.define("phx-image-export", PhxImageExport);
