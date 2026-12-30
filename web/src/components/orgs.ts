import "./org-ai-chat";
import "./themes";
import "./bgai";
import "./store-items";
import "./org-providers";
import "./app-policy";
import { LitElement, css, html } from "lit";
import { ApiError, api, type Org, type OrgDetail } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { currentProject, currentUser, navigate, singleOrg } from "../state";
import { base } from "./shared";
import "./audit-log";
import "./org-roles";
import "./org-lists";
import { toast } from "./toasts";
import "./org-domain";
import "./org-instructions";
import "./safe-storage";
import { Watched } from "../watched";

const fail = (e: unknown) => toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");

const pageStyles = css`
  :host { display: block; max-width: 900px; margin: 0 auto; padding: 28px 16px 60px; }
  h1 { margin-bottom: 6px; }
  h2 { font-size: 18px; margin: 28px 0 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  td { padding: 7px 8px 7px 0; border-bottom: 1px solid var(--line); vertical-align: middle; }
  td.r { text-align: right; white-space: nowrap; }
  td button, td select { padding: 3px 8px; font-size: 13px; width: auto; }
  form.inline { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  form.inline input { flex: 1; min-width: 200px; }
  form.inline select { width: auto; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; margin-top: 16px; }
  a.org { text-decoration: none; color: var(--fg); display: flex; gap: 12px; align-items: center; }
  @media (hover: hover) and (pointer: fine) { a.org:hover { border-color: var(--muted); } }
  label.switch { display: flex; gap: 10px; align-items: center; font-weight: 600; font-size: 15px; }
  label.switch input { width: auto; }
  phx-org-member-list, phx-org-group-list { margin-top: 28px; }
`;

/** Organizations of the user; system admins create them here. */
export class PhxOrgs extends Watched(LitElement) {
  static properties = { orgs: { state: true }, error: { state: true }, mode: {} };
  static styles = [base, pageStyles];
  orgs?: Org[];
  error = "";
  /** In the administration (ADR-0070): "list" of all organisations or "new". */
  mode: "" | "list" | "new" = "";

  async connectedCallback() {
    super.connectedCallback();
    currentProject.set(null);
    this.orgs = (await api<Org[]>("GET", "/orgs").catch(() => [])) ?? [];
  }

  private async create(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    try {
      const o = await api<Org>("POST", "/orgs", { name: f.get("name"), usageType: f.get("usage"), adminEmail: f.get("admin") || undefined });
      navigate(this.mode ? `/admin/orgs/${o.slug}` : `/orgs/${o.slug}`);
    } catch (err) {
      this.error = err instanceof ApiError ? err.text : t("error.unknown");
    }
  }

  render() {
    // Single-organization mode: no further organizations (ADR-0092).
    const admin = currentUser.get()?.isAdmin && !singleOrg.get();
    if (this.mode === "new") {
      return html`<div class="enter"><h1>${t("orgs.new")}</h1><p class="muted">${t("sx.admin.org_new_text")}</p>${admin ? this.form() : ""}</div>`;
    }
    const base = this.mode ? "/admin/orgs" : "/orgs";
    return html`<div class="enter">
      <h1>${t(this.mode ? "sx.admin.orgs" : "orgs.title")}</h1>
      <p class="muted">${t("orgs.intro")}</p>
      ${this.orgs?.length ? html`<div class="grid">${this.orgs.map((o) => html`<a class="org card" href="${base}/${o.slug}">
        ${icon("Building2", 22)}<span><b>${o.name}</b><br><span class="muted" style="font-size:13px">${t(o.role === "admin" ? "orgs.role.admin" : "orgs.role.member")} · ${t(`orgs.usage.${o.usageType}`)}</span></span></a>`)}</div>`
        : html`<p class="muted">${t(this.orgs ? "orgs.empty" : "app.loading")}</p>`}
      ${admin && this.mode === "list" ? html`<p><a class="btn" href="/admin/orgs/new">${icon("Plus", 15)} ${t("orgs.new")}</a></p>` : ""}
      ${admin && !this.mode ? html`<h2>${icon("Plus", 16)} ${t("orgs.new")}</h2>${this.form()}` : ""}
    </div>`;
  }

