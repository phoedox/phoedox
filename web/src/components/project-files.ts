import { onProjectChange } from "../project-live";
import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, type Doc } from "../api";
import { convertible, dropsFiles, fileIcon, fileURL, formatSize, previewURL, uploadFile, type FileInfo, type Storage } from "../files";
import { formatDate, locale, t } from "../i18n";
import { icon } from "../icon";
import { currentProject } from "../state";
import type { PhxFilePreview } from "./file-preview";
import { base } from "./shared";
import "./file-preview";
import type { PhxFileConvert } from "./file-convert";
import "./file-convert";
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
type Menu = { f: FileInfo; x: number; y: number; opener: HTMLElement };
type Target = { slug: string; title: string };

/** All files of a project with search, previews, storage use and uploads of project files. */
export class PhxProjectFiles extends Watched(LitElement) {
  static properties = {
    project: {}, files: { state: true }, storage: { state: true }, query: { state: true }, pending: { state: true }, over: { state: true },
    menu: { state: true }, renaming: { state: true }, moving: { state: true }, pages: { state: true }, entries: { state: true }, moveTo: { state: true },
  };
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
    .ctx { position: fixed; z-index: 50; min-width: 220px; max-width: 280px; display: flex; flex-direction: column; gap: 1px; padding: 4px;
      background: var(--bg); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); box-shadow: 0 8px 24px color-mix(in srgb, var(--shade) 14%, transparent);
      transform-origin: top left; transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
      @starting-style { opacity: 0; transform: scale(.97); } }
    .ctx button { justify-content: flex-start; gap: 8px; background: none; border: 0; color: var(--fg); font-weight: 400; padding: 6px 8px; border-radius: calc(var(--radius) * 0.75); text-align: left; }
    .ctx button:hover, .ctx button:focus-visible { background: var(--surface2); outline: none; }
    .ctx button.danger { color: var(--bad); }
    .ctx hr { border: 0; border-top: 1px solid var(--line); margin: 3px 4px; }
    @media (prefers-reduced-motion: reduce) { .ctx { transition: opacity var(--dur-fast) ease; @starting-style { transform: none; } } }
    dialog.small { border: 1px solid var(--line); border-radius: var(--radius-card, 12px); background: var(--surface); color: var(--fg); padding: 20px; width: min(440px, calc(100vw - 32px)); }
    dialog.small:focus { outline: none; }
    dialog.small::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    dialog.small h2 { margin: 0 0 12px; font-size: 18px; }
    dialog.small .opts { display: grid; gap: 8px; margin-bottom: 14px; }
    dialog.small .opts label { display: flex; gap: 8px; align-items: center; }
    dialog.small .opts input[type=radio] { width: auto; margin: 0; }
    dialog.small .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; }
  `];
  project = "";
  files?: FileInfo[];
  storage?: Storage;
  query = "";
  pending: Pending[] = [];
  over = false;
  /** The right-click menu of a file. */
  menu?: Menu;
  renaming?: FileInfo;
  moving?: FileInfo;
  pages: Target[] = [];
  entries: Target[] = [];
  /** Where the move dialog attaches the file: "" (project file), "d:<slug>" or "e:<slug>". */
  moveTo = "";
  private loaded = "";

  private unlive?: () => void;

  connectedCallback() {
    super.connectedCallback();
    this.unlive = onProjectChange(/^file\./, () => void this.load());
    addEventListener("pointerdown", this.menuOutside, true);
    addEventListener("resize", this.menuDismiss);
    addEventListener("blur", this.menuDismiss);
    addEventListener("scroll", this.menuDismiss, true);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unlive?.();
    removeEventListener("pointerdown", this.menuOutside, true);
    removeEventListener("resize", this.menuDismiss);
    removeEventListener("blur", this.menuDismiss);
    removeEventListener("scroll", this.menuDismiss, true);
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
    // Not while a dialog is open or a picture is dragged within the page.
    if (!this.canEdit || !dropsFiles(e)) {
      this.over = false;
      return;
    }
    e.preventDefault();
    this.over = true;
  }

  private onDragLeave(e: DragEvent) {
    if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) this.over = false;
  }

  private onDrop(e: DragEvent) {
    this.over = false;
    if (!this.canEdit || !dropsFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer?.files.length) void this.upload(e.dataTransfer.files);
  }

  // --- right-click menu ----------------------------------------------------------

  private menuOutside = (e: Event) => {
    if (this.menu && !e.composedPath().some((n) => n instanceof HTMLElement && n.classList.contains("ctx"))) this.menu = undefined;
  };
  private menuDismiss = () => (this.menu = undefined);

  /** Right-click (or the context-menu key / Shift+F10) on a file. */
  private openMenu(e: MouseEvent | KeyboardEvent, f: FileInfo) {
    if (e instanceof KeyboardEvent && !(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    let x: number, y: number;
    if (e instanceof MouseEvent && (e.clientX || e.clientY)) {
      x = e.clientX;
      y = e.clientY;
    } else {
      const r = el.getBoundingClientRect();
      x = r.left + 16;
      y = r.top + 40;
    }
    this.menu = { f, x, y, opener: el };
    void this.updateComplete.then(() => {
      const m = this.renderRoot.querySelector<HTMLElement>(".ctx");
      if (!m) return;
      const r = m.getBoundingClientRect();
      if (r.right > innerWidth - 8) m.style.left = `${Math.max(8, innerWidth - r.width - 8)}px`;
      if (r.bottom > innerHeight - 8) m.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`;
      m.querySelector<HTMLElement>("button")?.focus();
    });
  }

  private closeMenu(restoreFocus = false) {
    const opener = this.menu?.opener;
    this.menu = undefined;
    if (restoreFocus) opener?.focus();
  }

  private onMenuKey(e: KeyboardEvent) {
    const items = [...this.renderRoot.querySelectorAll<HTMLElement>(".ctx button")];
    const i = items.indexOf((this.renderRoot as ShadowRoot).activeElement as HTMLElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      this.closeMenu(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    }
  }

  private act(fn: () => void) {
    this.closeMenu();
    fn();
  }

  private download(f: FileInfo) {
    const a = document.createElement("a");
    a.href = fileURL(f, true);
    a.download = f.name;
    a.click();
  }

  private async copyLink(f: FileInfo) {
    try {
      await navigator.clipboard.writeText(new URL(fileURL(f), location.origin).href);
      toast(t("files.link_copied"), "ok");
    } catch {
      toast(t("error.unknown"), "error");
    }
  }

  /** Moves the file to the trash, with an undo in the toast. */
  private async trash(f: FileInfo) {
    try {
      await api("DELETE", `/projects/${this.project}/files/${f.id}`);
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
      return;
    }
    await this.load();
    toast(t("files.trashed", { name: f.name }), "ok", {
      label: t("doc.undo"),
      run: async () => {
        await api("POST", `/projects/${this.project}/trash/${f.id}/restore`).catch(() => {});
        await this.load();
      },
    });
  }

  private openRename(f: FileInfo) {
    this.renaming = f;
    void this.updateComplete.then(() => {
      const d = this.renderRoot.querySelector<HTMLDialogElement>("dialog.rename");
      d?.showModal();
      const i = d?.querySelector<HTMLInputElement>("input");
      if (i) {
        i.value = f.name;
        const dot = f.name.lastIndexOf(".");
        i.setSelectionRange(0, dot > 0 ? dot : f.name.length);
      }
    });
  }

  private async rename(e: SubmitEvent) {
    e.preventDefault();
    const f = this.renaming;
    const name = String(new FormData(e.target as HTMLFormElement).get("name") ?? "").trim();
    if (!f || !name) return;
    try {
      await api("PATCH", `/projects/${this.project}/files/${f.id}`, { name });
      this.renderRoot.querySelector<HTMLDialogElement>("dialog.rename")?.close();
      await this.load();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  }

  private async openMove(f: FileInfo) {
    this.moving = f;
    this.moveTo = "";
    const [docs, ents] = await Promise.all([
      api<Doc[]>("GET", `/projects/${this.project}/documents`).catch(() => [] as Doc[]),
      api<{ slug: string; name: string }[]>("GET", `/projects/${this.project}/entities`).catch(() => []),
    ]);
    this.pages = (docs ?? []).filter((d) => d.type !== "variants").map((d) => ({ slug: d.slug, title: d.title })).sort((a, b) => a.title.localeCompare(b.title));
    this.entries = (ents ?? []).map((x) => ({ slug: x.slug, title: x.name })).sort((a, b) => a.title.localeCompare(b.title));
    const page = docs.find((d) => d.id === f.documentId);
    this.moveTo = page ? `d:${page.slug}` : "";
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLDialogElement>("dialog.move")?.showModal();
  }

  private async move(e: SubmitEvent) {
    e.preventDefault();
    const f = this.moving;
    if (!f) return;
    const [kind, slug] = this.moveTo ? [this.moveTo.slice(0, 1), this.moveTo.slice(2)] : ["", ""];
    try {
      await api("POST", `/projects/${this.project}/files/${f.id}/move`, kind === "d" ? { document: slug } : kind === "e" ? { entity: slug } : {});
      this.renderRoot.querySelector<HTMLDialogElement>("dialog.move")?.close();
      toast(t("files.moved"), "ok");
      await this.load();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  }

  private menuView(m: Menu) {
    const f = m.f;
    const canEdit = this.canEdit;
    return html`<div class="ctx" role="menu" aria-label=${f.name} style="left:${m.x}px;top:${m.y}px" @keydown=${this.onMenuKey}>
      <button role="menuitem" @click=${() => this.act(() => this.open(f))}>${icon("Eye", 15)} ${t("files.view")}</button>
      <button role="menuitem" @click=${() => this.act(() => window.open(fileURL(f), "_blank", "noopener"))}>${icon("ExternalLink", 15)} ${t("files.open_tab")}</button>
      <button role="menuitem" @click=${() => this.act(() => this.download(f))}>${icon("Download", 15)} ${t("files.download")}</button>
      ${convertible(f) ? html`<button role="menuitem" @click=${() => this.act(() => this.renderRoot.querySelector<PhxFileConvert>("phx-file-convert")!.open(f))}>${icon("ImageDown", 15)} ${t("convert.menu")}</button>` : nothing}
      <button role="menuitem" @click=${() => this.act(() => void this.copyLink(f))}>${icon("Link", 15)} ${t("ctx.copy_link")}</button>
      ${canEdit ? html`<hr>
        <button role="menuitem" @click=${() => this.act(() => this.openRename(f))}>${icon("Pencil", 15)} ${t("files.rename")}</button>
        <button role="menuitem" @click=${() => this.act(() => void this.openMove(f))}>${icon("FolderInput", 15)} ${t("files.move")}</button>
        <hr>
        <button role="menuitem" class="danger" @click=${() => this.act(() => void this.trash(f))}>${icon("Trash2", 15)} ${t("files.delete")}</button>` : nothing}
    </div>`;
  }

  private dialogs() {
    return html`<dialog class="small rename" aria-labelledby="rn" @close=${() => (this.renaming = undefined)}>
        <form @submit=${this.rename}><h2 id="rn">${t("files.rename")}</h2>
          <input name="name" required maxlength="255" aria-label=${t("files.name")}>
          <div class="row"><button type="button" class="ghost" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("dialog.rename")?.close()}>${t("doc.cancel")}</button>
            <button type="submit">${t("doc.save")}</button></div></form>
      </dialog>
      <dialog class="small move" aria-labelledby="mv" @close=${() => (this.moving = undefined)}>
        <form @submit=${this.move}><h2 id="mv">${t("files.move_title", { name: this.moving?.name ?? "" })}</h2>
          <div class="opts">
            <label><input type="radio" name="to" .checked=${this.moveTo === ""} @change=${() => (this.moveTo = "")}> ${t("files.move_none")}</label>
            <label><input type="radio" name="to" .checked=${this.moveTo.startsWith("d:")} ?disabled=${!this.pages.length}
              @change=${() => (this.moveTo = `d:${this.pages[0]?.slug ?? ""}`)}> ${t("files.move_page")}</label>
            ${this.moveTo.startsWith("d:") ? html`<select aria-label=${t("files.move_page")} @change=${(e: Event) => (this.moveTo = `d:${(e.target as HTMLSelectElement).value}`)}>
              ${this.pages.map((p) => html`<option value=${p.slug} ?selected=${this.moveTo === `d:${p.slug}`}>${p.title}</option>`)}</select>` : nothing}
            <label><input type="radio" name="to" .checked=${this.moveTo.startsWith("e:")} ?disabled=${!this.entries.length}
              @change=${() => (this.moveTo = `e:${this.entries[0]?.slug ?? ""}`)}> ${t("files.move_entry")}</label>
            ${this.moveTo.startsWith("e:") ? html`<select aria-label=${t("files.move_entry")} @change=${(e: Event) => (this.moveTo = `e:${(e.target as HTMLSelectElement).value}`)}>
              ${this.entries.map((p) => html`<option value=${p.slug} ?selected=${this.moveTo === `e:${p.slug}`}>${p.title}</option>`)}</select>` : nothing}
          </div>
          <div class="row"><button type="button" class="ghost" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("dialog.move")?.close()}>${t("doc.cancel")}</button>
            <button type="submit">${t("files.move")}</button></div></form>
      </dialog>
      <phx-file-convert></phx-file-convert>`;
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
      ${shown.length ? html`<div class="grid">${shown.map((f) => html`<button class="tile" @click=${() => this.open(f)} aria-label=${t("files.open", { name: f.name })}
        aria-haspopup="menu" @contextmenu=${(e: MouseEvent) => this.openMenu(e, f)} @keydown=${(e: KeyboardEvent) => this.openMenu(e, f)}>
        <span class="pv">${f.hasPreview ? html`<img src=${previewURL(f)} alt="" loading="lazy">` : icon(fileIcon(f.mime), 28)}</span>
        <span class="cap"><b>${f.name}</b><span>${formatSize(f.size, locale())} · ${formatDate(f.createdAt)}</span></span>
      </button>`)}</div>` : html`<p class="muted">${t(q ? "files.no_match" : canEdit ? "files.empty_upload" : "files.empty")}</p>`}
      <phx-file-preview .project=${this.project} .editable=${canEdit} @changed=${() => this.load()}></phx-file-preview>
      ${this.menu ? this.menuView(this.menu) : nothing}
      ${this.dialogs()}
    </div>`;
  }
}
customElements.define("phx-project-files", PhxProjectFiles);
