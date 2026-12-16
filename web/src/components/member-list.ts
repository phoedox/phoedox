import { html, nothing, type TemplateResult } from "lit";
import { ApiError, api, type Member } from "../api";
import { formatDay, t } from "../i18n";
import { icon } from "../icon";
import { userAvatar } from "../pictures";
import { toast } from "./toasts";
import { SettingsList, type Choice } from "./settings-list";
import type { CustomRole } from "./org-roles";
import { ACCESS_PRESETS, accessUntil, dayAfter, isEmail, type Access } from "../members";

/** A role a person can get: built-in or the organization's own ("role:<id>"). */
export type RoleChoice = Choice;

/** Built-in roles plus the organization's own, each with what it allows. */
export function roleChoices(custom: CustomRole[]): RoleChoice[] {
  return [
    { value: "reader", name: t("settings.role.reader"), desc: t("ml.role_desc.reader"), icon: "Eye" },
    { value: "editor", name: t("settings.role.editor"), desc: t("ml.role_desc.editor"), icon: "Pencil" },
    { value: "owner", name: t("settings.role.owner"), desc: t("ml.role_desc.owner"), icon: "Crown" },
    ...custom.map((r) => ({ value: `role:${r.id}`, name: r.name, desc: t("ml.role_desc.custom", { n: r.permissions.length }), icon: "UserCog" })),
  ];
}

const roleOf = (m: Member) => (m.customRole ? `role:${m.customRole}` : m.role);
const untilOf = (m: Member) => m.expiresAt?.slice(0, 10) || undefined;
const ended = (m: Member) => !!m.expiresAt && Date.parse(m.expiresAt) < Date.now();

/**
 * Project members as one list (ADR-0111): one row per person with the role as
 * a menu and everything else behind ⋯; adding is an inline panel with several
 * addresses, role cards and access presets; removing asks in the row, then
 * offers Undo. Fires "changed" after every change so the page reloads.
 */
export class PhxMemberList extends SettingsList {
  static properties = {
    project: {}, members: { attribute: false }, customRoles: { attribute: false }, manage: { type: Boolean }, me: {},
    role: { state: true }, access: { state: true }, picked: { state: true }, filter: { state: true },
  };

  project = "";
  members: Member[] = [];
  customRoles: CustomRole[] = [];
  /** The viewer may change members (owners). */
  manage = false;
  /** The viewer's user id (the "You" tag). */
  me = "";
  role = "reader";
  access: Access = "";
  picked = "";
  filter = "";

  private get roles() { return roleChoices(this.customRoles); }
  private choice(value: string) { return this.roles.find((r) => r.value === value) ?? this.roles[0]; }
  private lastOwner(m: Member) { return m.role === "owner" && !m.expiresAt && this.members.filter((x) => x.role === "owner" && !x.expiresAt).length <= 1; }

  /** Sets role and end of access in one call (the API takes both). */
  private put(email: string, role: string, until?: string) {
    return api("PUT", `/projects/${this.project}/members`, { email, role, until: until || undefined });
  }

  private setRole(m: Member, value: string) {
    // Owners are never guests: making someone owner ends the guest period.
    const until = value === "owner" ? undefined : untilOf(m);
    void this.run(() => this.put(m.email, value, until), t("ml.role_changed", { name: m.name, role: this.choice(value).name }),
      () => this.put(m.email, roleOf(m), untilOf(m)));
  }

  private setUntil(m: Member, until: string) {
    void this.run(() => this.put(m.email, roleOf(m), until),
      until ? t("ml.access_ends", { name: m.name, date: formatDay(until) }) : t("ml.access_permanent", { name: m.name }),
      () => this.put(m.email, roleOf(m), untilOf(m)));
  }

  private async removeMember(m: Member) {
    this.confirming = "";
    // A guest whose access already ended cannot come back as they were: no Undo.
    await this.run(() => api("DELETE", `/projects/${this.project}/members/${m.userId}`), t("ml.removed", { name: m.name }),
      ended(m) ? undefined : () => this.put(m.email, roleOf(m), untilOf(m)));
  }

  // ---- add panel ----

  protected openAdd() {
    this.emails = [];
    this.draft = "";
    this.role = "reader";
    this.access = "";
    this.picked = "";
    this.failed = {};
    return super.openAdd();
  }

  protected problem(e: string): string {
    if (isEmail(e) && this.members.some((m) => m.email.toLowerCase() === e.toLowerCase())) return t("ml.already_member");
    return super.problem(e);
  }

  private get until() { return this.role === "owner" ? "" : accessUntil(this.access, this.picked); }

  private async submit(e: SubmitEvent) {
    e.preventDefault();
    this.flushDraft();
    const todo = this.emails.filter((x) => !this.problem(x));
    if (!todo.length || (this.access === "date" && !this.picked && this.role !== "owner")) return;
    this.busy = true;
    const failed: Record<string, string> = {};
    const added: string[] = [];
    for (const email of todo) {
      try {
        await this.put(email, this.role, this.until);
        added.push(email);
      } catch (err) {
        failed[email] = err instanceof ApiError ? err.text : t("error.unknown");
      }
    }
    this.busy = false;
    if (added.length) {
      this.changed();
      const role = this.choice(this.role).name;
      const undo = async () => { for (const email of added) { const m = await this.findMember(email); if (m) await api("DELETE", `/projects/${this.project}/members/${m}`); } };
      toast(added.length === 1 ? t("ml.added_one", { email: added[0], role }) : t("ml.added_many", { n: added.length, role }), "ok",
        { label: t("doc.undo"), run: () => void this.run(undo) });
    }
    if (Object.keys(failed).length) {
      // Keep only what failed in the panel, with the reason under it.
      this.emails = Object.keys(failed);
      this.failed = failed;
    } else {
      this.closeAdd();
    }
  }

