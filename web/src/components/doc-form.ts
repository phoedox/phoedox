import "./folder-pick";
import { docTypeTexts, pluginDocType } from "../plugin-docs";
import { LitElement, css, html } from "lit";
import { ApiError, api, decisionStatuses, type Decision, type DecisionOption, type Doc, type DraftInfo, type PluginPageInfo } from "../api";
import { icon } from "../icon";
import { locale, t } from "../i18n";
import { kindName, loadModel } from "../model";
import { docsVersion, navigate } from "../state";
import { base } from "./shared";
import { toast } from "./toasts";
import { isStaleBuild, reloadOnce } from "../stale-build";

type DocResult = { applied: boolean; document?: Doc };

/** Create (type set) or edit (docSlug set) a markdown page, decision or link. */

/** Built-in app kinds (resources/apps on the server). */
const APP_KINDS = ["slides", "dashboard", "sheet", "design"];
export class PhxDocForm extends LitElement {
  static properties = { project: {}, docSlug: {}, type: {}, kind: {}, category: {}, modal: { type: Boolean }, plugPage: { state: true }, plugEntities: { state: true }, doc: { state: true }, decisions: { state: true }, options: { state: true }, select: { state: true }, error: { state: true }, busy: { state: true }, live: { state: true } };
  static styles = [base, css`
    form { display: grid; gap: 12px; max-width: 820px; }
    h1.modal { font-size: 18px; margin: 0; }
    .row.end { justify-content: flex-end; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    textarea.big { min-height: 380px; }
    @media (max-width: 700px) { .two { grid-template-columns: 1fr; } }
      label.check { display: flex; gap: 8px; align-items: center; font-size: 14px; }
    label.check input { width: auto; margin: 0; }
    fieldset.opts { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); padding: 10px 12px 12px; display: grid; gap: 10px; margin: 0; }
    fieldset.opts legend { padding: 0 4px; font-weight: 600; font-size: 14px; }
    .opt { display: grid; gap: 6px; padding: 10px; border-radius: var(--radius); background: var(--surface2); }
    .opt .head { display: flex; gap: 8px; align-items: center; }
    .opt .head input { flex: 1; }
    .opt textarea { min-height: 70px; }
    p.hint { margin: 0; font-size: 13px; }
    label.field .hint { font-size: 12.5px; color: var(--muted); font-weight: 400; }
`];
  project = "";
  docSlug = "";
  type: Doc["type"] = "markdown";
  /** Page kind or plugin template (plugin:<id>:<page>); default from ?kind=. */
  kind?: string;
  /** Folder of a new document; default from ?category=. */
  category?: string;
  /** Inside the create dialog: no page heading, Cancel fires "cancel", success fires "done". */
  modal = false;
  doc?: Doc;
  /** Other decisions of the project, offered as "supersedes" targets. */
  decisions: Decision[] = [];
  /** Options of a proposed decision (ADR-0062). */
  options: DecisionOption[] = [];
  /** How many options can be picked: "" (one) or "many". */
  select = "";
  /** Markdown pages are edited live; the editor module is loaded on demand. */
  live = false;
  error = "";
  busy = false;
  private loaded = "";
  /** A plugin's page template (kind plugin:<id>:<page>, ADR-0098) and the entries it may ask for. */
  plugPage?: PluginPageInfo;
  plugEntities: Record<string, { slug: string; name: string }[]> = {};
  private plugKindNames: Record<string, string> = {};

