import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { ApiError, api, type Member } from "../api";
import { formatDay, t } from "../i18n";
import { icon } from "../icon";
import { userAvatar } from "../pictures";
import { base } from "./shared";
import { settingsUI } from "./settings-ui";
import { toast } from "./toasts";
import type { CustomRole } from "./org-roles";
import { ACCESS_PRESETS, accessUntil, dayAfter, isEmail, splitEmails, type Access } from "../members";

/** A role a person can get: built-in or the organization's own ("role:<id>"). */
export interface RoleChoice { value: string; name: string; desc: string; icon: string }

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
export class PhxMemberList extends LitElement {
  static properties = {
    project: {}, members: { attribute: false }, customRoles: { attribute: false }, manage: { type: Boolean }, me: {},
    adding: { state: true }, emails: { state: true }, draft: { state: true }, role: { state: true }, access: { state: true }, picked: { state: true },
    busy: { state: true }, failed: { state: true }, menu: { state: true }, confirming: { state: true }, filter: { state: true },
  };
  static styles = [base, settingsUI, css`
    :host { display: block; }
    .scard > header { align-items: center; gap: 10px; }
    header h2 { flex: 1; }
    header h2 .n { color: var(--muted); font-weight: 500; font-variant-numeric: tabular-nums; margin-left: 4px; }
    .filter { display: flex; align-items: center; gap: 6px; padding: 0 8px; border: 1px solid var(--line); border-radius: 8px; width: 200px; color: var(--muted); }
    .filter input { border: 0; background: none; padding: 6px 0; min-width: 0; flex: 1; box-shadow: none; }
    .filter:focus-within { border-color: var(--accent); }
    ul { list-style: none; margin: 0; padding: 0 8px 8px; }
    li.row { display: grid; grid-template-columns: 36px minmax(0, 1fr) auto auto; gap: 12px; align-items: center; padding: 8px 10px; border-radius: 10px; }
    @media (hover: hover) and (pointer: fine) { li.row:hover { background: color-mix(in srgb, var(--surface2) 60%, transparent); } }
    .who { min-width: 0; }
    .who b { font-weight: 600; display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center; }
    .who .mail { display: block; color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tag { font-size: 11.5px; font-weight: 600; padding: 1px 7px; border-radius: 99px; background: var(--surface2); color: var(--muted); display: inline-flex; gap: 4px; align-items: center; }
    .tag.guest { background: color-mix(in srgb, var(--signal) 16%, transparent); color: var(--signal); }
    .tag.ended { background: color-mix(in srgb, var(--bad) 14%, transparent); color: var(--bad); }
    .wrap { position: relative; }
    button.role { display: inline-flex; align-items: center; gap: 6px; border: 1px solid transparent; background: none; color: var(--fg); padding: 5px 8px 5px 10px; font-weight: 500; }
    button.role .chev { color: var(--muted); }
    @media (hover: hover) and (pointer: fine) { button.role:not(:disabled):hover { border-color: var(--line); background: var(--surface); } }
    button.role:disabled { opacity: 1; color: var(--muted); cursor: default; }
    span.role { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); padding: 5px 10px; }
    button.more { border: 0; background: none; color: var(--muted); padding: 6px; width: 32px; height: 32px; display: inline-grid; place-items: center; }
    @media (hover: hover) and (pointer: fine) { button.more:hover { background: var(--surface2); color: var(--fg); } }
    /* Opened a few times a day: short, from the trigger corner (ADR-0111). */
    [role="menu"] { position: absolute; right: 0; top: calc(100% + 6px); z-index: 30; min-width: 270px; padding: 6px; display: grid;
      background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: 0 12px 32px rgb(0 0 0 / .16);
      transform-origin: top right; animation: pop var(--dur-fast) var(--ease-out); }
    @keyframes pop { from { opacity: 0; transform: scale(.96); } }
    [role="menu"] button { display: grid; grid-template-columns: 18px 1fr; gap: 1px 10px; text-align: left; border: 0; background: none; color: var(--fg);
      padding: 8px 10px; border-radius: 8px; font-weight: 400; }
    [role="menu"] button .d { grid-column: 2; color: var(--muted); font-size: 12.5px; }
    [role="menu"] button[aria-checked="true"] { color: var(--accent); }
    [role="menu"] button[aria-checked="true"] .t { font-weight: 600; }
    [role="menu"] button.bad { color: var(--bad); }
    [role="menu"] button:focus-visible { outline: none; background: var(--surface2); }
    @media (hover: hover) and (pointer: fine) { [role="menu"] button:not(:disabled):hover { background: var(--surface2); } }
    [role="menu"] hr { border: 0; border-top: 1px solid var(--line); margin: 4px; }
    li.confirm { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 10px; align-items: center; padding: 10px; border-radius: 10px;
      background: color-mix(in srgb, var(--bad) 8%, transparent); }
    li.confirm p { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
    button.solid-bad { background: var(--bad); border-color: var(--bad); color: var(--on-color, #fff); }
    form.add { margin: 0 18px 14px; border: 1px solid var(--line); border-radius: 12px; padding: 14px; display: grid; gap: 14px;
      background: color-mix(in srgb, var(--surface2) 45%, var(--surface)); animation: drop .2s var(--ease-out); }
    @keyframes drop { from { opacity: 0; transform: translateY(-4px); } }
    .label { display: block; font-size: 12.5px; font-weight: 600; color: var(--muted); margin-bottom: 6px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-height: 40px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); cursor: text; }
    .chips:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
    .chips input { border: 0; outline: 0; box-shadow: none; background: none; flex: 1; min-width: 180px; padding: 4px 2px; }
    .chip { display: inline-flex; align-items: center; gap: 2px; padding: 2px 3px 2px 10px; border-radius: 99px; background: var(--surface2); font-size: 13px; max-width: 100%; }
    .chip.bad { background: color-mix(in srgb, var(--bad) 14%, transparent); color: var(--bad); }
    .chip button { border: 0; background: none; color: inherit; padding: 0; width: 22px; height: 22px; border-radius: 50%; display: inline-grid; place-items: center; }
    .chiperr { margin: 6px 0 0; font-size: 12.5px; color: var(--bad); }
    .roles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; }
    .roles label { display: grid; grid-template-columns: 18px 1fr; gap: 2px 8px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); cursor: pointer;
      transition: border-color var(--dur-fast) ease, background-color var(--dur-fast) ease; }
    .roles label:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent-soft) 55%, var(--surface)); }
    .roles label:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
    .roles input { position: absolute; opacity: 0; pointer-events: none; }
    .roles .ico { color: var(--muted); margin-top: 2px; }
    .roles label:has(input:checked) .ico { color: var(--accent); }
    .roles .d { grid-column: 2; font-size: 12.5px; color: var(--muted); }
    .presets { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .presets button { border: 1px solid var(--line); background: var(--surface); color: var(--fg); padding: 4px 11px; border-radius: 99px; font-size: 13px; font-weight: 400; }
    .presets button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); font-weight: 600; }
    .presets input[type=date] { width: auto; padding: 4px 8px; }
    .hint { margin: 6px 0 0; font-size: 12.5px; color: var(--muted); display: flex; gap: 6px; align-items: center; }
    .foot { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: flex-end; }
    .foot .sum { margin-right: auto; color: var(--muted); font-size: 13px; }
    .empty { padding: 12px; color: var(--muted); }
    @media (max-width: 700px) {
      header h2 { flex-basis: 100%; }
      .filter { flex: 1; width: auto; }
      li.row { grid-template-columns: 36px minmax(0, 1fr) auto; }
      li.row .wrap.r { grid-column: 2 / 4; grid-row: 2; justify-self: start; margin-left: -10px; }
      li.confirm { grid-template-columns: 1fr auto; } li.confirm > div { grid-column: 1 / -1; }
    }
    @media (prefers-reduced-motion: reduce) { [role="menu"], form.add { animation-name: fade; } @keyframes fade { from { opacity: 0; } } }
  `];

