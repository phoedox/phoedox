import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, type PluginImporterInfo } from "../api";
import { locale, t } from "../i18n";
import { icon, lucideName } from "../icon";
import { docsVersion } from "../state";
import { base } from "./shared";

interface Result { created: string[]; skipped: string[]; entity?: string; format?: string; files?: number; notes?: { key: string; params?: Record<string, unknown> }[] }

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
  builtin?: "markdown" | "openapi" | "excalidraw";
  importer?: PluginImporterInfo;
}

/**
 * Import (ADR-0098): first choose what to import – Markdown/Notion/Confluence
 * ZIP, OpenAPI, or an importer of the project's plugins – then upload the
 * file. Plugin importers show a dry run first. With inline it renders as a
 * page (the Import route) instead of a modal dialog.
 */
/** Base64 of binary file content (in chunks, so large files do not overflow the stack). */
function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export class PhxImportDialog extends LitElement {
  static properties = {
    project: {}, inline: { type: Boolean }, importers: { state: true }, source: { state: true },
    busy: { state: true }, error: { state: true }, result: { state: true }, preview: { state: true }, file: { state: true }, q: { state: true },
  };
  static styles = [base, css`
    :host { display: block; }
    dialog { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.75); padding: 20px 22px; width: min(680px, calc(100vw - 32px)); background: var(--bg); color: var(--fg); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    h2 { margin: 0 0 4px; font-size: 18px; display: flex; gap: 8px; align-items: center; }
    .lead { color: var(--muted); font-size: 13.5px; margin: 0 0 14px; }
    .search { display: flex; gap: 8px; align-items: center; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.125); padding: 6px 10px; background: var(--surface); margin-bottom: 10px; }
    .search input { border: 0; outline: 0; background: none; padding: 0; width: 100%; min-width: 0; }
    .search .ico { color: var(--muted); flex: none; }
    .list { max-height: min(56vh, 520px); overflow: auto; display: grid; gap: 12px; padding-right: 2px; }
    .grp { display: grid; gap: 4px; }
    .grp h3 { margin: 0; font: 600 11.5px var(--font-body); text-transform: uppercase; letter-spacing: .06em; color: var(--muted); display: flex; gap: 6px; align-items: center; }
    .items { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); background: var(--surface); overflow: hidden; }
    .item { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto 16px; gap: 10px; align-items: center; width: 100%; text-align: left;
      padding: 9px 12px; border: 0; border-top: 1px solid var(--line); background: none; color: var(--fg); font: inherit; cursor: pointer; }
    .items > .item:first-child { border-top: 0; }
    @media (hover: hover) and (pointer: fine) { .item:hover { background: color-mix(in srgb, var(--accent-soft) 40%, transparent); } }
    .item:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .item > .ico:first-child { color: var(--accent); }
    .item .t { display: grid; min-width: 0; }
    .item .t b { font-weight: 600; font-size: 14.5px; }
    .item .t span { color: var(--muted); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .item .ext { display: flex; gap: 4px; }
    .item .ext code { font-size: 11.5px; color: var(--muted); border: 1px solid var(--line); border-radius: 999px; padding: 0 6px; }
    .item .chev { color: var(--muted); }
    .none { color: var(--muted); font-size: 14px; margin: 4px 0; }
    @media (max-width: 560px) { .item { grid-template-columns: 22px minmax(0, 1fr) 16px; } .item .ext { display: none; } }
    .drop { display: grid; gap: 10px; justify-items: start; border: 1px dashed var(--line); border-radius: calc(var(--radius) * 1.5); padding: 18px; background: var(--surface); }
    .drop.over { border-color: var(--accent); background: var(--accent-soft); }
    .summary { display: grid; gap: 4px; margin: 0; padding: 12px 14px; list-style: none; border-radius: calc(var(--radius) * 1.25); background: var(--surface2); font-size: 14px; }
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
  /** The chosen file: text as it is, binary files (Excel, PDF, Word …) as base64. */
  file?: { name: string; content: string; base64?: string };
  /** Filter of the choice list. */
  q = "";

  connectedCallback() {
    super.connectedCallback();
    if (this.inline) void this.loadImporters();
  }

  /** Opens the dialog at the first step. */
  async open() {
    this.reset();
    this.q = "";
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
      { key: "excalidraw", icon: "Presentation", label: t("import.excalidraw"), description: t("import.excalidraw_hint"), accept: ".excalidraw,.excalidrawlib,application/json", builtin: "excalidraw" },
    ];
    const plug = this.importers.map((im): Source => {
      const tx = im.i18n?.[locale()] ?? {};
      return { key: `${im.plugin}/${im.id}`, icon: lucideName(im.icon ?? "puzzle"), label: tx.label || im.label, description: tx.description || im.description || "",
        accept: (im.accept ?? []).join(","), importer: im };
    });
    return [...builtin, ...plug];
  }

  /** The last imports used here (per browser), shown on top. */
  private recent(): string[] {
    try {
      return JSON.parse(localStorage.getItem("phx.import.recent") ?? "[]") as string[];
    } catch {
      return [];
    }
  }

  private choose(s: Source) {
    this.reset();
    this.source = s;
    try {
      localStorage.setItem("phx.import.recent", JSON.stringify([s.key, ...this.recent().filter((k) => k !== s.key)].slice(0, 3)));
    } catch {
      /* not remembered */
    }
  }

  private item(s: Source) {
    const ext = s.accept.split(",").filter((a) => a.startsWith("."));
    return html`<button class="item" @click=${() => this.choose(s)}>
      ${icon(s.icon, 18)}
      <span class="t"><b>${s.label}</b>${s.description ? html`<span title=${s.description}>${s.description}</span>` : nothing}</span>
      <span class="ext">${ext.slice(0, 3).map((e) => html`<code>${e}</code>`)}</span>
      <span class="chev">${icon("ChevronRight", 15)}</span></button>`;
  }

  /** The choice: recently used, built-in imports, then one group per plugin; a search filters all. */
  private choices() {
    const all = this.sources();
    const q = this.q.trim().toLowerCase();
    const match = (s: Source) => !q || `${s.label} ${s.description} ${s.accept} ${s.importer?.pluginName ?? ""} ${s.importer?.plugin ?? ""}`.toLowerCase().includes(q);
    const groups: { title: unknown; items: Source[] }[] = [];
    const recent = q ? [] : this.recent().map((k) => all.find((s) => s.key === k)).filter((s): s is Source => !!s);
    if (recent.length && all.length > 4) groups.push({ title: html`${icon("History", 12)} ${t("import.recent")}`, items: recent });
    groups.push({ title: t("import.builtin"), items: all.filter((s) => s.builtin && match(s)) });
    const plugins = new Map<string, Source[]>();
    for (const s of all) if (s.importer && match(s)) plugins.set(s.importer.plugin, [...(plugins.get(s.importer.plugin) ?? []), s]);
    for (const [, items] of [...plugins].sort((a, b) => (a[1][0].importer?.pluginName ?? a[0]).localeCompare(b[1][0].importer?.pluginName ?? b[0], locale()))) {
      groups.push({ title: html`${icon("Puzzle", 12)} ${items[0].importer?.pluginName ?? items[0].importer?.plugin}`, items });
    }
    const shown = groups.filter((g) => g.items.length);
    return html`<label class="search">${icon("Search", 15)}<input type="search" .value=${this.q} placeholder=${t("import.search")} aria-label=${t("import.search")}
        @input=${(e: Event) => (this.q = (e.target as HTMLInputElement).value)}
        @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { const first = shown.flatMap((g) => g.items)[0]; if (first) this.choose(first); } }}></label>
      <div class="list">${shown.length ? shown.map((g) => html`<section class="grp"><h3>${g.title}</h3><div class="items">${g.items.map((s) => this.item(s))}</div></section>`)
        : html`<p class="none">${t("import.no_match")}</p>`}</div>`;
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
        // Excalidraw drawings become a whiteboard named after the file.
        const q = src.builtin === "excalidraw" ? `?title=${encodeURIComponent(file.name.replace(/\.excalidraw(lib)?$/i, ""))}` : "";
        const res = await fetch(`/api/v1/projects/${this.project}/import/${src.builtin}${q}`, { method: "POST", body: file, headers: { "X-Phoedox": "1" }, credentials: "same-origin" });
        const data = await res.json();
        if (!res.ok) throw new ApiError(res.status, data.code ?? "unknown", data.key ?? "error.unknown", data.params ?? {});
        this.result = data as Result;
        docsVersion.set(docsVersion.get() + 1);
      } else if (src.importer) {
        const buf = new Uint8Array(await file.arrayBuffer());
        let text: string | undefined;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
        } catch {
          text = undefined; // binary
        }
        const max = text === undefined ? 5 : 7;
        if (file.size > max << 20) throw new Error(t("import.too_big", { mb: max }));
        this.file = text !== undefined ? { name: file.name, content: text } : { name: file.name, content: "", base64: toBase64(buf) };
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
        { content: this.file.content, content_base64: this.file.base64, filename: this.file.name, dry_run: dryRun });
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
        ${this.choices()}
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
        ${r.notes?.length ? html`<ul class="hint">${r.notes.map((n) => html`<li>${t(`import.ex.${n.key}` as never, (n.params ?? {}) as never)}</li>`)}</ul>` : ""}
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