  async willUpdate() {
    const key = `${this.project}/${this.docSlug}/${this.type}/${this.pageKind}`;
    if (this.loaded === key) return;
    this.loaded = key;
    if (this.docSlug) {
      try {
        this.doc = await api<Doc>("GET", `/projects/${this.project}/documents/${this.docSlug}`);
        this.type = this.doc.type;
        this.options = (this.doc.content?.options ?? []).map((o: DecisionOption) => ({ ...o }));
        this.select = this.doc.content?.select ?? "";
        this.loaded = `${this.project}/${this.docSlug}/${this.type}/${this.pageKind}`;
      } catch (e) {
        this.error = e instanceof ApiError ? e.text : t("error.unknown");
        return;
      }
    }
    const kind = this.pageKind;
    this.plugPage = undefined;
    if (this.type === "markdown" && !this.doc && kind.startsWith("plugin:")) {
      const [, plugin, id] = kind.split(":");
      const pages = await api<PluginPageInfo[]>("GET", `/projects/${this.project}/plugin-pages`).catch(() => [] as PluginPageInfo[]);
      this.plugPage = pages.find((p) => p.plugin === plugin && p.id === id);
      const ents: Record<string, { slug: string; name: string }[]> = {};
      for (const k of this.plugPage?.kinds ?? []) {
        ents[k] = (await api<{ slug: string; name: string }[]>("GET", `/projects/${this.project}/entities?kind=${encodeURIComponent(k)}`).catch(() => [])) ?? [];
        ents[k].sort((a, b) => a.name.localeCompare(b.name));
      }
      const model = this.plugPage?.kinds?.length ? await loadModel(this.project).catch(() => undefined) : undefined;
      this.plugKindNames = Object.fromEntries((this.plugPage?.kinds ?? []).map((k) => [k, kindName(model?.kinds.find((x) => x.id === k), k)]));
      this.plugEntities = ents;
    }
    if (this.type === "adr") {
      this.decisions = await api<Decision[]>("GET", `/projects/${this.project}/decisions`).catch(() => []);
    }
    if (this.type === "markdown" && this.doc) {
      try {
        await import("./live-editor");
        this.live = true;
      } catch (e) {
        // After an update the old tab asks for editor files that no longer exist.
        // The page is saved, so loading the new version loses nothing.
        if (isStaleBuild(e) && reloadOnce(`editor:${this.doc.id}`)) return;
        this.error = isStaleBuild(e) ? t("app.updated") : t("error.unknown");
      }
    }
  }

