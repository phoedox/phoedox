import { html, nothing, type TemplateResult } from "lit";
import { ApiError, api, type Group, type OrgMember } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { isEmail } from "../members";
import { userAvatar } from "../pictures";
import { navigate } from "../state";
import { toast } from "./toasts";
import { SettingsList, type Choice } from "./settings-list";

const orgRoles = (): Choice[] => [
  { value: "member", name: t("orgs.role.member"), desc: t("ol.role_desc.member"), icon: "User" },
  { value: "admin", name: t("orgs.role.admin"), desc: t("ol.role_desc.admin"), icon: "ShieldCheck" },
];

/**
 * Members of an organization (ADR-0111): rows with the role as a menu,
 * removing (or leaving) behind ⋯ with an inline confirm; adding takes several
 * addresses at once. Removing also takes the person out of the groups, so
 * Undo puts them back into those groups as well.
 */
export class PhxOrgMemberList extends SettingsList {
  static properties = {
    org: {}, members: { attribute: false }, groups: { attribute: false }, manage: { type: Boolean }, me: {},
    role: { state: true }, filter: { state: true },
  };

  org = "";
  members: OrgMember[] = [];
  groups: Group[] = [];
  /** The viewer is an org admin. */
  manage = false;
  me = "";
  role = "member";
  filter = "";

  private roleName(v: string) { return orgRoles().find((r) => r.value === v)?.name ?? v; }
  private lastAdmin(m: OrgMember) { return m.role === "admin" && this.members.filter((x) => x.role === "admin").length <= 1; }
  private put(email: string, role: string) { return api("PUT", `/orgs/${this.org}/members`, { email, role }); }

  private setRole(m: OrgMember, v: string) {
    void this.run(() => this.put(m.email, v), t("ml.role_changed", { name: m.name, role: this.roleName(v) }), () => this.put(m.email, m.role));
  }

  private async removeMember(m: OrgMember) {
    // Groups filled by hand; SSO groups fill themselves at the next sign-in.
    const inGroups = this.groups.filter((g) => g.members.some((x) => x.userId === m.userId && x.role !== "oidc"));
    if (m.userId === this.me) {
      if (await this.run(() => api("DELETE", `/orgs/${this.org}/members/${m.userId}`), t("ol.left"))) navigate("/orgs");
      return;
    }
    void this.run(() => api("DELETE", `/orgs/${this.org}/members/${m.userId}`), t("ml.removed", { name: m.name }), async () => {
      await this.put(m.email, m.role);
      for (const g of inGroups) await api("POST", `/orgs/${this.org}/groups/${g.id}/members`, { email: m.email });
    });
  }

  protected problem(e: string): string {
    if (isEmail(e) && this.members.some((m) => m.email.toLowerCase() === e.toLowerCase())) return t("ml.already_member");
    return super.problem(e);
  }

  protected openAdd() {
    this.emails = [];
    this.draft = "";
    this.failed = {};
    this.role = "member";
    return super.openAdd();
  }

  private async submit(e: SubmitEvent) {
    e.preventDefault();
    this.flushDraft();
    const todo = this.emails.filter((x) => !this.problem(x));
    if (!todo.length) return;
    this.busy = true;
    const failed: Record<string, string> = {};
    const added: string[] = [];
    for (const email of todo) {
      try {
        await this.put(email, this.role);
        added.push(email);
      } catch (err) {
        failed[email] = err instanceof ApiError ? err.text : t("error.unknown");
      }
    }
    this.busy = false;
    if (added.length) {
      this.changed();
      const role = this.roleName(this.role);
      const undo = async () => {
        const o = await api<{ members: OrgMember[] }>("GET", `/orgs/${this.org}`);
        for (const email of added) {
          const id = o.members.find((m) => m.email.toLowerCase() === email.toLowerCase())?.userId;
          if (id) await api("DELETE", `/orgs/${this.org}/members/${id}`);
        }
      };
      toast(added.length === 1 ? t("ml.added_one", { email: added[0], role }) : t("ml.added_many", { n: added.length, role }), "ok",
        { label: t("doc.undo"), run: () => void this.run(undo) });
    }
    if (Object.keys(failed).length) {
      this.emails = Object.keys(failed);
      this.failed = failed;
    } else {
      this.closeAdd();
    }
  }

