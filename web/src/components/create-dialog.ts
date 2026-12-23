import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, hasFeature, type Doc, type PluginPageInfo, type Project } from "../api";
import { locale, t } from "../i18n";
import { icon, lucideName } from "../icon";
import { docTypeTexts, pluginDocTypes } from "../plugin-docs";
import { currentProject, navigate } from "../state";
import { toast } from "./toasts";
import { base } from "./shared";
import "./store-items";
import "./doc-form";

type Step = "what" | "type" | "folder" | "store" | "form";

/**
 * Creating from the sidebar: "+" on a category asks for a folder or a page;
 * a page then asks for its type with a small preview of each.
 */
/** Media query for the dark variant of a plugin's preview: the theme the app shows, not only the system's. */
function darkMedia() {
  const t = document.documentElement.dataset.theme;
  return t === "dark" ? "all" : t === "light" ? "not all" : "(prefers-color-scheme: dark)";
}

export class PhxCreateDialog extends LitElement {
  static properties = { project: {}, step: { state: true }, category: { state: true }, folderError: { state: true }, pages: { state: true }, formType: { state: true }, formKind: { state: true } };
  static styles = [base, css`
    dialog { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.75); padding: 20px 22px; width: min(640px, calc(100vw - 32px)); background: var(--bg); color: var(--fg);
      opacity: 1; transform: none; transition: opacity var(--dur) var(--ease-out), transform var(--dur) var(--ease-out), overlay var(--dur) allow-discrete, display var(--dur) allow-discrete;
      @starting-style { opacity: 0; transform: scale(.97); } }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    h2 { margin: 0 0 4px; font-size: 18px; }
    .where { color: var(--muted); font-size: 13px; margin: 0 0 14px; }
    .choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
    .choice { display: flex; flex-direction: column; align-items: stretch; gap: 8px; text-align: left; padding: 12px; border-radius: calc(var(--radius) * 1.25);
      border: 1px solid var(--line); background: var(--surface); color: var(--fg); font: inherit; cursor: pointer;
      transition: border-color var(--dur-fast) ease, background-color var(--dur-fast) ease; }
    @media (hover: hover) and (pointer: fine) { .choice:hover { border-color: var(--accent); } }
    .choice:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .choice .name { display: flex; gap: 8px; align-items: center; font-weight: 600; }
    .choice .desc { color: var(--muted); font-size: 13px; line-height: 1.4; }
    /* Miniature previews of each type. */
    .pv { height: 92px; border-radius: calc(var(--radius) * 0.75); background: var(--bg); border: 1px solid var(--line); padding: 9px 10px; display: flex; flex-direction: column; gap: 5px; overflow: hidden; }
    .pv i { display: block; height: 6px; border-radius: calc(var(--radius) * 0.375); background: var(--line); }
    .pv i.h { height: 9px; width: 55%; background: var(--muted); opacity: .55; }
    .pv i.s { width: 70%; } .pv i.xs { width: 40%; }
    .pv .chips { display: flex; gap: 4px; } .pv .chips b { height: 9px; width: 34px; border-radius: calc(var(--radius) * 0.625); background: var(--accent-soft); }
    .pv .chips b.ok { background: color-mix(in srgb, var(--good) 30%, transparent); }
    .pv .sec { font: 600 7px var(--font-body); letter-spacing: .08em; color: var(--muted); text-transform: uppercase; }
    .pv .tbl { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 2px; } .pv .tbl i { height: 7px; border-radius: calc(var(--radius) * 0.125); }
    .pv.flow { flex-direction: row; align-items: center; gap: 4px; }
    .pv.flow b { flex: 1; height: 16px; border-radius: calc(var(--radius) * 0.5); background: var(--surface2); border: 1px solid var(--line); }
    .pv.flow b.ok { background: color-mix(in srgb, var(--good) 20%, var(--surface)); }
    .pv.flow i { width: 8px; height: 2px; background: var(--muted); }
    .pv .card { display: flex; flex-direction: column; gap: 4px; padding: 5px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 0.625); }
    .pv.tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; }
    .pv.tiles b { height: 14px; border-radius: calc(var(--radius) * 0.5); background: var(--surface); border: 1px solid var(--line); border-left: 3px solid var(--good); }
    .pv.tiles b.bad { border-left-color: var(--bad); }
    .pv.er { flex-direction: row; align-items: center; gap: 4px; }
    .pv.er > span { flex: 1; display: flex; flex-direction: column; gap: 3px; padding: 4px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 0.5); }
    .pv.er em { width: 10px; height: 2px; background: var(--muted); }
    .pv.link { align-items: center; justify-content: center; gap: 8px; color: var(--accent); }
    .pv.link i { width: 60%; }
    .pv.board { flex-direction: row; gap: 5px; }
    .pv.app .win { flex: 1; display: flex; flex-direction: column; gap: 4px; padding: 5px; border: 1px solid var(--line); border-top-width: 5px; border-radius: calc(var(--radius) * 0.625); }
    .pv.app b { height: 9px; border-radius: calc(var(--radius) * 0.375); background: var(--surface2); }
    .pv.app b.ok { width: 45%; background: var(--accent); }
    .pv.plan svg { width: 100%; height: 100%; }
    .pv.plan path { fill: var(--surface2); stroke: var(--muted); stroke-width: 1.2; stroke-linejoin: round; }
    .pv.plan circle { fill: var(--accent); }
    .pv.board > span { flex: 1; display: flex; flex-direction: column; gap: 4px; background: var(--surface2); border-radius: calc(var(--radius) * 0.5); padding: 4px; }
    .pv.board i.h { width: 70%; height: 6px; }
    .pv.board b { display: block; height: 12px; border-radius: calc(var(--radius) * 0.375); background: var(--surface); border: 1px solid var(--line); }
    .pv.board b.ok { background: color-mix(in srgb, var(--good) 20%, var(--surface)); }
    .pv.plugin { align-items: center; justify-content: center; color: var(--accent); }
    .pv.shot { padding: 0; }
    .pv.shot picture, .pv.shot img { display: block; width: 100%; height: 100%; object-fit: cover; }
    dialog.wide { width: min(760px, calc(100vw - 32px)); }
    .pv.folder { flex-direction: row; flex-wrap: wrap; align-content: flex-start; gap: 6px; color: var(--muted); }
    form { display: grid; gap: 10px; }
    .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
    @media (prefers-reduced-motion: reduce) { dialog { transition: opacity var(--dur) ease; @starting-style { opacity: 0; transform: none; } } }
  `];
  project = "";
  step: Step = "what";
  category = "";
  folderError = "";
  /** Page templates of the project's plugins (ADR-0098). */
  pages: PluginPageInfo[] = [];
  /** The form of a new document, shown in the dialog (step "form"). */
  formType: Doc["type"] = "markdown";
  formKind = "";

