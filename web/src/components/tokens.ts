import { css, html, nothing, type TemplateResult } from "lit";
import { api, type Grant, type Project, type Token } from "../api";
import "./scope-picker";
import type { PhxScopePicker } from "./scope-picker";
import { formatDay, t } from "../i18n";
import { icon } from "../icon";
import { toast } from "./toasts";
import { SettingsList } from "./settings-list";

/**
 * API tokens and connected apps (ADR-0111): one row each with what it may
 * reach and when it was last used; revoking asks in the row (it cannot be
 * undone). A new token is made in a panel; its secret is shown once.
 */
export class PhxTokens extends SettingsList {
  static properties = { tokens: { state: true }, grants: { state: true }, secret: { state: true }, copied: { state: true }, names: { state: true }, name: { state: true } };
  static styles = [...SettingsList.styles, css`
    :host { max-width: 760px; margin: 0 auto; padding: 28px 16px; }
    .scard { margin-top: 18px; }
    .mono { font-family: var(--font-mono); font-size: 12.5px; }
    pre { background: var(--surface2); padding: 12px; border-radius: var(--radius); overflow-x: auto; font-size: 12.5px; }
    h2.page { font-size: 18px; margin: 28px 0 6px; }
  `];
  tokens: Token[] = [];
  /** Project names by id for the scope chips. */
  names = new Map<string, string>();
  grants: Grant[] = [];
  secret = "";
  copied = false;
  name = "";

  async connectedCallback() {
    super.connectedCallback();
    await this.load();
  }

  private async load() {
    this.tokens = (await api<Token[]>("GET", "/tokens").catch(() => [])) ?? [];
    const ps = (await api<Project[]>("GET", "/projects").catch(() => [])) ?? [];
    this.names = new Map(ps.map((p) => [p.id, p.name]));
    this.grants = (await api<Grant[]>("GET", "/oauth/grants").catch(() => [])) ?? [];
  }

  protected changed() { void this.load(); }

  protected openAdd() {
    this.name = "";
    this.secret = "";
    return super.openAdd();
  }

  private async create(e: SubmitEvent) {
    e.preventDefault();
    const scope = this.renderRoot.querySelector<PhxScopePicker>("phx-scope-picker")!.value;
    if (!scope) {
      toast(t("scope.none_selected"), "error");
      return;
    }
    if (!this.name.trim()) return;
    this.busy = true;
    let secret = "";
    const ok = await this.run(async () => { secret = (await api<{ secret: string }>("POST", "/tokens", { name: this.name.trim(), ...scope })).secret; });
    this.busy = false;
    if (!ok) return;
    this.secret = secret;
    this.copied = false;
    this.adding = false;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>(".fresh button.copy")?.focus();
  }

  private async copy() {
    try {
      await navigator.clipboard.writeText(this.secret);
      this.copied = true;
    } catch {
      this.copied = false;
    }
  }

  private scopeTags(access: string, projects: string[] | null) {
    return html`${access === "read" ? html`<span class="tag">${icon("Eye", 11)} ${t("scope.chip_read")}</span>` : nothing}
      ${projects?.length ? html`<span class="tag" title=${projects.map((id) => this.names.get(id) ?? id).join(", ")}>${icon("FolderOpen", 11)} ${projects.length === 1 ? this.names.get(projects[0]) ?? projects[0] : t("scope.chip_projects", { count: projects.length })}</span>` : nothing}`;
  }

  private used(at: string | null) { return at ? t("tokens.last_used", { date: formatDay(at) }) : t("tokens.never_used"); }

  private addPanel(): TemplateResult {
    return html`<form class="add" @submit=${this.create} aria-label=${t("tk.add_title")}>
      <div><label class="label" for="tname">${t("tokens.name")}</label>
        <input id="tname" required maxlength="100" autocomplete="off" .value=${this.name} placeholder=${t("tk.name_placeholder")}
          @input=${(e: Event) => { this.name = (e.target as HTMLInputElement).value; }}></div>
      <div><span class="label">${t("tk.reach")}</span><phx-scope-picker></phx-scope-picker></div>
      <div class="foot">
        <button type="button" class="ghost" @click=${this.closeAdd}>${t("doc.cancel")}</button>
        <button type="submit" ?disabled=${!this.name.trim() || this.busy}>${icon("KeyRound", 14)} ${t("tokens.create")}</button>
      </div>
    </form>`;
  }