  private form() {
    return html`<form @submit=${this.create} style="display:grid;gap:10px;max-width:480px">
          <label class="field">${t("orgs.name")}<input name="name" required maxlength="100"></label>
          <label class="field">${t("orgs.usage")}<select name="usage"><option value="commercial">${t("orgs.usage.commercial")}</option><option value="noncommercial">${t("orgs.usage.noncommercial")}</option></select></label>
          <label class="field">${t("orgs.first_admin")}<input name="admin" type="email" placeholder=${currentUser.get()?.email ?? ""}></label>
          ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : ""}
          <div><button>${t("orgs.create")}</button></div>
        </form>`;
  }
}
customElements.define("phx-orgs", PhxOrgs);

/** Groups may follow the SSO sign-in (single-organization edition: needs the license, ADR-0093). */
const ssoGroupsOK = () => singleOrg.get()?.ssoGroups !== false;

/** One organization: settings, members and groups (admins edit). */
export class PhxOrg extends Watched(LitElement) {
  static properties = { slug: {}, inAdmin: { type: Boolean }, o: { state: true }, error: { state: true }, orgProjects: { state: true } };
  static styles = [base, pageStyles];
  slug = "";
  /** Shown in the administration (no link back to the own list). */
  inAdmin = false;
  o?: OrgDetail;
  error = "";
  private loaded = "";

  async willUpdate() {
    if (this.loaded !== this.slug) {
      this.loaded = this.slug;
      currentProject.set(null);
      await this.load();
    }
  }

  /** The organization's projects (for choosing what a provider may see). */
  orgProjects: { id: string; slug: string; name: string }[] = [];

  private async load() {
    try {
      this.o = await api<OrgDetail>("GET", `/orgs/${this.slug}`);
      const ps = await api<{ id: string; slug: string; name: string; orgId?: string }[]>("GET", "/projects").catch(() => []);
      this.orgProjects = ps.filter((p) => p.orgId === this.o?.id);
    } catch (e) {
      this.error = e instanceof ApiError ? e.text : t("error.unknown");
    }
  }

  private async run(fn: () => Promise<unknown>, done?: string) {
    try {
      await fn();
      await this.load();
      if (done) toast(done);
    } catch (e) {
      fail(e);
    }
  }

  private save(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const body: Record<string, unknown> = { name: f.get("name"), aiEnabled: f.get("ai") === "on", discoveryOff: f.get("discovery") !== "on", maxVisibility: f.get("maxvis") === "org" ? "org" : "public", quotaMb: Number(f.get("quota") || 0) };
    if (currentUser.get()?.isAdmin) {
      body.usageType = f.get("usage");
      body.appDomainAllowed = f.get("appdomain") === "on";
    }
    this.run(() => api("PATCH", `/orgs/${this.slug}`, body), t("settings.saved"));
  }

