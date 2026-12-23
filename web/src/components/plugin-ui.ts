import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, type Project } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { loadProjectPlugins, pluginScreens, pluginTabs, reloadProjectPlugins, type PluginUI } from "../plugin-host";
import { currentProject, currentUser } from "../state";
import { base } from "./shared";
import { toast } from "./toasts";
import { Watched } from "../watched";

/**
 * Tabs and full-screen views of plugins (ADR-0087). A tab is a page of the
 * project (/p/<project>/t/<id>); a screen fills the window without the app
 * around it (/x/<project>/<id>/<rest>). Both create the plugin's element and
 * set project (screens also path and params). Tabs and screens that moved
 * from the core into a plugin show which plugin they need (ADR-0088).
 */
abstract class PluginUIHost extends Watched(LitElement) {
  static properties = { project: {}, ui: { state: true }, state: { state: true }, moved: { state: true }, busy: { state: true } };
  static styles = [base, css`
    :host { display: block; }
    .missing { max-width: 620px; margin: 40px auto; border: 1px dashed var(--line); border-radius: calc(var(--radius) * 1.5); padding: 20px; display: grid; gap: 8px; justify-items: start; background: var(--surface); }
  `];
  project = "";
  ui?: PluginUI;
  /** waiting | ready | missing */
  state = "waiting";
  moved?: { plugin: string; installed: boolean; store: boolean };
  busy = false;
  private el?: HTMLElement;

  protected abstract kind: "tab" | "screen";
  protected abstract uiId(): string;
  protected props(): Record<string, unknown> {
    return { project: this.project };
  }

  connectedCallback() {
    super.connectedCallback();
    void this.start();
  }

  // The project's plugins may arrive after the page (or be enabled meanwhile).
  willUpdate() {
    if (this.state !== "ready") this.find((this.kind === "tab" ? pluginTabs : pluginScreens).get());
  }

  private async start() {
    await loadProjectPlugins(this.project);
    this.find((this.kind === "tab" ? pluginTabs : pluginScreens).get());
    if (this.state !== "ready") {
      this.state = "missing";
      this.moved = (await api<{ plugin: string; installed: boolean; store: boolean }>("GET",
        `/projects/${this.project}/plugin-ui/${encodeURIComponent(`${this.kind}:${this.uiId()}`)}/missing`).catch(() => undefined)) ?? undefined;
    }
  }

  private find(list: PluginUI[]) {
    const ui = list.find((x) => x.id === this.uiId());
    if (!ui || !customElements.get(ui.element)) return;
    this.ui = ui;
    this.state = "ready";
    this.moved = undefined;
  }

  updated() {
    const host = this.renderRoot.querySelector(".host");
    if (!host || !this.ui) return;
    if (!this.el || this.el.localName !== this.ui.element) {
      this.el = document.createElement(this.ui.element);
      host.replaceChildren(this.el);
    }
    Object.assign(this.el, this.props());
  }

  private async enable() {
    const m = this.moved;
    if (!m) return;
    this.busy = true;
    try {
      if (!m.installed) await api("POST", "/admin/plugins/install", { id: m.plugin });
      await api("PUT", `/projects/${this.project}/plugins/${m.plugin}`, { enabled: true });
      reloadProjectPlugins();
      this.state = "waiting";
      await this.start();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("plugin_block.failed"), "error");
    } finally {
      this.busy = false;
    }
  }

  render() {
    if (this.state === "ready") return html`<div class="host"></div>`;
    if (this.state === "waiting") return html`<p class="muted" style="padding:24px">${t("app.loading")}</p>`;
    const m = this.moved;
    if (!m) return html`<div class="missing"><b>${t("error.not_found")}</b></div>`;
    const owner = currentProject.get()?.slug === this.project && currentProject.get()?.role === "owner";
    const admin = !!currentUser.get()?.isAdmin;
    const can = (m.installed && owner) || (!m.installed && admin && m.store);
    const hint = can ? "" : m.installed ? t("plugin_block.ask_owner") : admin ? t("plugin_block.upload_hint") : t("plugin_block.ask_admin");
    return html`<div class="missing" role="note">${icon("Puzzle", 18)}<b>${t("plugin_block.needs", { plugin: m.plugin })}</b>
      ${hint ? html`<span class="muted">${hint}</span>` : nothing}
      ${can ? html`<button ?disabled=${this.busy} @click=${this.enable}>${t(m.installed ? "plugin_block.enable" : "plugin_block.install")}</button>` : nothing}</div>`;
  }
}

/** A plugin's tab of a project. */
export class PhxPluginTab extends PluginUIHost {
  static properties = { ...PluginUIHost.properties, tab: {} };
  tab = "";
  protected kind = "tab" as const;
  protected uiId() { return this.tab; }
}

/** A plugin's full-screen view (no app around it). */
export class PhxPluginScreen extends PluginUIHost {
  static properties = { ...PluginUIHost.properties, screen: {}, path: {} };
  screen = "";
  path = "";
  protected kind = "screen" as const;
  protected uiId() { return this.screen; }
  protected props() {
    return { project: this.project, path: this.path, params: new URLSearchParams(location.search) };
  }

  async connectedCallback() {
    // Screens open on their own (a wall display): load the project first.
    if (currentProject.get()?.slug !== this.project) {
      try {
        currentProject.set(await api<Project>("GET", `/projects/${this.project}`));
      } catch {
        this.state = "missing";
      }
    }
    super.connectedCallback();
  }
}

customElements.get("phx-plugin-tab") || customElements.define("phx-plugin-tab", PhxPluginTab);
customElements.get("phx-plugin-screen") || customElements.define("phx-plugin-screen", PhxPluginScreen);
