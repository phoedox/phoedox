// Defaults for new projects (ADR-0132): a person sets them for their
// personal projects (personal settings), an organization's admins for the
// organization's projects (organization page). Every change saves at once.

import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, projectFeatures } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { contentLocales, languageName } from "../languages";
import { base } from "./shared";
import { pageHead, scard, settingsUI, srow, sswitch } from "./settings-ui";
import { toast } from "./toasts";

export interface ProjectDefaults {
  features: string[];
  commentsOff: boolean;
  attachmentsOff: boolean;
  aiWriteMode: string;
  visibility: string;
  mainLocale: string;
  locales: string[];
}
interface View { defaults: ProjectDefaults; set: boolean }

const AI_MODES = ["off", "read", "suggest", "direct"] as const;

export class PhxProjectDefaults extends LitElement {
  static properties = { scope: {}, org: {}, admin: { type: Boolean }, view: { state: true }, busy: { state: true } };
  static styles = [base, settingsUI, css`
    :host { display: block; }
    .checks { display: flex; flex-wrap: wrap; gap: 6px 14px; justify-content: flex-end; }
    .checks label { display: inline-flex; gap: 6px; align-items: center; font-size: 14px; }
    .checks input { width: auto; margin: 0; }
    .note { color: var(--muted); font-size: 13px; margin: 0 0 14px; display: flex; gap: 6px; align-items: center; }
    .foot { display: flex; justify-content: flex-end; }
  `];
  /** "me" (personal settings) or "org" (with org = its slug). */
  scope: "me" | "org" = "me";
  org = "";
  /** Organization admin: may change the organization's defaults. */
  admin = false;
  view?: View;
  busy = false;
  private loaded = "";

  private get url() {
    return this.scope === "org" ? `/orgs/${this.org}/project-defaults` : "/me/project-defaults";
  }

  private get canEdit() {
    return this.scope === "me" || this.admin;
  }

  willUpdate() {
    const key = `${this.scope}:${this.org}`;
    if (this.loaded === key || (this.scope === "org" && !this.org)) return;
    this.loaded = key;
    api<View>("GET", this.url).then((v) => (this.view = v)).catch(() => undefined);
  }

  private async save(changes: Partial<ProjectDefaults>, done = t("settings.saved")) {
    if (!this.view || this.busy) return;
    const next = { ...this.view.defaults, ...changes };
    this.busy = true;
    try {
      this.view = await api<View>("PUT", this.url, next);
      toast(done);
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private setVisibility(v: string) {
    if (v === "public" && !confirm(t("pdef.public_confirm"))) {
      this.requestUpdate(); // puts the radio back
      return;
    }
    void this.save({ visibility: v === "private" ? "" : v });
  }

  render() {
    const v = this.view;
    if (!v) return html`<p class="muted">${t("app.loading")}</p>`;
    const d = v.defaults;
    const off = !this.canEdit || this.busy;
    const vis = d.visibility || "private";
    const visChoices = this.scope === "org" ? ["private", "org", "public"] : ["private", "public"];
    const ai = d.aiWriteMode || "suggest";
    return html`
      ${this.scope === "me" ? pageHead(t("pdef.title"), t("pdef.intro_me")) : html`<p class="note">${t("pdef.intro_org")}</p>`}
      ${!this.canEdit ? html`<p class="note">${icon("Lock", 13)} ${t("pdef.readonly")}</p>` : nothing}
      ${scard(t("settings.features"), t("pdef.tabs_hint"), projectFeatures.filter((x) => x !== "model").map((x) =>
        srow(t(`feature.${x}` as any), t(`sx.p.feature.${x}` as any), sswitch(d.features.includes(x), t(`feature.${x}` as any),
          (on) => void this.save({ features: on ? [...d.features, x] : d.features.filter((f) => f !== x) }), off))))}
      ${scard(t("sx.p.page_sections"), t("sx.p.page_sections_hint"), html`
        ${srow(t("sx.p.comments_on"), t("sx.p.comments_on_help"), sswitch(!d.commentsOff, t("sx.p.comments_on"), (on) => void this.save({ commentsOff: !on }), off))}
        ${srow(t("sx.p.attachments_on"), t("sx.p.attachments_on_help"), sswitch(!d.attachmentsOff, t("sx.p.attachments_on"), (on) => void this.save({ attachmentsOff: !on }), off))}`)}
      ${scard(t("pdef.ai"), "", html`<div class="choices" role="radiogroup" aria-label=${t("pdef.ai")}>
        ${AI_MODES.map((m) => html`<label class="choice"><input type="radio" name=${`pdef-ai-${this.scope}`} value=${m} .checked=${ai === m} ?disabled=${off}
          @change=${() => void this.save({ aiWriteMode: m })}><b>${t(`settings.ai_mode.${m}`)}</b><span>${t(`sx.p.ai.${m}`)}</span></label>`)}</div>`)}
      ${scard(t("pdef.visibility"), t("pdef.visibility_hint"), html`<div class="choices" role="radiogroup" aria-label=${t("pdef.visibility")}>
        ${visChoices.map((c) => html`<label class="choice"><input type="radio" name=${`pdef-vis-${this.scope}`} value=${c} .checked=${vis === c} ?disabled=${off}
          @change=${() => this.setVisibility(c)}><b>${t(`visibility.${c}` as never)}</b><span>${t(`visibility.${c}_hint` as never)}</span></label>`)}</div>`)}
      ${scard(t("settings.languages"), t("settings.languages_hint"), html`
        ${srow(t("settings.main_locale"), t("sx.p.main_locale_help"), html`<select ?disabled=${off} aria-label=${t("settings.main_locale")}
            @change=${(e: Event) => { const m = (e.target as HTMLSelectElement).value; void this.save({ mainLocale: m, locales: m ? d.locales.filter((l) => l !== m) : [] }); }}>
            <option value="" ?selected=${!d.mainLocale}>${t("settings.single_language")}</option>
            ${contentLocales.map((c) => html`<option value=${c} ?selected=${d.mainLocale === c}>${languageName(c)}</option>`)}
          </select>`)}
        ${d.mainLocale ? srow(t("settings.locales"), t("sx.p.locales_help"), html`<div class="checks">${contentLocales.filter((c) => c !== d.mainLocale).map((c) => html`
          <label><input type="checkbox" .checked=${d.locales.includes(c)} ?disabled=${off}
            @change=${(e: Event) => void this.save({ locales: (e.target as HTMLInputElement).checked ? [...d.locales, c] : d.locales.filter((l) => l !== c) })}> ${languageName(c)}</label>`)}</div>`) : nothing}`)}
      ${v.set && this.canEdit ? html`<div class="foot"><button class="ghost" ?disabled=${this.busy}
        @click=${() => void this.save({ features: [], commentsOff: false, attachmentsOff: false, aiWriteMode: "", visibility: "", mainLocale: "", locales: [] }, t("pdef.reset_done"))}>
        ${icon("RotateCcw", 14)} ${t("pdef.reset")}</button></div>` : nothing}`;
  }
}
customElements.define("phx-project-defaults", PhxProjectDefaults);
