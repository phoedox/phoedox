import { onProjectChange } from "../project-live";
import { LitElement, css, html } from "lit";
import { ApiError, api } from "../api";
import { fileIcon, formatSize, previewURL, uploadFile, type FileInfo, type Storage } from "../files";
import { formatDate, locale, t } from "../i18n";
import { icon } from "../icon";
import { currentProject } from "../state";
import type { PhxFilePreview } from "./file-preview";
import { base } from "./shared";
import "./file-preview";
import { toast } from "./toasts";
import { Watched } from "../watched";

/** Storage bar: used of limit (or just the use without a limit). */
export function storageBar(s: Storage) {
  const lim = s.limitBytes;
  const frac = lim ? Math.min(1, s.usedBytes / lim) : 0;
  return html`<div class="storage">
    <div class="sbar" role=${lim ? "meter" : "presentation"} aria-valuenow=${Math.round(frac * 100)} aria-valuemin="0" aria-valuemax="100"
      aria-label=${t("storage.label")}><span class=${frac > 0.9 ? "full" : ""} style="transform: scaleX(${frac})"></span></div>
    <span class="muted">${lim
      ? t("storage.used_of", { used: formatSize(s.usedBytes, locale()), limit: formatSize(lim, locale()) })
      : t("storage.used", { used: formatSize(s.usedBytes, locale()) })}</span>
  </div>`;
}

export const storageStyles = css`
  .storage { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .sbar { width: 160px; height: 6px; border-radius: calc(var(--radius) * 0.375); background: var(--surface2); overflow: hidden; }
  .sbar span { display: block; height: 100%; background: var(--accent); transform-origin: left; }
  .sbar span.full { background: var(--bad); }
`;

type Pending = { file: File; progress: number };

/** All files of a project with search, previews, storage use and uploads of project files. */
export class PhxProjectFiles extends Watched(LitElement) {
  static properties = { project: {}, files: { state: true }, storage: { state: true }, query: { state: true }, pending: { state: true }, over: { state: true } };
  static styles = [base, storageStyles, css`
    .head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
    .head h1 { margin-right: auto; }
    input[type=search] { max-width: 320px; margin-bottom: 14px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; }
    .tile { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-rows: 120px auto; border: 1px solid var(--line);
      border-radius: calc(var(--radius) * 1.25); overflow: hidden; background: var(--surface); transition: border-color var(--dur-fast) ease; }
    .tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    @media (hover: hover) and (pointer: fine) { .tile:hover { border-color: var(--muted); } }
    .pv { display: grid; place-items: center; background: var(--surface2); color: var(--muted); overflow: hidden; }
    .pv img { width: 100%; height: 100%; object-fit: cover; }
    .cap { padding: 8px 10px; font-size: 13px; min-width: 0; }
    .cap b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .cap span { color: var(--muted); font-size: 12px; }
    .page { min-height: 60vh; border-radius: calc(var(--radius) * 1.5); outline: 2px dashed transparent; outline-offset: 8px; transition: outline-color var(--dur-fast) ease; }
    .page.over { outline-color: var(--accent); }
    input[type=file] { display: none; }
    .pending { display: grid; gap: 8px; margin: 0 0 14px; padding: 0; list-style: none; max-width: 420px; }
    .pending li { font-size: 13px; }
    .pending b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .bar { height: 4px; border-radius: calc(var(--radius) * 0.25); background: var(--surface2); overflow: hidden; margin-top: 4px; }
    .bar span { display: block; height: 100%; background: var(--accent); transform-origin: left; transition: transform var(--dur) var(--ease-out); }
    @media (prefers-reduced-motion: reduce) { .bar span, .page { transition: none; } }
  `];
  project = "";
  files?: FileInfo[];
  storage?: Storage;
  query = "";
  pending: Pending[] = [];
  over = false;
  private loaded = "";

  private unlive?: () => void;

  connectedCallback() {
    super.connectedCallback();
    this.unlive = onProjectChange(/^file\./, () => void this.load());
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unlive?.();
  }

  async willUpdate() {
    if (this.loaded === this.project) return;
    this.loaded = this.project;
    this.query = new URLSearchParams(location.search).get("q") ?? "";
    await this.load();
    const open = new URLSearchParams(location.search).get("open");
    const f = this.files?.find((x) => x.id === open);
    if (f) {
      await this.updateComplete;
      this.open(f);
    }
  }

