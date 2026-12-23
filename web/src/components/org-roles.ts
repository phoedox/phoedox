import { LitElement, css, html, nothing } from "lit";
import { ApiError, api } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";
import { toast } from "./toasts";

/** A custom role of an organization (ADR-0093). */
export interface CustomRole { id: string; name: string; permissions: string[] }
export interface RolesView { roles: CustomRole[]; permissions: string[]; available: boolean }

/** Loads an organization's custom roles (empty without an organization). */
export async function loadRoles(org: string | undefined): Promise<CustomRole[]> {
  if (!org) return [];
  return (await api<RolesView>("GET", `/orgs/${org}/roles`).catch(() => undefined))?.roles ?? [];
}

/** Custom roles of an organization: named sets of permissions that project
 * owners give to members and groups (organization admins edit them). */
export class PhxOrgRoles extends LitElement {
  static properties = { org: {}, admin: { type: Boolean }, view: { state: true }, edit: { state: true }, busy: { state: true } };
  static styles = [base, css`
    :host { display: grid; gap: 10px; }
    .role { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); padding: 10px 12px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; background: var(--surface); }
    .role strong { margin-right: auto; }
    .perms { display: flex; gap: 4px; flex-wrap: wrap; width: 100%; }
    .chip.off { opacity: .45; text-decoration: line-through; }
    form { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); padding: 12px; display: grid; gap: 10px; background: var(--surface); }
    fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: 6px; }
    legend { font-size: 13px; color: var(--muted); margin-bottom: 4px; }
    label.perm { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; align-items: start; font-size: 14px; }
    label.perm input { width: auto; margin-top: 3px; }
    label.perm small { grid-column: 2; color: var(--muted); font-size: 12.5px; }
    p.hint { margin: 0; font-size: 13px; color: var(--muted); }
    p.lock { margin: 0; font-size: 13px; padding: 8px 10px; border-radius: var(--radius); background: var(--surface2); }
  `];
  org = "";
  admin = false;
  view?: RolesView;
  edit?: CustomRole;
  busy = false;

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  private async load() {
    this.view = await api<RolesView>("GET", `/orgs/${this.org}/roles`).catch(() => undefined);
  }

  private async save(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const body = { name: String(f.get("name") ?? ""), permissions: f.getAll("perm").map(String) };
    const id = this.edit?.id;
    this.busy = true;
    try {
      await api(id ? "PUT" : "POST", id ? `/orgs/${this.org}/roles/${id}` : `/orgs/${this.org}/roles`, body);
      this.edit = undefined;
      toast(t("admin.saved"), "ok");
      await this.load();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private async removeRole(r: CustomRole) {
    if (!confirm(t("roles.delete_confirm", { name: r.name }))) return;
    try {
      await api("DELETE", `/orgs/${this.org}/roles/${r.id}`);
      await this.load();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  }

  private form() {
    const v = this.view!;
    const r = this.edit!;
    return html`<form @submit=${this.save}>
      <label class="field">${t("roles.name")}<input name="name" required maxlength="60" .value=${r.name}></label>
      <fieldset><legend>${t("roles.permissions")}</legend>
        ${v.permissions.map((p) => html`<label class="perm"><input type="checkbox" name="perm" value=${p} .checked=${p === "read" || r.permissions.includes(p)} ?disabled=${p === "read"}>
          <span>${t(`roleperm.${p}` as never)}</span><small>${t(`roleperm.${p}_hint` as never)}</small></label>`)}
      </fieldset>
      <p class="hint">${t("roles.base_hint")}</p>
      <div class="row"><button ?disabled=${this.busy}>${t("doc.save")}</button>
        <button type="button" class="ghost" @click=${() => (this.edit = undefined)}>${t("doc.cancel")}</button></div>
    </form>`;
  }

  render() {
    const v = this.view;
    if (!v) return nothing;
    return html`
      <p class="hint">${t("roles.intro")}</p>
      ${v.roles.map((r) => html`<div class="role">
        <strong>${icon("UserCog", 14)} ${r.name}</strong>
        ${this.admin ? html`<button class="ghost" aria-label=${t("roles.edit", { name: r.name })} @click=${() => (this.edit = { ...r })}>${icon("Pencil", 13)}</button>
          <button class="danger" aria-label=${t("roles.delete", { name: r.name })} @click=${() => this.removeRole(r)}>${icon("Trash2", 13)}</button>` : nothing}
        <div class="perms">${v.permissions.map((p) => html`<span class=${r.permissions.includes(p) ? "chip" : "chip off"}>${t(`roleperm.${p}` as never)}</span>`)}</div>
      </div>`)}
      ${!v.roles.length ? html`<p class="hint">${t("roles.none")}</p>` : nothing}
      ${this.admin ? this.edit ? this.form()
        : v.available ? html`<div><button class="ghost" @click=${() => (this.edit = { id: "", name: "", permissions: ["read"] })}>${icon("Plus", 13)} ${t("roles.add")}</button></div>`
        : html`<p class="lock">${icon("Lock", 13)} ${t("roles.license")}</p>` : nothing}`;
  }
}
customElements.define("phx-org-roles", PhxOrgRoles);