  /** Opens the dialog for a category ("" = no category); "type" asks for a page's type, "folder" for a folder's name. */
  open(category: string, step: Step = "what") {
    this.category = category;
    this.step = step;
    this.folderError = "";
    api<PluginPageInfo[]>("GET", `/projects/${this.project}/plugin-pages`).then((p) => (this.pages = p ?? []), () => (this.pages = []));
    this.updateComplete.then(() => this.renderRoot.querySelector("dialog")!.showModal());
  }

  private close() {
    this.renderRoot.querySelector("dialog")?.close();
  }

  private create(type: Doc["type"] | "entity", kind = "") {
    // Title, folder and template fields are asked here; decisions and entries keep their own page (long forms).
    if (type !== "entity" && type !== "adr") {
      this.formType = type;
      this.formKind = kind;
      this.step = "form";
      return;
    }
    this.close();
    const q = new URLSearchParams();
    if (this.category) q.set("category", this.category);
    if (kind) q.set("kind", kind);
    const qs = q.size ? `?${q}` : "";
    navigate(type === "entity" ? `/p/${this.project}/new-entity` : `/p/${this.project}/new/${type}${qs}`);
  }

  private async folder(e: SubmitEvent) {
    e.preventDefault();
    const name = (new FormData(e.target as HTMLFormElement).get("name") as string).trim().replace(/\//g, "–");
    if (!name) {
      this.folderError = t("create.folder_required");
      return;
    }
    // The folder exists right away, empty until pages go into it.
    const path = this.category ? `${this.category}/${name}` : name;
    try {
      const r = await api<Project>("POST", `/projects/${this.project}/folders`, { path });
      const p = currentProject.get();
      if (p) currentProject.set({ ...p, folders: r.folders ?? [] });
      this.close();
      toast(t("folder.created", { name }));
    } catch (err) {
      this.folderError = err instanceof ApiError ? err.text : t("error.unknown");
    }
  }

  private choice(ico: string, name: string, desc: string, preview: unknown, run: () => void) {
    return html`<button class="choice" @click=${run}>
      ${preview}
      <span class="name">${icon(ico, 16)} ${name}</span>
      <span class="desc">${desc}</span>
    </button>`;
  }

  private body() {
    if (this.step === "form") {
      return html`<phx-doc-form modal .project=${this.project} .type=${this.formType} .kind=${this.formKind} .category=${this.category}
        @cancel=${() => (this.step = "type")} @done=${this.close}></phx-doc-form>`;
    }
    if (this.step === "folder") {
      return html`<h2 id="ct">${t("create.folder_title")}</h2>
        <p class="where">${this.category ? t("create.inside", { category: this.category.replace(/\//g, " › ") }) : t("create.top_level")}</p>
        <form @submit=${this.folder}>
          <label class="field">${t("create.folder_name")}<input name="name" required maxlength="80" autofocus autocomplete="off"></label>
          <p class="muted" style="margin:0;font-size:13px">${t("create.folder_hint")}</p>
          ${this.folderError ? html`<p class="error" role="alert">${this.folderError}</p>` : ""}
          <div class="row"><button type="button" class="ghost" @click=${this.close}>${t("doc.cancel")}</button><button>${icon("FolderPlus", 15)} ${t("create.folder_create")}</button></div>
        </form>`;
    }
    if (this.step === "store") {
      return html`<h2 id="ct">${t("create.app_store")}</h2>
        <p class="where">${t("create.app_store_desc")}</p>
        <phx-store-apps .project=${this.project} .category=${this.category} @done=${this.close}></phx-store-apps>
        <div class="row"><button class="ghost" @click=${() => (this.step = "type")}>${t("create.back")}</button><button class="ghost" @click=${this.close}>${t("doc.cancel")}</button></div>`;
    }
    const where = html`<p class="where">${this.category ? t("create.inside", { category: this.category.replace(/\//g, " › ") }) : t("create.top_level")}</p>`;
    if (this.step === "what") {
      return html`<h2 id="ct">${t("create.title")}</h2>${where}
        <div class="choices">
          ${this.choice("FilePlus", t("create.page"), t("create.page_desc"), html`<span class="pv"><i class="h"></i><i></i><i class="s"></i><i></i><i class="xs"></i></span>`, () => (this.step = "type"))}
          ${this.choice("FolderPlus", t("create.folder"), t("create.folder_desc"), html`<span class="pv folder">${icon("Folder", 22)}${icon("FileText", 22)}${icon("FileText", 22)}</span>`, () => (this.step = "folder"))}
        </div>
        <div class="row"><button class="ghost" @click=${this.close}>${t("doc.cancel")}</button></div>`;
    }
    return html`<h2 id="ct">${t("create.type_title")}</h2>${where}
      <div class="choices">
        ${this.choice("FileText", t("doc.type.markdown"), t("create.markdown_desc"),
          html`<span class="pv"><i class="h"></i><i></i><i class="s"></i><span class="tbl"><i></i><i></i><i></i><i></i><i></i><i></i></span><i class="xs"></i></span>`, () => this.create("markdown"))}
        ${!hasFeature(currentProject.get(), "decisions") ? "" : this.choice("Scale", t("doc.type.adr"), t("create.adr_desc"),
          html`<span class="pv"><i class="h"></i><span class="chips"><b></b><b class="ok"></b></span><span class="sec">${t("adr.context")}</span><i class="s"></i><span class="sec">${t("adr.decision")}</span><i></i></span>`, () => this.create("adr"))}
        ${this.choice("SquareKanban", t("doc.type.board"), t("create.board_desc"),
          html`<span class="pv board"><span><i class="h"></i><b></b><b></b><b></b></span><span><i class="h"></i><b></b><b></b></span><span><i class="h"></i><b class="ok"></b></span></span>`, () => this.create("board"))}
        ${this.choice("Presentation", t("doc.type.whiteboard"), t("create.whiteboard_desc"),
          html`<span class="pv plan"><svg viewBox="0 0 60 40" aria-hidden="true"><rect x="4" y="6" width="18" height="12" rx="2"/><ellipse cx="46" cy="12" rx="10" ry="7"/><path d="M22 12h13M41 30l-6-8"/><rect x="28" y="26" width="16" height="10" rx="1"/></svg></span>`, () => this.create("whiteboard"))}
        ${this.choice("CalendarDays", t("doc.type.calendar"), t("create.calendar_desc"),
          html`<span class="pv tiles"><b></b><b class="ok"></b><b></b><b></b><b class="bad"></b><b></b><b></b><b class="ok"></b></span>`, () => this.create("calendar"))}
        ${this.choice("AppWindow", t("doc.type.app"), t("create.app_desc"),
          html`<span class="pv app"><span class="win"><i class="h"></i><b></b><b class="ok"></b></span></span>`, () => this.create("app"))}
        ${this.choice("GalleryHorizontal", t("create.appkind.slides"), t("create.appkind.slides_desc"),
          html`<span class="pv app"><span class="win"><i class="h"></i><b></b></span></span>`, () => this.create("app", "slides"))}
        ${this.choice("LayoutDashboard", t("create.appkind.dashboard"), t("create.appkind.dashboard_desc"),
          html`<span class="pv tiles"><b class="ok"></b><b class="ok"></b><b class="bad"></b><b class="ok"></b></span>`, () => this.create("app", "dashboard"))}
        ${this.choice("Sheet", t("create.appkind.sheet"), t("create.appkind.sheet_desc"),
          html`<span class="pv board"><span><b></b><b></b><b></b></span><span><b></b><b></b><b></b></span><span><b></b><b></b><b class="ok"></b></span></span>`, () => this.create("app", "sheet"))}
        ${this.choice("Palette", t("create.appkind.design"), t("create.appkind.design_desc"),
          html`<span class="pv tiles"><b class="ok"></b><b></b><b class="bad"></b><b></b></span>`, () => this.create("app", "design"))}
        ${this.choice("Store", t("create.app_store"), t("create.app_store_desc"),
          html`<span class="pv app"><span class="win"><i class="h"></i><b></b><b class="ok"></b></span></span>`, () => (this.step = "store"))}
        ${this.choice("Link", t("doc.type.link"), t("create.link_desc"),
          html`<span class="pv link">${icon("ExternalLink", 22)}<i></i></span>`, () => this.create("link"))}
        ${this.choice("Workflow", t("create.kind.process"), t("create.kind.process_desc"),
          html`<span class="pv flow"><b></b><i></i><b></b><i></i><b class="ok"></b></span>`, () => this.create("markdown", "process"))}
        ${this.choice("Box", t("create.kind.component"), t("create.kind.component_desc"),
          html`<span class="pv"><span class="card"><i class="h"></i><i></i><i class="s"></i></span><i></i><i class="xs"></i></span>`, () => this.create("markdown", "component"))}
        ${this.choice("Activity", t("create.kind.dashboard"), t("create.kind.dashboard_desc"),
          html`<span class="pv tiles"><b class="ok"></b><b class="ok"></b><b class="bad"></b><b class="ok"></b></span>`, () => this.create("markdown", "dashboard"))}
        ${this.choice("Database", t("create.kind.dbmodel"), t("create.kind.dbmodel_desc"),
          html`<span class="pv er"><span><i class="h"></i><i></i><i></i></span><em></em><span><i class="h"></i><i></i></span></span>`, () => this.create("markdown", "dbmodel"))}
        ${[...pluginDocTypes.get().values()].map((dt) => {
          const tx = docTypeTexts(dt);
          return this.choice(lucideName(dt.icon ?? "puzzle"), tx.label, tx.description, html`<span class="pv plugin">${icon(lucideName(dt.icon ?? "puzzle"), 30)}</span>`, () => this.create(dt.type));
        })}
        ${this.pages.map((pg) => {
          const tx = pg.i18n?.[locale()] ?? {};
          return this.choice(lucideName(pg.icon ?? "puzzle"), tx.label || pg.label, tx.description || pg.description || "",
            pg.preview ? html`<span class="pv shot"><picture>${pg.previewDark ? html`<source srcset=${pg.previewDark} media=${darkMedia()}>` : ""}<img src=${pg.preview} alt="" loading="lazy"></picture></span>`
              : html`<span class="pv plugin">${icon(lucideName(pg.icon ?? "puzzle"), 30)}</span>`, () => this.create("markdown", `plugin:${pg.plugin}:${pg.id}`));
        })}
      </div>
      <div class="row"><button class="ghost" @click=${this.close}>${t("doc.cancel")}</button></div>`;
  }

  render() {
    return html`<dialog class=${this.step === "form" ? "wide" : ""} aria-labelledby=${this.step === "form" ? nothing : "ct"} aria-label=${this.step === "form" ? t("create.title") : nothing} @close=${() => (this.step = "what")}>${this.body()}</dialog>`;
  }
}
customElements.define("phx-create-dialog", PhxCreateDialog);