  private async load() {
    [this.files, this.storage] = await Promise.all([
      api<FileInfo[]>("GET", `/projects/${this.project}/files`).catch(() => []),
      api<Storage>("GET", `/projects/${this.project}/storage`).catch(() => undefined),
    ]);
  }

  private get canEdit() {
    return ["editor", "owner"].includes(currentProject.get()?.role ?? "");
  }

  /** Uploads files as project files (not attached to a page or entry), one after another. */
  private async upload(list: FileList | File[]) {
    const files = Array.from(list);
    if (!files.length) return;
    const items = files.map((file) => ({ file, progress: 0 }));
    this.pending = [...this.pending, ...items];
    let done = 0;
    for (const p of items) {
      try {
        await uploadFile(this.project, p.file, {}, (v) => {
          p.progress = v;
          this.pending = [...this.pending];
        });
        done++;
      } catch (e) {
        toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
      }
      this.pending = this.pending.filter((x) => x !== p);
    }
    await this.load();
    if (done) toast(t("files.uploaded", { n: done }), "ok");
  }

  private onDragOver(e: DragEvent) {
    if (!this.canEdit || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    this.over = true;
  }

  private onDragLeave(e: DragEvent) {
    if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) this.over = false;
  }

  private onDrop(e: DragEvent) {
    if (!this.canEdit) return;
    e.preventDefault();
    this.over = false;
    if (e.dataTransfer?.files.length) void this.upload(e.dataTransfer.files);
  }

  private open(f: FileInfo) {
    this.renderRoot.querySelector<PhxFilePreview>("phx-file-preview")!.open(f);
  }

  render() {
    if (!this.files) return html`<p class="muted">${t("app.loading")}</p>`;
    const q = this.query.trim().toLowerCase();
    const shown = q ? this.files.filter((f) => f.name.toLowerCase().includes(q)) : this.files;
    const canEdit = this.canEdit;
    return html`<div class="enter page ${this.over ? "over" : ""}" @dragover=${this.onDragOver} @dragleave=${this.onDragLeave} @drop=${this.onDrop}>
      <div class="head"><h1>${t("files.page_title")}</h1>${this.storage ? storageBar(this.storage) : ""}
        ${canEdit ? html`<button @click=${() => this.renderRoot.querySelector<HTMLInputElement>("input[type=file]")!.click()}>${icon("Upload", 15)} ${t("files.upload")}</button>
          <input type="file" multiple @change=${(e: Event) => { const i = e.target as HTMLInputElement; if (i.files) void this.upload(Array.from(i.files)); i.value = ""; }}>` : ""}
      </div>
      <input type="search" .value=${this.query} placeholder=${t("files.filter")} aria-label=${t("files.filter")}
        @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}>
      ${this.pending.length ? html`<ul class="pending" aria-live="polite">${this.pending.map((p) => html`<li><b>${p.file.name}</b>
        <div class="bar" role="progressbar" aria-label=${p.file.name} aria-valuenow=${Math.round(p.progress * 100)} aria-valuemin="0" aria-valuemax="100"><span style="transform: scaleX(${p.progress})"></span></div></li>`)}</ul>` : ""}
      ${shown.length ? html`<div class="grid">${shown.map((f) => html`<button class="tile" @click=${() => this.open(f)} aria-label=${t("files.open", { name: f.name })}>
        <span class="pv">${f.hasPreview ? html`<img src=${previewURL(f)} alt="" loading="lazy">` : icon(fileIcon(f.mime), 28)}</span>
        <span class="cap"><b>${f.name}</b><span>${formatSize(f.size, locale())} · ${formatDate(f.createdAt)}</span></span>
      </button>`)}</div>` : html`<p class="muted">${t(q ? "files.no_match" : canEdit ? "files.empty_upload" : "files.empty")}</p>`}
      <phx-file-preview .project=${this.project} .editable=${canEdit} @changed=${() => this.load()}></phx-file-preview>
    </div>`;
  }
}
customElements.define("phx-project-files", PhxProjectFiles);