  private freshPanel(): TemplateResult {
    return html`<div class="panel fresh" role="status">
      <div><b>${t("tokens.secret")}</b><p class="hint">${icon("Info", 13)} ${t("tk.once_hint")}</p></div>
      <div class="url"><code>${this.secret}</code>
        <button type="button" class="copy" @click=${this.copy}>${icon(this.copied ? "Check" : "Copy", 14)} ${this.copied ? t("tokens.copied") : t("tokens.copy")}</button>
        <button type="button" class="ghost" @click=${() => { this.secret = ""; }}>${t("files.close")}</button></div>
    </div>`;
  }

  private tokenRow(tk: Token): TemplateResult {
    const id = `tok:${tk.id}`;
    if (this.confirming === id) {
      return this.confirmRow(t("tk.revoke_q", { name: tk.name }), t("tk.revoke_text"), t("tokens.revoke"),
        () => void this.run(() => api("DELETE", `/tokens/${tk.id}`), t("tk.revoked", { name: tk.name })));
    }
    return html`<li class="row">
      <span class="lead" aria-hidden="true">${icon("KeyRound", 18)}</span>
      <span class="who"><b>${tk.name}${this.scopeTags(tk.access, tk.projects)}</b>
        <span class="sub"><span class="mono">${tk.prefix}…</span> · ${this.used(tk.lastUsedAt)}</span></span>
      <span class="wrap r"></span>
      ${this.moreMenu(`more:${id}`, t("ml.more", { name: tk.name }), this.menuItem("Ban", t("tokens.revoke"), () => void this.askConfirm(id), { bad: true }))}
    </li>`;
  }

  private grantRow(g: Grant): TemplateResult {
    const id = `app:${g.id}`;
    if (this.confirming === id) {
      return this.confirmRow(t("tk.disconnect_q", { name: g.clientName }), t("tk.disconnect_text"), t("tk.disconnect"),
        () => void this.run(() => api("DELETE", `/oauth/grants/${g.id}`), t("tk.disconnected", { name: g.clientName })));
    }
    return html`<li class="row">
      <span class="lead" aria-hidden="true">${icon("Plug", 18)}</span>
      <span class="who"><b>${g.clientName}${(g.scope ?? "mcp").split(" ").map((s) => html`<span class="tag">${t(s === "api" ? "tokens.app_api" : "tokens.app_mcp")}</span>`)}${this.scopeTags(g.access, g.projects)}</b>
        <span class="sub">${t("tokens.app_since", { date: formatDay(g.createdAt) })} · ${this.used(g.lastUsedAt)}</span></span>
      <span class="wrap r"></span>
      ${this.moreMenu(`more:${id}`, t("ml.more", { name: g.clientName }), this.menuItem("Unplug", t("tk.disconnect"), () => void this.askConfirm(id), { bad: true }))}
    </li>`;
  }

  render() {
    const mcpUrl = `${location.origin}/mcp`;
    return html`<div class="enter">
      <h1 style="margin-bottom:8px">${t("tokens.title")}</h1>
      <p class="muted">${t("tokens.intro")}</p>
      <section class="scard">
        ${this.head(t("tk.tokens"), this.tokens.length, { add: t("tk.new") })}
        ${this.adding ? this.addPanel() : nothing}
        ${this.secret ? this.freshPanel() : nothing}
        <ul class="list">${this.tokens.length ? this.tokens.map((tk) => this.tokenRow(tk)) : html`<li class="empty">${t("tokens.empty")}</li>`}</ul>
      </section>
      <section class="scard">
        ${this.head(t("tokens.apps_title"), this.grants.length, { intro: t("tokens.apps_intro") })}
        <ul class="list">${this.grants.length ? this.grants.map((g) => this.grantRow(g)) : html`<li class="empty">${t("tokens.apps_none")}</li>`}</ul>
      </section>
      <h2 class="page">${t("tokens.mcp_title")}</h2>
      <p class="muted">${t("tokens.mcp_oauth")}</p>
      <pre>${mcpUrl}</pre>
      <p class="muted">${t("tokens.mcp_token")}</p>
      <pre>${JSON.stringify({ mcpServers: { phoedox: { type: "http", url: mcpUrl, headers: { Authorization: "Bearer phx_…" } } } }, null, 2)}</pre>
      <p class="muted">${t("tokens.mcp_skills")}</p>
      <p class="muted">${t("tokens.phoedox_skill")} <a href="/api/v1/phoedox-skill.zip" download>${icon("Download", 13)} ${t("tokens.phoedox_skill_download")}</a></p>
    </div>`;
  }
}
customElements.define("phx-tokens", PhxTokens);