  private async submit(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const s = (k: string) => String(f.get(k) ?? "");
    const body: Record<string, unknown> = { title: s("title"), category: s("category") };
    if (this.type === "markdown") {
      // Page kinds (process, component, dashboard, database model) start from a template.
      const kind = this.pageKind;
      body.markdown = ["process", "component", "dashboard", "dbmodel"].includes(kind) ? t(`pagetpl.${kind}` as any) : "";
      if (this.plugPage) body.markdown = this.plugPage.template.replace(/\{\{entity:([^}]*)\}\}/g, (_, k: string) => s(`entity_${k}`));
    }
    if (this.type === "link") body.link = { url: s("url"), description: s("description") };
    if (this.type === "whiteboard" && !this.doc) body.whiteboard = { elements: [] };
    if (this.type === "calendar" && !this.doc) body.calendar = { view: "month" };
    if (this.type === "app" && !this.doc) {
      // Built-in kinds (slides, dashboard, sheet, design) are made by the server.
      const kind = this.pageKind;
      body.app = APP_KINDS.includes(kind) ? { files: {}, level: 0, starter: kind } : (await import("./apps")).starterApp();
    }
    if (this.type === "board") {
      body.board = this.doc
        ? { ...(this.doc.content ?? {}), description: s("description") }
        : { description: s("description"), columns: [
          { id: "todo", name: t("board.col_todo") }, { id: "doing", name: t("board.col_doing") }, { id: "done", name: t("board.col_done"), done: true }] };
    }
    if (this.type === "adr") body.extRef = s("extRef").trim();
    if (this.type === "adr") body.adr = { status: s("status"), date: s("date"), context: s("context"), decision: s("decision"), consequences: s("consequences"), alternatives: s("alternatives"), supersedes: s("supersedes"),
      supersedesPartly: !!s("supersedes") && s("partly") === "1", supersedesScope: s("partly") === "1" ? s("scope") : "",
      options: this.options.filter((o) => o.title.trim() || (o.description ?? "").trim()), select: this.select };
    this.busy = true;
    this.error = "";
    try {
      let res: DocResult;
      if (this.doc) {
        res = await api<DocResult>("PATCH", `/projects/${this.project}/documents/${this.doc.slug}`, { ...body, expectVersion: this.doc.version });
      } else {
        res = await api<DocResult>("POST", `/projects/${this.project}/documents`, { ...body, type: this.type });
      }
      this.dispatchEvent(new CustomEvent("done", { bubbles: true, composed: true }));
      if (this.type === "app" && !this.doc) {
        // New apps continue in the app editor.
        docsVersion.set(docsVersion.get() + 1);
        navigate(`/p/${this.project}/d/${res.document?.slug ?? res.document?.id ?? ""}/app-edit`);
        return;
      }
      if (this.type === "markdown" && !this.doc && !this.plugPage) {
        // New pages continue in the live editor; pages from a plugin template show their result.
        docsVersion.set(docsVersion.get() + 1);
        navigate(`/p/${this.project}/d/${res.document?.id ?? ""}/edit`);
        return;
      }
      toast(t("doc.saved"));
      const target = this.type === "adr" ? s("supersedes") : "";
      if (target && target !== (this.doc?.content?.supersedes ?? "")) {
        toast(t(s("partly") === "1" ? "adr.marked_partly" : "adr.marked_superseded", { ref: this.decisions.find((d) => d.slug === target)?.ref ?? target }));
      }
      docsVersion.set(docsVersion.get() + 1);
      navigate(`/p/${this.project}/d/${res.document?.id ?? ""}`);
    } catch (err) {
      this.error = err instanceof ApiError ? err.text : t("error.unknown");
    } finally {
      this.busy = false;
    }
  }

  /** The page kind: the property, else ?kind= of the address. */
  private get pageKind() {
    return this.kind ?? new URLSearchParams(location.search).get("kind") ?? "";
  }

  private supersedesField(d: Doc | undefined, current: string, partly: boolean, scope: string) {
    const options = this.decisions.filter((o) => o.slug !== d?.slug);
    const known = !current || options.some((o) => o.slug === current);
    return html`<label class="field">${t("adr.supersedes")}
        <select name="supersedes">
          <option value="" ?selected=${!current}>${t("adr.supersedes_none")}</option>
          ${known ? "" : html`<option value=${current} selected>${current}</option>`}
          ${options.map((o) => html`<option value=${o.slug} ?selected=${o.slug === current}>${o.ref} · ${o.title}</option>`)}
        </select>
      </label>
      <label class="check"><input type="checkbox" name="partly" value="1" ?checked=${partly}> ${t("adr.supersedes_partly")}</label>
      <label class="field">${t("adr.supersedes_scope")}<input name="scope" .value=${scope} placeholder=${t("adr.supersedes_scope_ph")}></label>
      <p class="muted" style="margin:-4px 0 0;font-size:13px">${t("adr.supersedes_hint")}</p>`;
  }

  private setOption(i: number, patch: Partial<DecisionOption>) {
    this.options = this.options.map((o, j) => (j === i ? { ...o, ...patch } : o));
  }

  /** Options people choose from while the decision is proposed. */
  private optionsField() {
    return html`<fieldset class="opts">
      <legend>${t("adr.options")}</legend>
      <p class="muted hint">${t("adr.options_hint")}</p>
      ${this.options.length ? html`<label class="field">${t("adr.select")}<select .value=${this.select} @change=${(e: Event) => (this.select = (e.target as HTMLSelectElement).value)}>
        <option value="" ?selected=${this.select !== "many"}>${t("adr.select_one")}</option>
        <option value="many" ?selected=${this.select === "many"}>${t("adr.select_many")}</option>
      </select></label>` : ""}
      ${this.options.map((o, i) => html`<div class="opt">
        <div class="head">
          <input aria-label=${t("adr.option_title", { n: i + 1 })} placeholder=${t("adr.option_title", { n: i + 1 })} .value=${o.title} maxlength="200"
            @input=${(e: Event) => this.setOption(i, { title: (e.target as HTMLInputElement).value })}>
          <button type="button" class="ghost icon" title=${t("adr.option_remove")} aria-label=${t("adr.option_remove")}
            @click=${() => (this.options = this.options.filter((_, j) => j !== i))}>${icon("Trash2", 14)}</button>
        </div>
        <textarea aria-label=${t("adr.option_description")} placeholder=${t("adr.option_description")} .value=${o.description ?? ""}
          @input=${(e: Event) => this.setOption(i, { description: (e.target as HTMLTextAreaElement).value })}></textarea>
      </div>`)}
      <div><button type="button" class="ghost" ?disabled=${this.options.length >= 12} @click=${() => (this.options = [...this.options, { title: "", description: "" }])}>${icon("Plus", 14)} ${t("adr.option_add")}</button></div>
    </fieldset>`;
  }

  render() {
    if (this.live) return html`<phx-live-editor .project=${this.project} .docSlug=${this.docSlug}></phx-live-editor>`;
    // Markdown pages have no form of their own: wait for the editor instead of showing title fields alone.
    if (this.doc?.type === "markdown") {
      return this.error ? html`<p class="error" role="alert">${this.error}</p><button @click=${() => location.reload()}>${t("app.reload")}</button>`
        : html`<p class="muted">${t("app.loading")}</p>`;
    }
    if (this.docSlug && !this.doc && !this.error) return html`<p class="muted">${t("app.loading")}</p>`;
    const d = this.doc;
    const c = d?.content ?? {};
    const cancel = d ? `/p/${this.project}/d/${d.id}` : `/p/${this.project}`;
    const folder = d?.category ?? this.category ?? new URLSearchParams(location.search).get("category") ?? (this.type === "adr" ? "Entscheidungen" : "");
    return html`<form class=${this.modal ? "" : "enter"} @submit=${this.submit}>
      <h1 id="dfh" class=${this.modal ? "modal" : ""}>${d ? d.title : this.plugPage ? this.plugPage.i18n?.[locale()]?.label || this.plugPage.label : pluginDocType(this.type) ? docTypeTexts(pluginDocType(this.type)!).label : t(`doc.type.${this.type}` as any)}</h1>
      <div class="two">
        <label class="field">${t("doc.title")}<input name="title" .value=${d?.title ?? ""} required ?autofocus=${this.modal} /></label>
        <phx-folder-pick .value=${folder}></phx-folder-pick>
      </div>
      ${this.plugPage ? html`${this.plugPage.description ? html`<p class="hint muted">${this.plugPage.i18n?.[locale()]?.description || this.plugPage.description}</p>` : ""}
        ${(this.plugPage.kinds ?? []).map((k) => html`<label class="field">${(this.plugKindNames[k] ?? k)}
          <select name=${`entity_${k}`} required>
            <option value="">${t("doc.plugin_pick", { kind: (this.plugKindNames[k] ?? k) })}</option>
            ${(this.plugEntities[k] ?? []).map((e) => html`<option value=${e.slug}>${e.name}</option>`)}
          </select>
          ${(this.plugEntities[k] ?? []).length ? "" : html`<span class="hint">${t("doc.plugin_none", { kind: (this.plugKindNames[k] ?? k) })}</span>`}</label>`)}` : ""}

      ${this.type === "board" ? html`
        <label class="field">${t("board.description")}<textarea name="description" .value=${c.description ?? ""}></textarea></label>` : ""}
      ${this.type === "link" ? html`
        <label class="field">${t("link.url")}<input name="url" type="url" .value=${c.url ?? ""} required placeholder="https://" /></label>
        <label class="field">${t("link.description")}<textarea name="description" .value=${c.description ?? ""}></textarea></label>` : ""}
      ${this.type === "adr" ? html`
        <div class="two">
          <label class="field">${t("adr.status")}<select name="status">${decisionStatuses.map((st) => html`<option value=${st} ?selected=${(c.status ?? "proposed") === st}>${t(`adr.status.${st}`)}</option>`)}</select></label>
          <label class="field">${t("adr.date")}<input name="date" type="date" .value=${c.date ?? new Date().toISOString().slice(0, 10)} /></label>
        </div>
        <label class="field">${t("doc.ext_ref")}<input name="extRef" .value=${d?.extRef ?? ""} maxlength="40" placeholder="D-640" autocomplete="off" spellcheck="false" />
          <span class="hint">${t("doc.ext_ref_help")}</span></label>
        <label class="field">${t("adr.context")}<textarea name="context" .value=${c.context ?? ""}></textarea></label>
        ${this.optionsField()}
        <label class="field">${t("adr.decision")}<textarea name="decision" .value=${c.decision ?? ""}></textarea></label>
        <label class="field">${t("adr.consequences")}<textarea name="consequences" .value=${c.consequences ?? ""}></textarea></label>
        <label class="field">${t("adr.alternatives")}<textarea name="alternatives" .value=${c.alternatives ?? ""}></textarea></label>
        ${this.supersedesField(d, c.supersedes ?? "", !!c.supersedesPartly, c.supersedesScope ?? "")}` : ""}
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : ""}
      <div class=${this.modal ? "row end" : "row"}>
        ${this.modal ? html`<button type="button" class="ghost" @click=${() => this.dispatchEvent(new CustomEvent("cancel", { bubbles: true, composed: true }))}>${t("create.back")}</button>` : ""}
        <button type="submit" ?disabled=${this.busy}>${d ? t("doc.save") : t("doc.create")}</button>
        ${this.modal ? "" : html`<a class="btn ghost" href=${cancel}>${t("doc.cancel")}</a>`}
      </div>
    </form>`;
  }
}
customElements.define("phx-doc-form", PhxDocForm);
