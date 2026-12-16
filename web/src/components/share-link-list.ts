import { html, nothing, type TemplateResult } from "lit";
import { api, shareURL, type ShareLink } from "../api";
import { formatDay, t } from "../i18n";
import { icon } from "../icon";
import { toast } from "./toasts";
import { SettingsList } from "./settings-list";

/** Validity presets in days; 0 = no expiry. */
const VALIDITY = [7, 30, 365, 0];

/**
 * Share links of a project (ADR-0111): one row per link with scope, expiry and
 * last use; revoking asks in the row and cannot be undone (the link is gone).
 * A new link is made in a panel and its address shown once, ready to copy.
 */
export class PhxShareLinkList extends SettingsList {
  static properties = {
    project: {}, links: { attribute: false }, manage: { type: Boolean }, me: {},
    label: { state: true }, days: { state: true }, fresh: { state: true },
  };

  project = "";
  links: ShareLink[] = [];
  /** The viewer is an owner: makes project links and revokes every link. */
  manage = false;
  me = "";
  label = "";
  days = 30;
  /** The link just made, with its token (shown only now). */
  fresh?: ShareLink;

  private nameOf(l: ShareLink) { return l.label || t(l.documentId ? "share.one_doc" : "share.whole_project"); }

  private revoke(l: ShareLink) {
    void this.run(() => api("DELETE", `/projects/${this.project}/share-links/${l.id}`), t("share.revoked"));
  }

  protected openAdd() {
    this.label = "";
    this.days = 30;
    this.fresh = undefined;
    return super.openAdd();
  }

  private async submit(e: SubmitEvent) {
    e.preventDefault();
    this.busy = true;
    let made: ShareLink | undefined;
    const ok = await this.run(async () => { made = await api<ShareLink>("POST", `/projects/${this.project}/share-links`, { label: this.label.trim(), days: this.days }); });
    this.busy = false;
    if (!ok || !made) return;
    this.fresh = made;
    this.adding = false;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>(".fresh button.copy")?.focus();
  }

  private copy() {
    if (!this.fresh?.token) return;
    void navigator.clipboard?.writeText(shareURL(this.fresh.token)).then(() => toast(t("tokens.copied")));
  }

  private addPanel(): TemplateResult {
    return html`<form class="add" @submit=${this.submit} aria-label=${t("sl.add_title")}>
      <div><label class="label" for="lbl">${t("sl.label")}</label>
        <input id="lbl" maxlength="100" autocomplete="off" .value=${this.label} placeholder=${t("share.label")}
          @input=${(e: Event) => { this.label = (e.target as HTMLInputElement).value; }}>
        <p class="hint">${icon("FolderOpen", 13)} ${t("sl.scope_hint")}</p></div>
      <div><span class="label" id="vl">${t("share.validity")}</span>
        <div class="presets" role="group" aria-labelledby="vl">${VALIDITY.map((d) => html`<button type="button" aria-pressed=${String(this.days === d)}
          @click=${() => { this.days = d; }}>${d ? t("share.days", { days: d }) : t("sl.no_expiry")}</button>`)}</div>
        ${this.days ? nothing : html`<p class="hint">${icon("Info", 13)} ${t("sl.no_expiry_hint")}</p>`}</div>
      <div class="foot">
        <button type="button" class="ghost" @click=${this.closeAdd}>${t("doc.cancel")}</button>
        <button type="submit" ?disabled=${this.busy}>${icon("Link", 14)} ${t("share.create_link")}</button>
      </div>
    </form>`;
  }

  private freshPanel(): TemplateResult {
    const url = shareURL(this.fresh!.token!);
    return html`<div class="panel fresh" role="status">
      <div><b>${t("share.created")}</b><p class="hint">${icon("Info", 13)} ${t("sl.once_hint")}</p></div>
      <div class="url"><code>${url}</code>
        <button type="button" class="copy" @click=${this.copy}>${icon("Copy", 14)} ${t("tokens.copy")}</button>
        <button type="button" class="ghost" @click=${() => { this.fresh = undefined; }}>${t("files.close")}</button></div>
    </div>`;
  }

  private row(l: ShareLink): TemplateResult {
    if (this.confirming === l.id) return this.confirmRow(t("sl.revoke_q", { name: this.nameOf(l) }), t("sl.revoke_text"), t("share.revoke"), () => this.revoke(l));
    const mine = this.manage || l.createdBy === this.me;
    const until = l.expiresAt ? t("share.until", { date: formatDay(l.expiresAt) }) : t("share.no_expiry");
    const used = l.lastUsedAt ? t("share.used", { date: formatDay(l.lastUsedAt) }) : t("tokens.never_used");
    const soon = !!l.expiresAt && Date.parse(l.expiresAt) - Date.now() < 3 * 864e5;
    return html`<li class="row">
      <span class="lead" aria-hidden="true">${icon(l.documentId ? "FileText" : "FolderOpen", 18)}</span>
      <span class="who"><b>${this.nameOf(l)}${l.label ? html`<span class="tag">${t(l.documentId ? "share.one_doc" : "share.whole_project")}</span>` : nothing}</b>
        <span class="sub">${used}</span></span>
      <span class="wrap r"><span class="tag ${soon ? "guest" : ""}">${icon(l.expiresAt ? "Clock" : "Infinity", 11)} ${until}</span></span>
      ${mine ? this.moreMenu(`more:${l.id}`, t("ml.more", { name: this.nameOf(l) }),
        this.menuItem("Unlink", t("share.revoke"), () => void this.askConfirm(l.id), { bad: true })) : html`<span></span>`}
    </li>`;
  }

  render() {
    return html`<section class="scard">
      ${this.head(t("share.title"), this.links.length, { add: this.manage ? t("sl.new") : undefined, intro: t("share.intro") })}
      ${this.adding ? this.addPanel() : nothing}
      ${this.fresh?.token ? this.freshPanel() : nothing}
      <ul class="list">${this.links.length ? this.links.map((l) => this.row(l)) : html`<li class="empty">${t("share.none")}</li>`}</ul>
    </section>`;
  }
}
customElements.define("phx-share-link-list", PhxShareLinkList);