  project = "";
  members: Member[] = [];
  customRoles: CustomRole[] = [];
  /** The viewer may change members (owners). */
  manage = false;
  /** The viewer's user id (the "You" tag). */
  me = "";
  adding = false;
  emails: string[] = [];
  draft = "";
  role = "reader";
  access: Access = "";
  picked = "";
  busy = false;
  /** Addresses that could not be added, with the reason. */
  failed: Record<string, string> = {};
  /** The open menu: "role:<userId>" or "more:<userId>". */
  menu = "";
  confirming = "";
  filter = "";

  connectedCallback() {
    super.connectedCallback();
    addEventListener("pointerdown", this.outside);
    this.addEventListener("keydown", this.onKey);
  }
  disconnectedCallback() {
    removeEventListener("pointerdown", this.outside);
    this.removeEventListener("keydown", this.onKey);
    super.disconnectedCallback();
  }

  private outside = (e: PointerEvent) => {
    if (this.menu && !e.composedPath().some((n) => n instanceof HTMLElement && n.classList.contains("wrap"))) this.menu = "";
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (this.menu) this.closeMenu();
      else if (this.confirming) this.confirming = "";
      else if (this.adding) this.closeAdd();
      else return;
      e.stopPropagation();
      return;
    }
    if (this.menu && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      const items = [...this.renderRoot.querySelectorAll<HTMLButtonElement>('[role="menu"] button:not(:disabled)')];
      const i = items.indexOf(this.shadowRoot!.activeElement as HTMLButtonElement);
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      e.preventDefault();
    }
  };

  private async openMenu(id: string) {
    this.menu = this.menu === id ? "" : id;
    if (!this.menu) return;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>('[role="menu"] button[aria-checked="true"], [role="menu"] button:not(:disabled)')?.focus();
  }

  private closeMenu() {
    const id = this.menu;
    this.menu = "";
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>(`[data-menu="${id}"]`)?.focus());
  }

  private get roles() { return roleChoices(this.customRoles); }
  private choice(value: string) { return this.roles.find((r) => r.value === value) ?? this.roles[0]; }
  private lastOwner(m: Member) { return m.role === "owner" && !m.expiresAt && this.members.filter((x) => x.role === "owner" && !x.expiresAt).length <= 1; }

  private changed() { this.dispatchEvent(new CustomEvent("changed", { bubbles: true, composed: true })); }

  /** Sets role and end of access in one call (the API takes both). */
  private put(email: string, role: string, until?: string) {
    return api("PUT", `/projects/${this.project}/members`, { email, role, until: until || undefined });
  }

  private async run(fn: () => Promise<unknown>, done?: string, undo?: () => Promise<unknown>) {
    try {
      await fn();
      this.changed();
      if (done) toast(done, "ok", undo ? { label: t("doc.undo"), run: () => void this.run(undo) } : undefined);
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  private setRole(m: Member, value: string) {
    this.closeMenu();
    if (value === roleOf(m)) return;
    // Owners are never guests: making someone owner ends the guest period.
    const until = value === "owner" ? undefined : untilOf(m);
    void this.run(() => this.put(m.email, value, until), t("ml.role_changed", { name: m.name, role: this.choice(value).name }),
      () => this.put(m.email, roleOf(m), untilOf(m)));
  }

  private setUntil(m: Member, until: string) {
    this.closeMenu();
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

  private async askRemove(m: Member) {
    this.menu = "";
    this.confirming = m.userId;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>("li.confirm button.solid-bad")?.focus();
  }

  // ---- add panel ----

  private async openAdd() {
    this.adding = true;
    this.emails = [];
    this.draft = "";
    this.role = "reader";
    this.access = "";
    this.picked = "";
    this.failed = {};
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLInputElement>("#em")?.focus();
  }

  private closeAdd() {
    this.adding = false;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>("button.open")?.focus());
  }

  private take(text = this.draft) {
    const add = splitEmails(text).filter((e) => !this.emails.some((x) => x.toLowerCase() === e.toLowerCase()));
    if (add.length) this.emails = [...this.emails, ...add];
    this.draft = "";
  }

  private problem(e: string): string {
    if (!isEmail(e)) return t("ml.not_email");
    if (this.members.some((m) => m.email.toLowerCase() === e.toLowerCase())) return t("ml.already_member");
    return this.failed[e] ?? "";
  }

  private onDraftKey(e: KeyboardEvent) {
    const input = e.target as HTMLInputElement;
    if ((e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === "Tab" && input.value.trim())) && input.value.trim()) {
      e.preventDefault();
      this.take(input.value);
      input.value = "";
    } else if (e.key === "Backspace" && !input.value && this.emails.length) {
      this.emails = this.emails.slice(0, -1);
    }
  }

  private get until() { return this.role === "owner" ? "" : accessUntil(this.access, this.picked); }

  private async submit(e: SubmitEvent) {
    e.preventDefault();
    const input = this.renderRoot.querySelector<HTMLInputElement>("#em");
    if (input?.value.trim()) { this.take(input.value); input.value = ""; }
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
    const errs = this.emails.filter((x) => this.problem(x));
    const dateMissing = this.access === "date" && !this.picked && !owner;
    return html`<form class="add" @submit=${this.submit} novalidate aria-label=${t("ml.add_title")}>
      <div><label class="label" for="em">${t("ml.people")}</label>
        <div class="chips" @click=${(e: Event) => { if ((e.target as HTMLElement).classList.contains("chips")) this.renderRoot.querySelector<HTMLInputElement>("#em")?.focus(); }}>
          ${this.emails.map((x, i) => {
            const p = this.problem(x);
            return html`<span class="chip ${p ? "bad" : ""}" title=${p || nothing}>${x}<button type="button" aria-label=${t("ml.remove_address", { email: x })}
              @click=${() => { this.emails = this.emails.filter((_, j) => j !== i); }}>${icon("X", 13)}</button></span>`;
          })}
          <input id="em" type="email" autocomplete="off" .value=${this.draft} placeholder=${this.emails.length ? "" : t("ml.people_placeholder")}
            @keydown=${this.onDraftKey} @input=${(e: Event) => { this.draft = (e.target as HTMLInputElement).value; }}
            @paste=${(e: ClipboardEvent) => { e.preventDefault(); this.take(this.draft + " " + (e.clipboardData?.getData("text") ?? "")); }}
            @blur=${() => this.draft.trim() && this.take()}>
        </div>
        ${errs.length ? html`${errs.map((x) => html`<p class="chiperr">${this.failed[x] ?? `${x}: ${this.problem(x)}`}</p>`)}` : nothing}
      </div>
      <div><span class="label" id="rl">${t("ml.role")}</span>
        <div class="roles" role="radiogroup" aria-labelledby="rl">${this.roles.map((r) => html`<label>
          <input type="radio" name="role" .value=${r.value} .checked=${this.role === r.value} @change=${() => { this.role = r.value; }}>
          ${icon(r.icon, 16)}<b>${r.name}</b><span class="d">${r.desc}</span></label>`)}</div></div>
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
    if (this.confirming === m.userId) {
      return html`<li class="confirm"><div><b>${t("ml.remove_q", { name: m.name })}</b><p>${t("ml.remove_text")}</p></div>
        <button type="button" class="ghost" @click=${() => { this.confirming = ""; }}>${t("doc.cancel")}</button>
        <button type="button" class="solid-bad" @click=${() => this.removeMember(m)}>${t("ml.remove")}</button></li>`;
    }
    const r = this.choice(roleOf(m));
    const name = m.customRoleName && !this.roles.some((x) => x.value === roleOf(m)) ? m.customRoleName : r.name;
    const over = ended(m);
    const last = this.lastOwner(m);
    // An ended guest gets a new end date in ⋯ first; the role alone cannot change.
    const locked = last || over;
    const rm = `role:${m.userId}`, mm = `more:${m.userId}`;
    return html`<li class="row">
      ${userAvatar({ id: m.userId, name: m.name, avatar: m.avatar }, 36)}
      <span class="who"><b>${m.name}${m.userId === this.me ? html`<span class="tag">${t("ml.you")}</span>` : nothing}
        ${m.expiresAt ? html`<span class="tag ${over ? "ended" : "guest"}" title=${t("settings.guest_hint")}>${icon("Clock", 11)} ${t(over ? "ml.ended" : "ml.until", { date: formatDay(m.expiresAt) })}</span>` : nothing}</b>
        <span class="mail">${m.email}</span></span>
      <span class="wrap r">${this.manage
        ? html`<button type="button" class="role" data-menu=${rm} aria-haspopup="menu" aria-expanded=${String(this.menu === rm)} ?disabled=${locked}
            title=${last ? t("validation.last_owner") : over ? t("ml.ended_hint") : t("settings.member_role", { name: m.name })} @click=${() => this.openMenu(rm)}>
            ${icon(r.icon, 14)} ${name}${locked ? nothing : html`<span class="chev">${icon("ChevronDown", 14)}</span>`}</button>
          ${this.menu === rm ? html`<div role="menu" aria-label=${t("settings.member_role", { name: m.name })}>${this.roles.map((x) => html`
            <button type="button" role="menuitemradio" aria-checked=${String(x.value === roleOf(m))} tabindex="-1" @click=${() => this.setRole(m, x.value)}>
              ${x.value === roleOf(m) ? icon("Check", 16) : icon(x.icon, 16)}<span class="t">${x.name}</span><span class="d">${x.desc}</span></button>`)}</div>` : nothing}`
        : html`<span class="role">${icon(r.icon, 14)} ${name}</span>`}</span>
      ${this.manage ? html`<span class="wrap"><button type="button" class="more" data-menu=${mm} aria-haspopup="menu" aria-expanded=${String(this.menu === mm)}
          aria-label=${t("ml.more", { name: m.name })} title=${t("ml.more", { name: m.name })} @click=${() => this.openMenu(mm)}>${icon("Ellipsis", 16)}</button>
        ${this.menu === mm ? html`<div role="menu" aria-label=${t("ml.more", { name: m.name })}>
          ${m.role === "owner" ? nothing : html`${["7", "30", "90"].map((d) => html`<button type="button" role="menuitem" tabindex="-1"
              @click=${() => this.setUntil(m, dayAfter(Number(d)))}>${icon("Clock", 16)}<span class="t">${t("ml.ends_in", { n: d })}</span></button>`)}
            ${m.expiresAt ? html`<button type="button" role="menuitem" tabindex="-1" @click=${() => this.setUntil(m, "")}>${icon("Check", 16)}<span class="t">${t("ml.make_permanent")}</span></button>` : nothing}
            <hr role="separator">`}
          <button type="button" role="menuitem" tabindex="-1" class="bad" ?disabled=${last} title=${last ? t("validation.last_owner") : nothing}
            @click=${() => this.askRemove(m)}>${icon("UserMinus", 16)}<span class="t">${t("ml.remove_from_project")}</span></button>
        </div>` : nothing}</span>` : html`<span></span>`}
    </li>`;
  }

  render() {
    const q = this.filter.trim().toLowerCase();
    const list = q ? this.members.filter((m) => `${m.name} ${m.email}`.toLowerCase().includes(q)) : this.members;
    return html`<section class="scard">
      <header><h2>${t("settings.members")}<span class="n">${this.members.length}</span></h2>
        ${this.members.length > 6 ? html`<label class="filter">${icon("Search", 14)}<input type="search" .value=${this.filter} placeholder=${t("ml.filter")} aria-label=${t("ml.filter")}
          @input=${(e: Event) => { this.filter = (e.target as HTMLInputElement).value; }}></label>` : nothing}
        ${this.manage && !this.adding ? html`<button type="button" class="open" @click=${this.openAdd}>${icon("UserPlus", 14)} ${t("ml.add_members")}</button>` : nothing}
      </header>
      ${this.adding ? this.addPanel() : nothing}
      <ul>${list.length ? list.map((m) => this.row(m)) : html`<li class="empty">${t("ml.no_match", { q: this.filter })}</li>`}</ul>
    </section>`;
  }
}
customElements.define("phx-member-list", PhxMemberList);