  private addPanel(): TemplateResult {
    const valid = this.emails.filter((x) => !this.problem(x));
    return html`<form class="add" @submit=${this.submit} novalidate aria-label=${t("ml.add_title")}>
      ${this.chipsField(t("ml.people"))}
      ${this.choiceCards("orole", t("ml.role"), orgRoles(), this.role, (v) => { this.role = v; })}
      <p class="hint">${icon("Info", 13)} ${t("ol.account_hint")}</p>
      <div class="foot">
        <span class="sum" aria-live="polite">${valid.length ? t("ol.summary", { n: valid.length, role: this.roleName(this.role) }) : t("ml.need_address")}</span>
        <button type="button" class="ghost" @click=${this.closeAdd}>${t("doc.cancel")}</button>
        <button type="submit" ?disabled=${!valid.length || this.busy}>${icon("UserPlus", 14)} ${valid.length > 1 ? t("ml.add_n", { n: valid.length }) : t("settings.add_member")}</button>
      </div>
    </form>`;
  }

  private row(m: OrgMember): TemplateResult {
    const self = m.userId === this.me;
    if (this.confirming === m.userId) {
      return self ? this.confirmRow(t("ol.leave_q"), t("ol.leave_text"), t("ol.leave"), () => void this.removeMember(m))
        : this.confirmRow(t("ol.remove_q", { name: m.name }), t("ol.remove_text"), t("ml.remove"), () => void this.removeMember(m));
    }
    const last = this.lastAdmin(m);
    const r = orgRoles().find((x) => x.value === m.role);
    const groups = this.groups.filter((g) => g.members.some((x) => x.userId === m.userId)).map((g) => g.name);
    return html`<li class="row">
      ${userAvatar({ id: m.userId, name: m.name, avatar: m.avatar }, 36)}
      <span class="who"><b>${m.name}${self ? html`<span class="tag">${t("ml.you")}</span>` : nothing}</b>
        <span class="sub" title=${groups.join(", ") || nothing}>${m.email}${groups.length ? ` · ${t("ol.in_groups", { n: groups.length })}` : ""}</span></span>
      ${this.manage
        ? this.choiceMenu(`role:${m.userId}`, t("settings.member_role", { name: m.name }), orgRoles(), m.role, (v) => this.setRole(m, v),
          { locked: last ? t("validation.last_org_admin") : undefined })
        : html`<span class="wrap r"><span class="role">${icon(r?.icon ?? "User", 14)} ${r?.name ?? m.role}</span></span>`}
      ${this.manage ? this.moreMenu(`more:${m.userId}`, t("ml.more", { name: m.name }),
        this.menuItem(self ? "LogOut" : "UserMinus", self ? t("ol.leave") : t("ol.remove_from_org"), () => void this.askConfirm(m.userId),
          { bad: true, disabled: last ? t("validation.last_org_admin") : undefined }))
        : html`<span></span>`}
    </li>`;
  }

  render() {
    const q = this.filter.trim().toLowerCase();
    const list = q ? this.members.filter((m) => `${m.name} ${m.email}`.toLowerCase().includes(q)) : this.members;
    return html`<section class="scard">
      ${this.head(t("orgs.members"), this.members.length, {
        add: this.manage ? t("ml.add_members") : undefined,
        filter: this.members.length > 6 ? { value: this.filter, label: t("ml.filter"), set: (v) => { this.filter = v; } } : undefined,
      })}
      ${this.adding ? this.addPanel() : nothing}
      <ul class="list">${list.length ? list.map((m) => this.row(m)) : html`<li class="empty">${t("ml.no_match", { q: this.filter })}</li>`}</ul>
    </section>`;
  }
}
customElements.define("phx-org-member-list", PhxOrgMemberList);

/**
 * Groups of an organization (ADR-0111): one row per group with its members
 * at a glance; ⋯ opens the members or the settings (name, SSO group) as a
 * panel under the row, or deletes after an inline confirm.
 */
export class PhxOrgGroupList extends SettingsList {
  static properties = {
    org: {}, groups: { attribute: false }, members: { attribute: false }, manage: { type: Boolean }, sso: { type: Boolean },
    open: { state: true }, name: { state: true }, oidc: { state: true },
  };

