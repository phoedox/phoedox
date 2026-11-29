import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, type PluginImporterInfo } from "../api";
import { locale, t } from "../i18n";
import { icon, lucideName } from "../icon";
import { docsVersion } from "../state";
import { base } from "./shared";

interface Result { created: string[]; skipped: string[]; entity?: string; format?: string; files?: number }

/** Keys plugins commonly use in their summaries, shown translated. */
const KNOWN_KEYS = ["people", "created", "updated", "links", "kept", "problems", "suggestions", "pages", "files", "skipped"];

/** One choice of the dialog: a built-in import or a plugin's importer. */
interface Source {
  key: string;
  icon: string;
  label: string;
  description: string;
  accept: string;
  /** Built-in imports post the raw file to /import/<kind>. */
  builtin?: "markdown" | "openapi";
  importer?: PluginImporterInfo;
}

/**
 * Import (ADR-0098): first choose what to import – Markdown/Notion/Confluence
 * ZIP, OpenAPI, or an importer of the project's plugins – then upload the
 * file. Plugin importers show a dry run first. With inline it renders as a
 * page (the Import route) instead of a modal dialog.
 */
export class PhxImportDialog extends LitElement {
  static properties = {
    project: {}, inline: { type: Boolean }, importers: { state: true }, source: { state: true },
    busy: { state: true }, error: { state: true }, result: { state: true }, preview: { state: true }, file: { state: true },
  };
  static styles = [base, css`
    :host { display: block; }
    dialog { border: 1px solid var(--line); border-radius: 14px; padding: 20px 22px; width: min(680px, calc(100vw - 32px)); background: var(--bg); color: var(--fg); }
    dialog::backdrop { background: color-mix(in srgb, #000 35%, transparent); }
    h2 { margin: 0 0 4px; font-size: 18px; display: flex; gap: 8px; align-items: center; }
    .lead { color: var(--muted); font-size: 13.5px; margin: 0 0 14px; }
    .choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
    .choice { display: grid; gap: 6px; align-content: start; text-align: left; padding: 12px; border-radius: 10px; border: 1px solid var(--line);
      background: var(--surface); color: var(--fg); font: inherit; cursor: pointer; transition: border-color var(--dur-fast) ease; }
    @media (hover: hover) and (pointer: fine) { .choice:hover { border-color: var(--accent); } }
    .choice:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .choice .name { display: flex; gap: 8px; align-items: center; font-weight: 600; }
    .choice .name .ico { color: var(--accent); }
    .choice .desc { color: var(--muted); font-size: 13px; line-height: 1.4; }
    .choice .from { color: var(--muted); font: 11.5px var(--font-mono); }
    .drop { display: grid; gap: 10px; justify-items: start; border: 1px dashed var(--line); border-radius: 12px; padding: 18px; background: var(--surface); }
    .drop.over { border-color: var(--accent); background: var(--accent-soft); }
    .summary { display: grid; gap: 4px; margin: 0; padding: 12px 14px; list-style: none; border-radius: 10px; background: var(--surface2); font-size: 14px; }
    .summary b { font-variant-numeric: tabular-nums; }
    .row { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; margin-top: 16px; }
    .row .sp { flex: 1; }
    .res ul { columns: 2; font-size: 14px; }
    .hint { font-size: 13px; color: var(--muted); margin: 0; }
  `];
  project = "";
  inline = false;
  importers: PluginImporterInfo[] = [];
  source?: Source;
  busy = false;
  error = "";
  result?: Result;
  /** Summary of a plugin importer (dry run, then the import). */
  preview?: { data: Record<string, unknown>; done: boolean };
  /** The chosen file of a plugin import, kept for the real run after the preview. */
  file?: { name: string; content: string };

  connectedCallback() {
    super.connectedCallback();
    if (this.inline) void this.loadImporters();
  }

  /** Opens the dialog at the first step. */
  async open() {
    this.reset();
    await this.loadImporters();
    await this.updateComplete;
    this.renderRoot.querySelector("dialog")?.showModal();
  }

  private async loadImporters() {
    this.importers = (await api<PluginImporterInfo[]>("GET", `/projects/${this.project}/plugin-importers`).catch(() => [])) ?? [];
  }

