import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, type Doc } from "../api";
import { locale, t } from "../i18n";
import { icon } from "../icon";
import { docTypeTexts, loadPluginDocTypes, pluginDocType } from "../plugin-docs";
import { reloadProjectPlugins } from "../plugin-host";
import { currentProject, currentUser } from "../state";
import { base } from "./shared";
import { toast } from "./toasts";

type DocResult = { applied: boolean; document?: Doc; suggestion?: unknown };

/**
 * A document of a plugin's type (ADR-0087): the plugin's element shows it.
 * The element gets project, doc, content (the JSON object), editable and
 * locale; it sends changes as a "phx-change" event with {content}, which
 * is saved after a short pause (the server lets the plugin check it).
 */
export class PhxPluginDoc extends LitElement {
  static properties = { project: {}, doc: { attribute: false }, editable: { type: Boolean }, state: { state: true }, moved: { state: true }, busy: { state: true } };
  static styles = [base, css`
    :host { display: block; }
    .missing { border: 1px dashed var(--line); border-radius: 10px; padding: 18px; display: grid; gap: 6px; justify-items: start; background: var(--surface); }
    .saving { font-size: 12.5px; color: var(--muted); margin-top: 6px; min-height: 1.2em; }
  `];
  project = "";
  doc?: Doc;
  editable = false;
  /** waiting | ready | missing */
  state = "waiting";
  /** The plugin a moved document type needs (ADR-0088), when it is not active here. */
  moved?: { plugin: string; installed: boolean; store: boolean };
  busy = false;
  private el?: HTMLElement;
  private timer = 0;
  private pending?: Record<string, unknown>;
  private saving = false;

  async updated(changed: Map<string, unknown>): Promise<void> {
    if (!changed.has("doc") && !changed.has("editable")) return;
    const d = this.doc;
    if (!d) return;
    const info = pluginDocType(d.type);
    if (!info) {
      this.state = "missing";
      this.moved = (await api<{ plugin: string; installed: boolean; store: boolean }>("GET", `/projects/${this.project}/plugin-doc-types/${encodeURIComponent(d.type)}/missing`).catch(() => undefined)) ?? undefined;
      return;
    }
    const ok = await Promise.race([customElements.whenDefined(info.element).then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 8000))]);
    if (!ok) {
      this.state = "missing";
      return;
    }
    const host = this.renderRoot.querySelector(".host");
    if (!host) {
      this.state = "ready";
      await this.updateComplete;
      return this.updated(changed);
    }
    if (!this.el || this.el.localName !== info.element) {
      host.replaceChildren();
      this.el = document.createElement(info.element);
      this.el.addEventListener("phx-change", (e) => this.changed((e as CustomEvent<{ content: Record<string, unknown> }>).detail?.content));
      host.append(this.el);
    }
    Object.assign(this.el, { project: this.project, doc: d, content: d.content ?? {}, editable: this.editable, locale: locale() });
    this.state = "ready";
  }

  private changed(content?: Record<string, unknown>) {
    if (!this.editable || !content || typeof content !== "object") return;
    this.pending = content;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.save(), 600);
  }

  private async save() {
    if (this.saving || !this.pending || !this.doc) return;
    const content = this.pending;
    this.pending = undefined;
    this.saving = true;
    this.requestUpdate();
    try {
      const r = await api<DocResult>("PATCH", `/projects/${this.project}/documents/${this.doc.id}`, { content, expectVersion: this.doc.version });
      if (r.document) {
        this.doc = r.document;
        if (this.el) Object.assign(this.el, { doc: r.document, content: r.document.content ?? {} });
      } else if (r.suggestion) toast(t("plugindoc.suggested"));
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    } finally {
      this.saving = false;
      this.requestUpdate();
      if (this.pending) void this.save();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.pending) void this.save();
  }

  /** A document type that moved into a plugin which is not active here: owners enable it, admins install it. */
  private movedView(m: { plugin: string; installed: boolean; store: boolean }) {
    const owner = currentProject.get()?.slug === this.project && currentProject.get()?.role === "owner";
    const admin = !!currentUser.get()?.isAdmin;
    let action = "", hint = "";
    if (m.installed && owner) action = "enable";
    else if (!m.installed && admin && m.store) action = "install";
    else if (!m.installed && admin) hint = t("plugin_block.upload_hint");
    else if (m.installed) hint = t("plugin_block.ask_owner");
    else hint = t("plugin_block.ask_admin");
    const run = async () => {
      this.busy = true;
      try {
        if (action === "install") await api("POST", "/admin/plugins/install", { id: m.plugin });
        await api("PUT", `/projects/${this.project}/plugins/${m.plugin}`, { enabled: true });
        reloadProjectPlugins();
        await loadPluginDocTypes(this.project, true);
        this.moved = undefined;
        this.state = "waiting";
        const d = this.doc;
        this.doc = undefined;
        await this.updateComplete;
        this.doc = d;
      } catch (err) {
        toast(err instanceof ApiError ? err.text : t(action === "install" ? "plugin_block.install_failed" : "plugin_block.failed"), "error");
      } finally {
        this.busy = false;
      }
    };
    return html`<div class="missing" role="note">${icon("Puzzle", 18)}<b>${t("plugin_block.needs", { plugin: m.plugin })}</b>
      ${hint ? html`<span class="muted">${hint}</span>` : nothing}
      ${action ? html`<button ?disabled=${this.busy} @click=${run}>${t(action === "enable" ? "plugin_block.enable" : "plugin_block.install")}</button>` : nothing}
      <span class="muted">${t("plugindoc.moved_kept")}</span></div>`;
  }

  render() {
    const d = this.doc;
    if (!d) return nothing;
    if (this.state === "missing" && this.moved) return this.movedView(this.moved);
    if (this.state === "missing") {
      const info = pluginDocType(d.type);
      return html`<div class="missing">${icon("Puzzle", 18)}<b>${t("plugindoc.missing_title")}</b>
        <span class="muted">${info ? t("plugindoc.not_loaded", { label: docTypeTexts(info).label }) : t("plugindoc.missing", { type: d.type })}</span></div>`;
    }
    return html`<div class="host"></div>${this.editable ? html`<div class="saving" aria-live="polite">${this.saving ? t("plugindoc.saving") : ""}</div>` : ""}`;
  }
}
customElements.get("phx-plugin-doc") || customElements.define("phx-plugin-doc", PhxPluginDoc);
