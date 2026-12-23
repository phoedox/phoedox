import { LitElement, css, html, nothing } from "lit";
import { api } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";

/** Result of POST …/ai/model-check. */
interface ModelCheck {
  model: string;
  checked: boolean;
  zdr: boolean;
  blocked: boolean;
  alternatives?: string[];
  suggestions?: string[];
}

/**
 * Checks the chosen default model against the provider's data rules
 * (OpenRouter's zero-data-retention guardrail) and warns when the provider
 * would refuse every request to it. Shows nothing when all is well.
 */
export class PhxModelCheck extends LitElement {
  static properties = { model: {}, org: {}, res: { state: true } };
  model = "";
  org = "";
  res?: ModelCheck;
  private asked = "";

  static styles = [base, css`
    :host { display: block; }
    .note { display: flex; gap: 10px; align-items: flex-start; margin: 10px 0 0; max-width: 620px; padding: 10px 12px; border-radius: calc(var(--radius) * 1.25); font-size: 13.5px; line-height: 1.45;
      background: color-mix(in srgb, var(--signal) 14%, var(--surface)); }
    .note .ico { flex: none; margin-top: 2px; color: var(--signal); }
    code { font: 12px var(--font-mono); }
  `];

  updated() {
    if (this.model === this.asked) return;
    this.asked = this.model;
    this.res = undefined;
    if (!this.model) return;
    const want = this.model;
    const url = this.org ? `/orgs/${encodeURIComponent(this.org)}/ai/model-check` : "/admin/ai/model-check";
    api<ModelCheck>("POST", url, { model: want })
      .then((r) => { if (this.model === want) this.res = r; })
      .catch(() => undefined);
  }

  render() {
    const r = this.res;
    if (!r?.blocked) return nothing;
    const names = (xs: string[]) => html`${xs.map((x, i) => html`${i ? ", " : ""}<code>${x}</code>`)}`;
    return html`<p class="note" role="status">${icon("TriangleAlert", 16)}<span>${t("ai_providers.zdr_blocked")}
      ${r.alternatives?.length ? html` ${t("ai_providers.zdr_alternatives")} ${names(r.alternatives.map((x) => x.split("/").slice(1).join("/")))}.`
        : r.suggestions?.length ? html` ${t("ai_providers.zdr_suggestions")} ${names(r.suggestions)}.` : nothing}</span></p>`;
  }
}

customElements.get("phx-model-check") || customElements.define("phx-model-check", PhxModelCheck);