  private reset() {
    this.source = undefined;
    this.busy = false;
    this.error = "";
    this.result = undefined;
    this.preview = undefined;
    this.file = undefined;
  }

  private close() {
    this.renderRoot.querySelector("dialog")?.close();
  }

  private sources(): Source[] {
    const builtin: Source[] = [
      { key: "markdown", icon: "FolderOpen", label: t("import.markdown"), description: t("import.markdown_hint"), accept: ".zip,application/zip", builtin: "markdown" },
      { key: "openapi", icon: "Braces", label: t("import.openapi"), description: t("import.openapi_hint"), accept: ".json,.yaml,.yml,application/json,application/yaml", builtin: "openapi" },
    ];
    const plug = this.importers.map((im): Source => {
      const tx = im.i18n?.[locale()] ?? {};
      return { key: `${im.plugin}/${im.id}`, icon: lucideName(im.icon ?? "puzzle"), label: tx.label || im.label, description: tx.description || im.description || "",
        accept: (im.accept ?? []).join(","), importer: im };
    });
    return [...builtin, ...plug];
  }

  private async pick(file: File | undefined) {
    const src = this.source;
    if (!file || !src || this.busy) return;
    this.error = "";
    this.result = undefined;
    this.preview = undefined;
    this.busy = true;
    try {
      if (src.builtin) {
        // Raw body: the server reads ZIP, JSON or YAML itself.
        const res = await fetch(`/api/v1/projects/${this.project}/import/${src.builtin}`, { method: "POST", body: file, headers: { "X-Phoedox": "1" }, credentials: "same-origin" });
        const data = await res.json();
        if (!res.ok) throw new ApiError(res.status, data.code ?? "unknown", data.key ?? "error.unknown", data.params ?? {});
        this.result = data as Result;
        docsVersion.set(docsVersion.get() + 1);
      } else if (src.importer) {
        if (file.size > 7 << 20) throw new Error(t("import.too_big", { mb: 7 }));
        this.file = { name: file.name, content: await file.text() };
        await this.run(true);
      }
    } catch (err) {
      this.error = err instanceof ApiError ? err.text : err instanceof Error && err.message ? err.message : t("error.unknown");
    } finally {
      this.busy = false;
    }
  }

  /** Runs the plugin importer, first as a dry run (preview), then for real. */
  private async run(dryRun: boolean) {
    const im = this.source?.importer;
    if (!im || !this.file) return;
    this.busy = true;
    this.error = "";
    try {
      const data = await api<unknown>("POST", `/projects/${this.project}/plugin-importers/${encodeURIComponent(im.plugin)}/${encodeURIComponent(im.id)}`,
        { content: this.file.content, filename: this.file.name, dry_run: dryRun });
      this.preview = { data: data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : { result: data }, done: !dryRun };
      if (!dryRun) docsVersion.set(docsVersion.get() + 1);
    } catch (err) {
      this.error = err instanceof ApiError ? err.text : t("error.unknown");
    } finally {
      this.busy = false;
    }
  }

  /** A plugin's summary: numbers, lists (count and first names) and short texts as they come. */
  private summary(data: Record<string, unknown>) {
    const rows = Object.entries(data).flatMap(([k, v]) => {
      const key = KNOWN_KEYS.includes(k) ? t(`import.key.${k}` as never) : k.replace(/_/g, " ");
      if (typeof v === "number") return [html`<li><b>${v.toLocaleString(locale())}</b> ${key}</li>`];
      if (typeof v === "string" && v.length <= 300) return [html`<li>${key}: ${v}</li>`];
      if (Array.isArray(v)) {
        const names = v.map((x) => (typeof x === "string" ? x : typeof x === "object" && x ? String((x as Record<string, unknown>).name ?? (x as Record<string, unknown>).slug ?? "") : String(x))).filter(Boolean);
        return [html`<li><b>${v.length.toLocaleString(locale())}</b> ${key}${names.length ? html`: <span class="muted">${names.slice(0, 8).join(", ")}${names.length > 8 ? " …" : ""}</span>` : nothing}</li>`];
      }
      return [];
    });
    return rows.length ? html`<ul class="summary">${rows}</ul>` : html`<p class="hint">${t("import.no_summary")}</p>`;
  }

