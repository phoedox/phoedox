// "Download as …": converts a picture in the browser (PNG, JPEG, WebP) with a
// background for transparent parts. Nothing is stored on the server.
import { LitElement, css, html, nothing } from "lit";
import { convertImage, convertedName, fileURL, keepsAlpha, saveBlob, type FileInfo, type ImageFormat } from "../files";
import { t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";
import { toast } from "./toasts";

type Bg = "none" | "white" | "black" | "custom";

export class PhxFileConvert extends LitElement {
  static properties = { file: { state: true }, format: { state: true }, bg: { state: true }, color: { state: true }, quality: { state: true }, preview: { state: true }, busy: { state: true } };
  static styles = [base, css`
    dialog { border: 1px solid var(--line); border-radius: var(--radius-card, 12px); background: var(--surface); color: var(--fg); padding: 20px; width: min(520px, calc(100vw - 32px)); }
    dialog:focus { outline: none; }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    h2 { margin: 0 0 4px; font-size: 18px; }
    .name { color: var(--muted); font-size: 13px; margin: 0 0 14px; overflow-wrap: anywhere; }
    fieldset { border: 0; margin: 0 0 14px; padding: 0; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    legend { font-size: 13px; font-weight: 600; margin-bottom: 6px; padding: 0; }
    fieldset label { display: inline-flex; gap: 6px; align-items: center; border: 1px solid var(--line); border-radius: 999px; padding: 4px 12px 4px 8px; cursor: pointer; font-size: 13.5px; }
    fieldset label:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); }
    fieldset label:has(input:disabled) { opacity: .5; cursor: default; }
    fieldset input[type=radio] { width: auto; margin: 0; }
    input[type=color] { width: 36px; height: 28px; padding: 0; border: 1px solid var(--line); border-radius: var(--radius); background: none; }
    input[type=range] { width: 180px; accent-color: var(--accent); }
    .pv { height: 180px; display: grid; place-items: center; border-radius: var(--radius); margin-bottom: 14px; overflow: hidden;
      background: repeating-conic-gradient(var(--surface2) 0 25%, var(--surface) 0 50%) 0 0 / 16px 16px; }
    .pv img { max-width: 100%; max-height: 100%; object-fit: contain; }
    .hint { color: var(--muted); font-size: 12.5px; margin: -6px 0 14px; }
    .row { display: flex; gap: 8px; justify-content: flex-end; }
  `];
  file?: FileInfo;
  format: ImageFormat = "png";
  bg: Bg = "none";
  color = "#ffffff";
  quality = 0.92;
  preview = "";
  busy = false;
  private timer = 0;

  /** Opens the dialog for a picture. */
  open(f: FileInfo) {
    this.file = f;
    // A different format than the file has, as the likely wish.
    this.format = f.mime === "image/png" ? "jpeg" : "png";
    this.bg = keepsAlpha(this.format) ? "none" : "white";
    this.preview = "";
    void this.updateComplete.then(() => {
      this.renderRoot.querySelector("dialog")?.showModal();
      this.refresh();
    });
  }

  private close() {
    this.renderRoot.querySelector("dialog")?.close();
    if (this.preview) URL.revokeObjectURL(this.preview);
    this.preview = "";
  }

  private background() {
    return { none: "", white: "#ffffff", black: "#000000", custom: this.color }[this.bg];
  }

  private setFormat(f: ImageFormat) {
    this.format = f;
    if (!keepsAlpha(f) && this.bg === "none") this.bg = "white";
    this.refresh();
  }

  /** The converted picture, shortly after the last change. */
  private refresh() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(async () => {
      if (!this.file) return;
      try {
        const b = await convertImage(fileURL(this.file), this.format, this.background(), this.quality);
        if (this.preview) URL.revokeObjectURL(this.preview);
        this.preview = URL.createObjectURL(b);
      } catch {
        this.preview = "";
      }
    }, 120);
  }

  private async save() {
    const f = this.file;
    if (!f) return;
    this.busy = true;
    try {
      saveBlob(await convertImage(fileURL(f), this.format, this.background(), this.quality), convertedName(f.name, this.format));
      this.close();
    } catch {
      toast(t("convert.failed"), "error");
    } finally {
      this.busy = false;
    }
  }

  render() {
    const f = this.file;
    const lossy = this.format !== "png";
    return html`<dialog aria-labelledby="cvt" @close=${() => this.close()}>
      ${f ? html`<h2 id="cvt">${t("convert.title")}</h2>
        <p class="name">${convertedName(f.name, this.format)}</p>
        <div class="pv">${this.preview ? html`<img src=${this.preview} alt=${t("convert.preview")}>` : html`<span class="muted">${t("app.loading")}</span>`}</div>
        <fieldset><legend>${t("convert.format")}</legend>
          ${(["png", "jpeg", "webp"] as const).map((x) => html`<label><input type="radio" name="fmt" .checked=${this.format === x} @change=${() => this.setFormat(x)}> ${{ png: "PNG", jpeg: "JPEG", webp: "WebP" }[x]}</label>`)}
        </fieldset>
        <fieldset><legend>${t("convert.background")}</legend>
          <label><input type="radio" name="bg" ?disabled=${!keepsAlpha(this.format)} .checked=${this.bg === "none"} @change=${() => { this.bg = "none"; this.refresh(); }}> ${t("convert.bg_none")}</label>
          <label><input type="radio" name="bg" .checked=${this.bg === "white"} @change=${() => { this.bg = "white"; this.refresh(); }}> ${t("convert.bg_white")}</label>
          <label><input type="radio" name="bg" .checked=${this.bg === "black"} @change=${() => { this.bg = "black"; this.refresh(); }}> ${t("convert.bg_black")}</label>
          <label><input type="radio" name="bg" .checked=${this.bg === "custom"} @change=${() => { this.bg = "custom"; this.refresh(); }}> ${t("convert.bg_custom")}</label>
          ${this.bg === "custom" ? html`<input type="color" .value=${this.color} aria-label=${t("convert.bg_custom")} @input=${(e: Event) => { this.color = (e.target as HTMLInputElement).value; this.refresh(); }}>` : nothing}
        </fieldset>
        <p class="hint">${keepsAlpha(this.format) ? t("convert.bg_hint") : t("convert.bg_hint_jpeg")}</p>
        ${lossy ? html`<fieldset><legend>${t("convert.quality")}</legend>
          <input type="range" min="0.5" max="1" step="0.01" .value=${String(this.quality)} aria-label=${t("convert.quality")}
            @change=${(e: Event) => { this.quality = Number((e.target as HTMLInputElement).value); this.refresh(); }}> <span>${Math.round(this.quality * 100)} %</span>
        </fieldset>` : nothing}
        <div class="row"><button class="ghost" @click=${() => this.close()}>${t("doc.cancel")}</button>
          <button ?disabled=${this.busy} @click=${() => this.save()}>${icon("Download", 14)} ${t("files.download")}</button></div>` : nothing}
    </dialog>`;
  }
}
customElements.get("phx-file-convert") || customElements.define("phx-file-convert", PhxFileConvert);