  private async findMember(email: string) {
    const ms = await api<Member[]>("GET", `/projects/${this.project}/members`).catch(() => []);
    return (ms ?? []).find((m) => m.email.toLowerCase() === email.toLowerCase())?.userId;
  }

  private addPanel(): TemplateResult {
    const valid = this.emails.filter((x) => !this.problem(x));
    const owner = this.role === "owner";
    const until = this.until;
    const dateMissing = this.access === "date" && !this.picked && !owner;
    return html`<form class="add" @submit=${this.submit} novalidate aria-label=${t("ml.add_title")}>
      ${this.chipsField(t("ml.people"))}
      ${this.choiceCards("role", t("ml.role"), this.roles, this.role, (v) => { this.role = v; })}
      <div><span class="label" id="al">${t("ml.access")}</span>
        <div class="presets" role="group" aria-labelledby="al">
          ${ACCESS_PRESETS.map((a) => html`<button type="button" aria-pressed=${String(!owner && this.access === a)} ?disabled=${owner && a !== ""}
            @click=${async () => {
              this.access = a;
              if (a === "date") { await this.updateComplete; this.renderRoot.querySelector<HTMLInputElement>("#pick")?.showPicker?.(); }
            }}>${t(`ml.preset.${a || "permanent"}` as any)}</button>`)}
          ${this.access === "date" && !owner ? html`<input id="pick" type="date" aria-label=${t("ml.preset.date")} min=${dayAfter(1)} .value=${this.picked}
            @change=${(e: Event) => { this.picked = (e.target as HTMLInputElement).value; }}>` : nothing}
        </div>
        ${owner ? html`<p class="hint">${icon("Info", 13)} ${t("ml.owner_permanent")}</p>`
          : until ? html`<p class="hint">${icon("Clock", 13)} ${t("ml.guest_hint", { date: formatDay(until) })}</p>` : nothing}
      </div>
      <div class="foot">
        <span class="sum" aria-live="polite">${valid.length
          ? until ? t("ml.summary_until", { n: valid.length, role: this.choice(this.role).name, date: formatDay(until) }) : t("ml.summary", { n: valid.length, role: this.choice(this.role).name })
          : t("ml.need_address")}</span>
        <button type="button" class="ghost" @click=${this.closeAdd}>${t("doc.cancel")}</button>
        <button type="submit" ?disabled=${!valid.length || this.busy || dateMissing}>${icon("UserPlus", 14)} ${valid.length > 1 ? t("ml.add_n", { n: valid.length }) : t("settings.add_member")}</button>
      </div>
    </form>`;
  }

  // ---- rows ----

  private row(m: Member): TemplateResult {
    if (this.confirming === m.userId) return this.confirmRow(t("ml.remove_q", { name: m.name }), t("ml.remove_text"), t("ml.remove"), () => void this.removeMember(m));
    const r = this.choice(roleOf(m));
    const name = m.customRoleName && !this.roles.some((x) => x.value === roleOf(m)) ? m.customRoleName : r.name;
    const over = ended(m);
    const last = this.lastOwner(m);
    const more = t("ml.more", { name: m.name });
    return html`<li class="row">
      ${userAvatar({ id: m.userId, name: m.name, avatar: m.avatar }, 36)}
      <span class="who"><b>${m.name}${m.userId === this.me ? html`<span class="tag">${t("ml.you")}</span>` : nothing}
        ${m.expiresAt ? html`<span class="tag ${over ? "ended" : "guest"}" title=${t("settings.guest_hint")}>${icon("Clock", 11)} ${t(over ? "ml.ended" : "ml.until", { date: formatDay(m.expiresAt) })}</span>` : nothing}</b>
        <span class="sub">${m.email}</span></span>
      ${this.manage
        // An ended guest gets a new end date in ⋯ first; the role alone cannot change.
        ? this.choiceMenu(`role:${m.userId}`, t("settings.member_role", { name: m.name }), this.roles, roleOf(m), (v) => this.setRole(m, v),
          { shown: name, locked: last ? t("validation.last_owner") : over ? t("ml.ended_hint") : undefined })
        : html`<span class="wrap r"><span class="role">${icon(r.icon, 14)} ${name}</span></span>`}
      ${this.manage ? this.moreMenu(`more:${m.userId}`, more, html`
          ${m.role === "owner" ? nothing : html`${[7, 30, 90].map((d) => this.menuItem("Clock", t("ml.ends_in", { n: d }), () => this.setUntil(m, dayAfter(d))))}
            ${m.expiresAt ? this.menuItem("Check", t("ml.make_permanent"), () => this.setUntil(m, "")) : nothing}
            <hr role="separator">`}
          ${this.menuItem("UserMinus", t("ml.remove_from_project"), () => void this.askConfirm(m.userId), { bad: true, disabled: last ? t("validation.last_owner") : undefined })}`)
        : html`<span></span>`}
    </li>`;
  }

  render() {
    const q = this.filter.trim().toLowerCase();
    const list = q ? this.members.filter((m) => `${m.name} ${m.email}`.toLowerCase().includes(q)) : this.members;
    return html`<section class="scard">
      ${this.head(t("settings.members"), this.members.length, {
        add: this.manage ? t("ml.add_members") : undefined,
        filter: this.members.length > 6 ? { value: this.filter, label: t("ml.filter"), set: (v) => { this.filter = v; } } : undefined,
      })}
      ${this.adding ? this.addPanel() : nothing}
      <ul class="list">${list.length ? list.map((m) => this.row(m)) : html`<li class="empty">${t("ml.no_match", { q: this.filter })}</li>`}</ul>
    </section>`;
  }
}
customElements.define("phx-member-list", PhxMemberList);