  private onDrop(e: DragEvent) {
    e.preventDefault();
    (e.currentTarget as HTMLElement).classList.remove("over");
    void this.pick(e.dataTransfer?.files?.[0]);
  }

  private body() {
    const src = this.source;
    if (!src) {
      return html`<h2 id="it">${icon("Upload", 18)} ${t("import.title")}</h2>
        <p class="lead">${t("import.choose")}</p>
        <div class="choices">${this.sources().map((s) => html`<button class="choice" @click=${() => { this.reset(); this.source = s; }}>
          <span class="name">${icon(s.icon, 16)} ${s.label}</span>
          ${s.description ? html`<span class="desc">${s.description}</span>` : nothing}
          ${s.importer ? html`<span class="from">${t("import.from_plugin", { plugin: s.importer.plugin })}</span>` : nothing}</button>`)}</div>
        ${this.inline ? nothing : html`<div class="row"><button class="ghost" @click=${this.close}>${t("doc.cancel")}</button></div>`}`;
    }
    const r = this.result;
    const pv = this.preview;
    return html`<h2 id="it">${icon(src.icon, 18)} ${src.label}</h2>
      ${src.description ? html`<p class="lead">${src.description}</p>` : nothing}
      ${pv ? nothing : html`<label class="drop" @dragover=${(e: DragEvent) => { e.preventDefault(); (e.currentTarget as HTMLElement).classList.add("over"); }}
          @dragleave=${(e: DragEvent) => (e.currentTarget as HTMLElement).classList.remove("over")} @drop=${this.onDrop}>
        <span class="hint">${t("import.drop")}${src.accept ? html` · <code>${src.accept.split(",").filter((a) => a.startsWith(".")).join(" ")}</code>` : nothing}</span>
        <span class="btn" aria-busy=${this.busy ? "true" : "false"}>${icon(this.busy ? "Loader" : "Upload", 14)} ${this.busy ? t("import.running") : t("import.choose_file")}</span>
        <input type="file" accept=${src.accept} hidden ?disabled=${this.busy} @change=${(e: Event) => { const i = e.target as HTMLInputElement; void this.pick(i.files?.[0]); i.value = ""; }}>
      </label>`}
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      ${pv ? html`<div role="status">
        <p><strong>${t(pv.done ? "import.done_plugin" : "import.preview", { file: this.file?.name ?? "" })}</strong></p>
        ${this.summary(pv.data)}</div>` : nothing}
      ${r ? html`<div class="res" role="status">
        <p><strong>${t("import.done", { count: r.created.length })}</strong>${r.format ? html` · ${t(`import.format.${r.format}` as never)}` : ""}${r.files ? html` · ${t("import.files", { count: r.files })}` : ""}${r.entity ? html` · <a href="/p/${this.project}/e/${r.entity}">${t("import.entity")}</a>` : ""}</p>
        <ul>${r.created.map((s) => html`<li><a href="/p/${this.project}/d/${s}">${s}</a></li>`)}</ul>
        ${r.skipped.length ? html`<p class="hint">${t("import.skipped", { count: r.skipped.length })}: ${r.skipped.slice(0, 20).join(", ")}${r.skipped.length > 20 ? " …" : ""}</p>` : ""}
      </div>` : nothing}
      <div class="row">
        <button class="ghost" ?disabled=${this.busy} @click=${() => this.reset()}>${icon("ChevronLeft", 14)} ${t("create.back")}</button>
        <span class="sp"></span>
        ${pv && !pv.done ? html`<button class="ghost" ?disabled=${this.busy} @click=${() => { this.preview = undefined; this.file = undefined; }}>${t("import.other_file")}</button>
          <button ?disabled=${this.busy} @click=${() => this.run(false)}>${icon("Check", 14)} ${this.busy ? t("import.running") : t("import.run")}</button>` : nothing}
        ${this.inline ? nothing : html`<button class="ghost" @click=${this.close}>${pv?.done || r ? t("import.close") : t("doc.cancel")}</button>`}
      </div>`;
  }

  render() {
    if (this.inline) return html`<div class="enter">${this.body()}</div>`;
    return html`<dialog aria-labelledby="it" @close=${() => this.reset()}>${this.body()}</dialog>`;
  }
}
customElements.define("phx-import-dialog", PhxImportDialog);
