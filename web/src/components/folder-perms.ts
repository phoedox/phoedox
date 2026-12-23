import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, type Group, type OrgDetail, type Project } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";
import { toast } from "./toasts";

/** A folder rule (ADR-0093): a person, a group or everyone; role none, reader or editor. */
export interface FolderRule { id: string; folder: string; userId?: string; groupId?: string; name?: string; email?: string; role: "none" | "reader" | "editor" }
interface RulesView { rules: FolderRule[]; available: boolean }

const ROLES = ["none", "reader", "editor"] as const;

/** Who sees and edits the pages of a folder (owners). Rules are inherited by
 * sub-folders; the deepest rule wins, a page's own sharing wins over all. */
export class PhxFolderPerms extends LitElement {
  static properties = { project: { attribute: false }, folder: {}, view: { state: true }, groups: { state: true }, who: { state: true }, busy: { state: true } };
  static styles = [base, css`
    dialog { width: min(560px, calc(100vw - 32px)); padding: 0; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.75); background: var(--surface); color: var(--fg);
      box-shadow: 0 24px 80px color-mix(in srgb, var(--shade) 25%, transparent); transition: opacity var(--dur) var(--ease-out), transform var(--dur) var(--ease-out), overlay var(--dur) allow-discrete, display var(--dur) allow-discrete;
      @starting-style { opacity: 0; transform: scale(.97); } }
    dialog:not([open]) { opacity: 0; transform: scale(.97); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 40%, transparent); }
    header { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--line); }
    header h2 { font-size: 17px; margin-right: auto; overflow-wrap: anywhere; }
    .body { padding: 14px 16px 18px; display: grid; gap: 14px; }
    p.hint { margin: 0; font-size: 13px; color: var(--muted); }
    p.lock { margin: 0; font-size: 13px; padding: 8px 10px; border-radius: var(--radius); background: var(--surface2); }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
    li { display: flex; gap: 8px; align-items: center; font-size: 14px; }
    li .who { margin-right: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; display: flex; gap: 6px; align-items: center; }
    li .who small { color: var(--muted); }
    li select { width: auto; }
    li button { padding: 3px 8px; }
    form { display: flex; gap: 6px; flex-wrap: wrap; align-items: end; }
    form .field { flex: 1; min-width: 140px; }
    form select { width: auto; }
    .none { color: var(--bad); }
    @media (prefers-reduced-motion: reduce) { dialog, dialog:not([open]) { transform: none; @starting-style { opacity: 0; transform: none; } } }
  `];
  project?: Project;
  folder = "";
  view?: RulesView;
  groups: Group[] = [];
  who: "everyone" | "person" | "group" = "person";
  busy = false;

  async open(folder: string) {
    this.folder = folder;
    this.view = undefined;
    await this.updateComplete;
    this.renderRoot.querySelector("dialog")!.showModal();
    const p = this.project!;
    this.view = await api<RulesView>("GET", `/projects/${p.slug}/folder-rules?folder=${encodeURIComponent(folder)}`).catch(() => ({ rules: [], available: false }));
    if (p.orgId && !this.groups.length) {
      this.groups = (await api<OrgDetail>("GET", `/orgs/${p.orgId}`).catch(() => undefined))?.groups ?? [];
    }
  }

  private async put(body: Record<string, string>) {
    this.busy = true;
    try {
      this.view = await api<RulesView>("PUT", `/projects/${this.project!.slug}/folder-rules`, { folder: this.folder, ...body });
      this.dispatchEvent(new CustomEvent("changed", { bubbles: true, composed: true }));
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private add(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const role = String(f.get("role"));
    if (this.who === "person") void this.put({ email: String(f.get("email") ?? "").trim(), role });
    else if (this.who === "group") void this.put({ group: String(f.get("group") ?? ""), role });
    else void this.put({ role });
    (e.target as HTMLFormElement).reset();
  }

  private rule(r: FolderRule) {
    const who: Record<string, string> = r.userId ? { email: r.email ?? "" } : r.groupId ? { group: r.groupId } : {};
    const label = r.userId ? r.name || r.email : r.groupId ? r.name : t("folderperm.everyone");
    return html`<li>
      <span class="who">${icon(r.userId ? "User" : r.groupId ? "Users" : "Globe", 14)} ${label}${r.userId && r.email ? html` <small>${r.email}</small>` : nothing}</span>
      <select aria-label=${t("folderperm.role")} class=${r.role === "none" ? "none" : ""} ?disabled=${this.busy}
        @change=${(e: Event) => this.put({ ...who, role: (e.target as HTMLSelectElement).value })}>
        ${ROLES.map((x) => html`<option value=${x} ?selected=${x === r.role} ?disabled=${!this.view?.available && x !== r.role}>${t(`folderperm.role_${x}`)}</option>`)}
      </select>
      <button class="ghost" aria-label=${t("folderperm.remove", { name: label ?? "" })} ?disabled=${this.busy} @click=${() => this.put({ ...who, role: "" })}>${icon("X", 13)}</button>
    </li>`;
  }

  render() {
    const v = this.view;
    return html`<dialog aria-labelledby="fp-t" @click=${(e: MouseEvent) => e.target === e.currentTarget && (e.currentTarget as HTMLDialogElement).close()}>
      <header><h2 id="fp-t">${icon("FolderLock", 18)} ${t("folderperm.title", { folder: this.folder })}</h2>
        <button class="ghost" aria-label=${t("ai_providers.close")} @click=${() => this.renderRoot.querySelector("dialog")!.close()}>${icon("X", 16)}</button></header>
      <div class="body">
        <p class="hint">${t("folderperm.hint")}</p>
        ${!v ? html`<p class="hint">…</p>` : html`
          ${v.rules.length ? html`<ul>${v.rules.map((r) => this.rule(r))}</ul>` : html`<p class="hint">${t("folderperm.none_yet")}</p>`}
          ${v.available ? html`<form @submit=${this.add}>
            <label class="field">${t("folderperm.who")}<select @change=${(e: Event) => (this.who = (e.target as HTMLSelectElement).value as typeof this.who)}>
              <option value="person" ?selected=${this.who === "person"}>${t("folderperm.person")}</option>
              ${this.groups.length ? html`<option value="group" ?selected=${this.who === "group"}>${t("folderperm.group")}</option>` : nothing}
              <option value="everyone" ?selected=${this.who === "everyone"}>${t("folderperm.everyone")}</option></select></label>
            ${this.who === "person" ? html`<label class="field">${t("folderperm.email")}<input name="email" type="email" required autocomplete="off"></label>` : nothing}
            ${this.who === "group" ? html`<label class="field">${t("folderperm.group")}<select name="group">${this.groups.map((g) => html`<option value=${g.id}>${g.name}</option>`)}</select></label>` : nothing}
            <label class="field">${t("folderperm.role")}<select name="role">${ROLES.map((x) => html`<option value=${x} ?selected=${x === "reader"}>${t(`folderperm.role_${x}`)}</option>`)}</select></label>
            <button ?disabled=${this.busy}>${icon("Plus", 14)} ${t("folderperm.add")}</button>
          </form>` : html`<p class="lock">${icon("Lock", 13)} ${t("folderperm.license")}</p>`}`}
      </div>
    </dialog>`;
  }
}
customElements.define("phx-folder-perms", PhxFolderPerms);