  render() {
    if (this.error) return html`<p class="error">${this.error}</p>`;
    const o = this.o;
    if (!o) return html`<p class="muted">${t("app.loading")}</p>`;
    const admin = o.role === "admin";
    const sys = currentUser.get()?.isAdmin;
    const me = currentUser.get()?.id;
    return html`<div class="enter">
      ${this.inAdmin ? "" : html`<p class="muted" style="margin:0"><a href="/orgs">${t("orgs.title")}</a></p>`}
      <h1>${o.name}</h1>
      <p class="row"><span class="chip">${t(`orgs.usage.${o.usageType}`)}</span><span class="chip">${t(admin ? "orgs.role.admin" : "orgs.role.member")}</span>
        ${admin || this.inAdmin ? html`<a class="btn ghost" href=${this.inAdmin ? `/admin/orgs/${o.slug}/usage` : `/orgs/${o.slug}/usage`}>${icon("Sigma", 14)} ${t("usage.nav")}</a>` : ""}</p>

      ${admin ? html`<h2>${t("orgs.settings")}</h2>
        <form @submit=${this.save} style="display:grid;gap:12px;max-width:520px">
          <label class="field">${t("orgs.name")}<input name="name" .value=${o.name} required maxlength="100"></label>
          ${sys ? html`<label class="field">${t("orgs.usage")}<select name="usage">
            <option value="commercial" ?selected=${o.usageType === "commercial"}>${t("orgs.usage.commercial")}</option>
            <option value="noncommercial" ?selected=${o.usageType === "noncommercial"}>${t("orgs.usage.noncommercial")}</option></select></label>
          <label class="switch"><input type="checkbox" name="appdomain" .checked=${!!o.appDomainAllowed}> ${t("orgs.app_domain")}</label>
          <p class="muted" style="margin:0;font-size:13px">${t("orgs.app_domain_hint")}</p>` : ""}
          <label class="switch"><input type="checkbox" name="ai" .checked=${o.aiEnabled}> ${t("orgs.ai")}</label>
          <p class="muted" style="margin:0;font-size:13px">${t("orgs.ai_hint")}</p>
          <label class="switch"><input type="checkbox" name="discovery" .checked=${!o.discoveryOff}> ${t("orgs.discovery")}</label>
          <p class="muted" style="margin:0;font-size:13px">${t("orgs.discovery_hint")}</p>
          <label class="field">${t("orgs.max_visibility")}<select name="maxvis">
            <option value="public" ?selected=${o.maxVisibility !== "org"}>${t("orgs.max_visibility_public")}</option>
            <option value="org" ?selected=${o.maxVisibility === "org"}>${t("orgs.max_visibility_org")}</option></select></label>
          <p class="muted" style="margin:0;font-size:13px">${t("orgs.max_visibility_hint")}</p>
          <label class="field">${t("orgs.quota")}<input name="quota" type="number" min="0" .value=${String(o.quotaMb || "")} placeholder="∞" style="max-width:180px"></label>
          <div><button>${t("doc.save")}</button></div>
        </form>
        <h2>${icon("BotMessageSquare", 16)} ${t("orgs.ai_chat_title")}</h2>
        <phx-org-ai-chat .org=${this.slug} .cap=${(o as { aiChatCap?: number | null }).aiChatCap ?? null}></phx-org-ai-chat>
        <phx-ai-credits id="credits" .org=${this.slug}></phx-ai-credits>
        <h2 id="background-ai">${icon("Bot", 16)} ${t("bgai.title")}</h2>
        <phx-org-background-ai .org=${this.slug}></phx-org-background-ai>
        <h2>${icon("Globe", 16)} ${t("orgdomain.title")}</h2>
        <phx-org-domain .org=${this.slug}></phx-org-domain>
        <h2>${icon("Palette", 16)} ${t("theme.appearance")}</h2>
        <phx-theme-list scope="org" .owner=${this.slug}></phx-theme-list>
        <h2 id="apps">${icon("AppWindow", 16)} ${t("apppol.title")}</h2>
        <phx-app-policy scope="org" .org=${this.slug}></phx-app-policy>
        <h2 id="store">${icon("Store", 16)} ${t("store.org_title")}</h2>
        <phx-org-store .org=${this.slug} .groups=${o.groups}></phx-org-store>
        <h2 id="safe-storage">${icon("FileKey", 16)} ${t("safe.title")}</h2>
        <p class="muted">${t("safe.intro_org")}</p>
        <phx-safe-storage scope="org" .owner=${this.slug}></phx-safe-storage>` : ""}

      <h2 id="project-defaults">${icon("FolderPlus", 16)} ${t("pdef.title")}</h2>
      <phx-project-defaults scope="org" .org=${this.slug} ?admin=${admin}></phx-project-defaults>

      <h2 id="ai-instructions">${icon("ShieldCheck", 16)} ${t("orginst.title")}</h2>
      <phx-org-instructions .org=${this.slug}></phx-org-instructions>

      <phx-org-providers .org=${this.slug} ?admin=${admin} .projects=${this.orgProjects}></phx-org-providers>

      <h2 id="dpa">${icon("FileSignature", 16)} ${t("dpa.title")}</h2>
      <phx-org-dpa .org=${this.slug}></phx-org-dpa>
      ${admin ? html`<h2 id="audit">${icon("ScrollText", 16)} ${t("audit.org_title")}</h2>
        <phx-audit-log .org=${this.slug}></phx-audit-log>` : ""}

      <phx-org-member-list .org=${this.slug} .members=${o.members} .groups=${o.groups} ?manage=${admin} .me=${me ?? ""}
        @changed=${() => void this.load()}></phx-org-member-list>

      <h2 id="roles">${t("roles.title")}</h2>
      <phx-org-roles .org=${this.slug} ?admin=${admin}></phx-org-roles>

      <phx-org-group-list .org=${this.slug} .groups=${o.groups} .members=${o.members} ?manage=${admin} ?sso=${ssoGroupsOK()}
        @changed=${() => void this.load()}>
        ${admin && !ssoGroupsOK() ? html`<p class="muted" style="font-size:13px;margin:0 18px 14px">${icon("Lock", 12)} ${t("orgs.sso_license")} <a href="/admin/license">${t("lic.title")}</a></p>` : ""}
      </phx-org-group-list>
    </div>`;
  }
}
customElements.define("phx-org", PhxOrg);
