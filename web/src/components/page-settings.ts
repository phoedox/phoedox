import { LitElement, css, html } from "lit";
import { t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";
import "./page-rules";
import "./page-skill";

/** The page settings in a dialog (editors): review and required reading,
 * comments and attachments (ADR-0126), binding for AI and the AI skill. */
export class PhxPageSettings extends LitElement {
  static properties = { project: {}, doc: {}, version: {}, pageTitle: {}, type: {}, shown: { state: true } };
  static styles = [base, css`
    dialog { width: min(600px, calc(100vw - 32px)); max-height: calc(100vh - 48px); padding: 0; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.75); background: var(--surface); color: var(--fg);
      box-shadow: 0 24px 80px color-mix(in srgb, var(--shade) 25%, transparent); transition: opacity var(--dur) var(--ease-out), transform var(--dur) var(--ease-out), overlay var(--dur) allow-discrete, display var(--dur) allow-discrete;
      @starting-style { opacity: 0; transform: scale(.97); } }
    dialog[open] { display: flex; flex-direction: column; }
    dialog:not([open]) { opacity: 0; transform: scale(.97); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 40%, transparent); }
    header { display: flex; align-items: center; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--line); }
    header h2 { font-size: 17px; margin-right: auto; }
    .body { padding: 14px 16px 18px; overflow: auto; }
    .skill { border-top: 1px solid var(--line); padding-top: 14px; margin-top: 14px; }
    @media (prefers-reduced-motion: reduce) { dialog, dialog:not([open]) { transform: none; @starting-style { opacity: 0; transform: none; } } }
  `];
  project = "";
  doc = "";
  version = 0;
  pageTitle = "";
  type = "";
  /** The contents load only once the dialog was opened. */
  shown = false;

  open() {
    this.shown = true;
    void this.updateComplete.then(() => this.renderRoot.querySelector("dialog")!.showModal());
  }

  private close() {
    this.renderRoot.querySelector("dialog")!.close();
  }

  render() {
    return html`<dialog aria-labelledby="t" @click=${(e: MouseEvent) => e.target === e.currentTarget && this.close()}>
      <header><h2 id="t">${t("rules.title")}</h2>
        <button class="ghost" aria-label=${t("files.close")} @click=${this.close}>${icon("X", 16)}</button></header>
      ${this.shown ? html`<div class="body">
        <phx-page-rules mode="panel" .project=${this.project} .doc=${this.doc} .version=${this.version} canEdit></phx-page-rules>
        ${this.type === "markdown" ? html`<div class="skill"><phx-page-skill panel .project=${this.project} .doc=${this.doc} .pageTitle=${this.pageTitle} canEdit></phx-page-skill></div>` : ""}
      </div>` : ""}
    </dialog>`;
  }
}
customElements.define("phx-page-settings", PhxPageSettings);
