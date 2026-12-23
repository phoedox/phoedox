// An organization's binding AI instructions (ADR-0094): its own text,
// edited here by its admins, and the pages of its projects that are marked
// binding for the whole organization (with links). Below, the default
// budget of a coding agent's run for its projects.

import { LitElement, css, html, nothing } from "lit";
import { ApiError, api } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";
import { toast } from "./toasts";

interface BindingPage { ref: string; title: string; scope: string; version: number; url: string }
interface OrgInstructions { text: string; pages: BindingPage[]; canEdit: boolean }
interface RunDefaults { budgetCents: number; instance: number; canEdit: boolean }

export class PhxOrgInstructions extends LitElement {
  static properties = { org: {}, data: { state: true }, run: { state: true }, busy: { state: true }, dirty: { state: true } };
  static styles = [base, css`
    :host { display: block; }
    textarea { width: 100%; min-height: 180px; font: 13.5px/1.5 var(--font-mono); resize: vertical; }
    ul { list-style: none; padding: 0; margin: 8px 0; display: grid; gap: 4px; }
    li { display: flex; gap: 8px; align-items: center; font-size: 14px; }
    li small, .muted { color: var(--muted); font-size: 13px; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px; }
    pre.read { white-space: pre-wrap; margin: 0; padding: 10px 12px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); background: var(--surface); font-size: 13.5px; }
    h3 { font-size: 14px; margin: 14px 0 4px; }
    input.budget { width: 120px; }
  `];
  org = "";
  data?: OrgInstructions;
  run?: RunDefaults;
  busy = false;
  dirty = false;
  private loaded = "";

  willUpdate() {
    if (!this.org || this.loaded === this.org) return;
    this.loaded = this.org;
    void this.load();
  }

  private async load() {
    this.data = (await api<OrgInstructions>("GET", `/orgs/${this.org}/ai-instructions`).catch(() => undefined)) ?? undefined;
    this.run = (await api<RunDefaults>("GET", `/orgs/${this.org}/run-defaults`).catch(() => undefined)) ?? undefined;
  }

  private async save() {
    const text = (this.renderRoot.querySelector("textarea") as HTMLTextAreaElement).value;
    this.busy = true;
    try {
      this.data = await api<OrgInstructions>("PUT", `/orgs/${this.org}/ai-instructions`, { text });
      this.dirty = false;
      toast(t("orginst.saved"));
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private async saveBudget(e: SubmitEvent) {
    e.preventDefault();
    const v = String(new FormData(e.target as HTMLFormElement).get("budget") ?? "").trim();
    try {
      this.run = await api<RunDefaults>("PUT", `/orgs/${this.org}/run-defaults`, { budgetCents: v ? Math.round(Number(v) * 100) : 0 });
      toast(t("orginst.saved"));
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  }

  render() {
    const d = this.data;
    if (!d) return nothing;
    const r = this.run;
    return html`<p class="muted">${t("orginst.intro")}</p>
      ${d.canEdit ? html`<textarea .value=${d.text} placeholder=${t("orginst.placeholder")} aria-label=${t("orginst.title")} @input=${() => (this.dirty = true)}></textarea>
        <div class="row"><button ?disabled=${this.busy || !this.dirty} @click=${this.save}>${t("doc.save")}</button></div>`
        : d.text ? html`<pre class="read">${d.text}</pre>` : html`<p class="muted">${t("orginst.none")}</p>`}
      <h3>${t("orginst.pages")}</h3>
      ${d.pages.length ? html`<ul>${d.pages.map((p) => html`<li>${icon("ShieldCheck", 14)} <a href=${p.url}>${p.title}</a> <small>${p.ref} · v${p.version}</small></li>`)}</ul>`
        : html`<p class="muted">${t("orginst.no_pages")}</p>`}
      ${r ? html`<h3>${t("orginst.run_budget")}</h3>
        ${r.canEdit ? html`<form class="row" @submit=${this.saveBudget}>
            <input class="budget" name="budget" type="number" min="0.01" max="1000" step="0.01" .value=${r.budgetCents ? (r.budgetCents / 100).toFixed(2) : ""}
              placeholder=${(r.instance / 100).toFixed(2)} aria-label=${t("orginst.run_budget")}> US$ <button class="ghost">${t("doc.save")}</button></form>`
          : html`<p>${((r.budgetCents || r.instance) / 100).toFixed(2)} US$</p>`}
        <p class="muted">${t("orginst.run_budget_hint", { instance: (r.instance / 100).toFixed(2) })}</p>` : nothing}`;
  }
}
customElements.define("phx-org-instructions", PhxOrgInstructions);
