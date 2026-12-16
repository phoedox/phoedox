import { html, nothing, type TemplateResult } from "lit";
import { api, type Group, type ProjectGroup } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import type { CustomRole } from "./org-roles";
import { roleChoices } from "./member-list";
import { SettingsList } from "./settings-list";

const roleOf = (g: ProjectGroup) => (g.customRole ? `role:${g.customRole}` : g.role);

/**
 * Organization groups with access to a project (ADR-0111): same rows as the
 * members – role as a menu, removing behind ⋯ with an inline confirm and Undo;
 * adding is a panel with the group and the role as cards.
 */
export class PhxProjectGroupList extends SettingsList {
  static properties = {
    project: {}, groups: { attribute: false }, orgGroups: { attribute: false }, customRoles: { attribute: false }, manage: { type: Boolean },
    pick: { state: true }, role: { state: true },
  };

  project = "";
  groups: ProjectGroup[] = [];
  /** All groups of the project's organization. */
  orgGroups: Group[] = [];
  customRoles: CustomRole[] = [];
  manage = false;
  pick = "";
  role = "reader";

  private get roles() { return roleChoices(this.customRoles); }
  private roleName(v: string) { return this.roles.find((r) => r.value === v)?.name ?? v; }
  private get free() { return this.orgGroups.filter((g) => !this.groups.some((x) => x.groupId === g.id)); }
  private size(id: string) { return this.orgGroups.find((g) => g.id === id)?.members?.length ?? 0; }
  private put(id: string, role: string) { return api("PUT", `/projects/${this.project}/groups/${id}`, { role }); }

  private setRole(g: ProjectGroup, v: string) {
    void this.run(() => this.put(g.groupId, v), t("ml.role_changed", { name: g.name, role: this.roleName(v) }), () => this.put(g.groupId, roleOf(g)));
  }

  private removeGroup(g: ProjectGroup) {
    void this.run(() => api("DELETE", `/projects/${this.project}/groups/${g.groupId}`), t("ml.removed", { name: g.name }), () => this.put(g.groupId, roleOf(g)));
  }

  protected openAdd() {
    this.pick = this.free[0]?.id ?? "";
    this.role = "reader";
    return super.openAdd();
  }

  private async submit(e: SubmitEvent) {
    e.preventDefault();
    const g = this.free.find((x) => x.id === this.pick);
    if (!g) return;
    this.busy = true;
    const ok = await this.run(() => this.put(g.id, this.role), t("gl.added", { name: g.name, role: this.roleName(this.role) }),
      () => api("DELETE", `/projects/${this.project}/groups/${g.id}`));
    this.busy = false;
    if (ok) this.closeAdd();
  }

  private addPanel(): TemplateResult {
    const choices = this.free.map((g) => ({ value: g.id, name: g.name, desc: t("gl.members", { n: g.members?.length ?? 0 }), icon: "Users" }));
    return html`<form class="add" @submit=${this.submit} aria-label=${t("gl.add_title")}>
      ${this.choiceCards("grp", t("gl.group"), choices, this.pick, (v) => { this.pick = v; })}
      ${this.choiceCards("role", t("ml.role"), this.roles, this.role, (v) => { this.role = v; })}
      <div class="foot">
        <span class="sum" aria-live="polite">${this.pick ? t("gl.summary", { name: choices.find((c) => c.value === this.pick)?.name ?? "", role: this.roleName(this.role) }) : ""}</span>
        <button type="button" class="ghost" @click=${this.closeAdd}>${t("doc.cancel")}</button>
        <button type="submit" ?disabled=${!this.pick || this.busy}>${icon("Plus", 14)} ${t("gl.add")}</button>
      </div>
    </form>`;
  }

  private row(g: ProjectGroup): TemplateResult {
    if (this.confirming === g.groupId) return this.confirmRow(t("gl.remove_q", { name: g.name }), t("gl.remove_text"), t("ml.remove"), () => this.removeGroup(g));
    const r = this.roles.find((x) => x.value === roleOf(g));
    const shown = r?.name ?? g.customRoleName ?? g.role;
    return html`<li class="row">
      <span class="lead" aria-hidden="true">${icon("Users", 18)}</span>
      <span class="who"><b>${g.name}</b><span class="sub">${t("gl.members", { n: this.size(g.groupId) })}</span></span>
      ${this.manage
        ? this.choiceMenu(`role:${g.groupId}`, t("settings.group_role", { name: g.name }), this.roles, roleOf(g), (v) => this.setRole(g, v), { shown })
        : html`<span class="wrap r"><span class="role">${icon(r?.icon ?? "UserCog", 14)} ${shown}</span></span>`}
      ${this.manage ? this.moreMenu(`more:${g.groupId}`, t("ml.more", { name: g.name }),
        this.menuItem("UserMinus", t("ml.remove_from_project"), () => void this.askConfirm(g.groupId), { bad: true })) : html`<span></span>`}
    </li>`;
  }

  render() {
    return html`<section class="scard">
      ${this.head(t("settings.groups"), this.groups.length, { add: this.manage && this.free.length ? t("gl.add") : undefined, intro: t("gl.intro") })}
      ${this.adding ? this.addPanel() : nothing}
      <ul class="list">${this.groups.length ? this.groups.map((g) => this.row(g)) : html`<li class="empty">${t("settings.no_groups")}</li>`}</ul>
    </section>`;
  }
}
customElements.define("phx-project-group-list", PhxProjectGroupList);