  org = "";
  groups: Group[] = [];
  /** Members of the organization (who can join a group). */
  members: OrgMember[] = [];
  manage = false;
  /** Groups may follow an SSO group (license). */
  sso = false;
  /** The panel open under a row: "<id>:members" or "<id>:edit". */
  open = "";
  name = "";
  oidc = "";

  private async show(g: Group, what: "members" | "edit") {
    this.open = this.open === `${g.id}:${what}` ? "" : `${g.id}:${what}`;
    this.name = g.name;
    this.oidc = g.oidcGroup;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>("li > .panel select, li > .panel input")?.focus();
  }

  private join(g: Group, m: OrgMember) {
    void this.run(() => api("POST", `/orgs/${this.org}/groups/${g.id}/members`, { email: m.email }), t("ol.joined", { name: m.name, group: g.name }),
      () => api("POST", `/orgs/${this.org}/groups/${g.id}/members/remove`, { email: m.email }));
  }

  private leave(g: Group, m: OrgMember) {
    void this.run(() => api("POST", `/orgs/${this.org}/groups/${g.id}/members/remove`, { email: m.email }), t("ol.left_group", { name: m.name, group: g.name }),
      () => api("POST", `/orgs/${this.org}/groups/${g.id}/members`, { email: m.email }));
  }

  private async saveGroup(e: SubmitEvent, g: Group) {
    e.preventDefault();
    if (!this.name.trim()) return;
    const before = { name: g.name, oidcGroup: g.oidcGroup };
    if (await this.run(() => api("PATCH", `/orgs/${this.org}/groups/${g.id}`, { name: this.name.trim(), oidcGroup: this.oidc.trim() }), t("settings.saved"),
      () => api("PATCH", `/orgs/${this.org}/groups/${g.id}`, before))) this.open = "";
  }

  private deleteGroup(g: Group) {
    void this.run(() => api("DELETE", `/orgs/${this.org}/groups/${g.id}`), t("ol.group_deleted", { name: g.name }));
  }

  protected openAdd() {
    this.name = "";
    this.oidc = "";
    this.open = "";
    return super.openAdd();
  }

  private async create(e: SubmitEvent) {
    e.preventDefault();
    if (!this.name.trim()) return;
    this.busy = true;
    let made: Group | undefined;
    const ok = await this.run(async () => { made = await api<Group>("POST", `/orgs/${this.org}/groups`, { name: this.name.trim(), oidcGroup: this.oidc.trim() }); },
      undefined);
    this.busy = false;
    if (!ok || !made) return;
    this.adding = false;
    toast(t("ol.group_created", { name: made.name }), "ok");
    // Next step right away: who belongs to it.
    this.open = `${made.id}:members`;
  }

  private ssoField(): TemplateResult | typeof nothing {
    return this.sso ? html`<div><label class="label" for="oidc">${t("orgs.oidc_optional")}</label>
      <input id="oidc" maxlength="200" autocomplete="off" .value=${this.oidc} @input=${(e: Event) => { this.oidc = (e.target as HTMLInputElement).value; }}>
      <p class="hint">${icon("ShieldCheck", 13)} ${t("orgs.oidc_hint")}</p></div>` : nothing;
  }

  private addPanel(): TemplateResult {
    return html`<form class="add" @submit=${this.create} aria-label=${t("orgs.add_group")}>
      <div><label class="label" for="gname">${t("orgs.group_name")}</label>
        <input id="gname" required maxlength="100" autocomplete="off" .value=${this.name} @input=${(e: Event) => { this.name = (e.target as HTMLInputElement).value; }}></div>
      ${this.ssoField()}
      <div class="foot">
        <button type="button" class="ghost" @click=${this.closeAdd}>${t("doc.cancel")}</button>
        <button type="submit" ?disabled=${!this.name.trim() || this.busy}>${icon("Plus", 14)} ${t("orgs.add_group")}</button>
      </div>
    </form>`;
  }

  private membersPanel(g: Group): TemplateResult {
    const others = this.members.filter((m) => !g.members.some((x) => x.userId === m.userId));
    return html`<div class="panel" aria-label=${t("ol.members_of", { name: g.name })}>
      <div><span class="label">${t("ol.members_of", { name: g.name })}</span>
        <div class="tags">${g.members.length ? g.members.map((m) => html`<span class="chip ${m.role === "oidc" ? "plain" : ""}">${m.name}
          ${m.role === "oidc" ? html`<span title=${t("orgs.from_oidc")}>${icon("ShieldCheck", 12)}</span>`
            : this.manage ? html`<button type="button" aria-label=${t("orgs.remove_from_group", { name: m.name })} @click=${() => this.leave(g, m)}>${icon("X", 13)}</button>` : nothing}</span>`)
          : html`<span class="hint">${t("orgs.group_empty")}</span>`}</div></div>
      ${this.manage && others.length ? html`<div><label class="label" for="join">${t("ol.add_person")}</label>
        <select id="join" @change=${(e: Event) => {
          const sel = e.target as HTMLSelectElement;
          const m = others.find((x) => x.userId === sel.value);
          sel.value = "";
          if (m) this.join(g, m);
        }}><option value="">${t("orgs.add_to_group")}</option>${others.map((m) => html`<option value=${m.userId}>${m.name} · ${m.email}</option>`)}</select></div>` : nothing}
      <div class="foot"><button type="button" class="ghost" @click=${() => { this.open = ""; }}>${t("files.close")}</button></div>
    </div>`;
  }

  private editPanel(g: Group): TemplateResult {
    return html`<form class="panel" @submit=${(e: SubmitEvent) => this.saveGroup(e, g)} aria-label=${t("ol.edit_group", { name: g.name })}>
      <div><label class="label" for="gname">${t("orgs.group_name")}</label>
        <input id="gname" required maxlength="100" .value=${this.name} @input=${(e: Event) => { this.name = (e.target as HTMLInputElement).value; }}></div>
      ${this.ssoField()}
      <div class="foot">
        <button type="button" class="ghost" @click=${() => { this.open = ""; }}>${t("doc.cancel")}</button>
        <button type="submit" ?disabled=${!this.name.trim()}>${t("doc.save")}</button>
      </div>
    </form>`;
  }

  private row(g: Group): TemplateResult {
    if (this.confirming === g.id) return this.confirmRow(t("ol.delete_q", { name: g.name }), t("ol.delete_text"), t("ol.delete"), () => this.deleteGroup(g));
    const names = g.members.map((m) => m.name);
    const who = names.length ? (names.length > 3 ? t("ol.names_more", { names: names.slice(0, 3).join(", "), n: names.length - 3 }) : names.join(", ")) : t("orgs.group_empty");
    const panel = this.open === `${g.id}:members` ? this.membersPanel(g) : this.open === `${g.id}:edit` ? this.editPanel(g) : nothing;
    return html`<li class="row">
      <span class="lead" aria-hidden="true">${icon("Users", 18)}</span>
      <span class="who"><b>${g.name}${g.oidcGroup ? html`<span class="tag" title=${t("orgs.oidc_hint")}>${icon("ShieldCheck", 11)} ${g.oidcGroup}</span>` : nothing}</b>
        <span class="sub">${who}</span></span>
      <span class="wrap r"><button type="button" class="role" aria-expanded=${String(this.open === `${g.id}:members`)} @click=${() => this.show(g, "members")}>
        ${icon("Users", 14)} ${t("gl.members", { n: g.members.length })}<span class="chev">${icon("ChevronDown", 14)}</span></button></span>
      ${this.manage ? this.moreMenu(`more:${g.id}`, t("ml.more", { name: g.name }), html`
        ${this.menuItem("Users", t("ol.edit_members"), () => void this.show(g, "members"))}
        ${this.menuItem("Pencil", this.sso ? t("ol.rename_sso") : t("ol.rename"), () => void this.show(g, "edit"))}
        <hr role="separator">
        ${this.menuItem("Trash2", t("ol.delete"), () => void this.askConfirm(g.id), { bad: true })}`) : html`<span></span>`}
    </li>${panel === nothing ? nothing : html`<li>${panel}</li>`}`;
  }

  render() {
    return html`<section class="scard">
      ${this.head(t("orgs.groups"), this.groups.length, { add: this.manage ? t("orgs.add_group") : undefined, intro: t("orgs.groups_intro") })}
      ${this.adding ? this.addPanel() : nothing}
      <ul class="list">${this.groups.length ? this.groups.map((g) => this.row(g)) : html`<li class="empty">${t("ol.no_groups")}</li>`}</ul>
      <slot></slot>
    </section>`;
  }
}
customElements.define("phx-org-group-list", PhxOrgGroupList);
