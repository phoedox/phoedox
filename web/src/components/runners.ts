// Runners of the coding agent (ADR-0094, hand-off through Phoedox): owners
// add one, copy its token once and start phoedox-runner with it; the list
// shows which runners are online and whether they allow commands.

import { LitElement, css, html, nothing } from "lit";
import { ApiError, api } from "../api";
import { formatDate, t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";
import { toast } from "./toasts";

interface RunnerInfo { id: string; name: string; online: boolean; commands: boolean; version?: string; hostname?: string; lastSeen?: string; token?: string }

export class PhxRunners extends LitElement {
  static properties = { project: {}, owner: { type: Boolean }, list: { state: true }, fresh: { state: true }, busy: { state: true } };
  static styles = [base, css`
    :host { display: block; max-width: 760px; }
    ul { list-style: none; padding: 0; margin: 10px 0; display: grid; gap: 8px; }
    li { display: flex; gap: 10px; align-items: center; padding: 10px 12px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); background: var(--surface); }
    li .t { flex: 1; min-width: 0; display: grid; gap: 2px; }
    li small { color: var(--muted); font-size: 12px; }
    .on { color: var(--good); } .off { color: var(--muted); }
    form { display: flex; gap: 8px; align-items: end; flex-wrap: wrap; }
    form label { flex: 1; min-width: 200px; }
    .token { display: grid; gap: 6px; padding: 12px; border-radius: calc(var(--radius) * 1.25); background: var(--surface2); font-size: 13.5px; margin-top: 8px; }
    .token pre { margin: 0; padding: 8px 10px; border-radius: var(--radius); background: var(--bg); border: 1px solid var(--line); font: 12.5px/1.5 var(--font-mono); white-space: pre-wrap; word-break: break-all; }
    .muted { color: var(--muted); font-size: 13px; }
  `];
  project = "";
  owner = false;
  list: RunnerInfo[] = [];
  fresh?: RunnerInfo;
  busy = false;
  private timer?: number;

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.timer);
  }

  private async load() {
    clearTimeout(this.timer);
    this.list = (await api<RunnerInfo[]>("GET", `/projects/${this.project}/runners`).catch(() => [])) ?? [];
    // While a new runner is waiting to come online, look again.
    if (this.fresh && !this.list.find((r) => r.id === this.fresh?.id)?.online) this.timer = window.setTimeout(() => void this.load(), 5000);
  }

  private async add(e: SubmitEvent) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const name = String(new FormData(form).get("name") ?? "").trim();
    this.busy = true;
    try {
      this.fresh = await api<RunnerInfo>("POST", `/projects/${this.project}/runners`, { name });
      form.reset();
      await this.load();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private async removeRunner(r: RunnerInfo) {
    if (!confirm(t("runner.remove_confirm", { name: r.name }))) return;
    try {
      await api("DELETE", `/projects/${this.project}/runners/${r.id}`);
      if (this.fresh?.id === r.id) this.fresh = undefined;
      await this.load();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  }

  private copy(text: string) {
    void navigator.clipboard?.writeText(text).then(() => toast(t("code.copied")));
  }

  render() {
    const cmd = this.fresh?.token
      ? `docker run -d --name phoedox-runner \\\n  -e PHOEDOX_URL=${location.origin} \\\n  -e PHOEDOX_RUNNER_TOKEN=${this.fresh.token} \\\n  ghcr.io/phoedox/phoedox-runner:main`
      : "";
    return html`<p class="muted">${t("runner.intro")}</p>
      ${this.list.length ? html`<ul>${this.list.map((r) => html`<li>
        <span class=${r.online ? "on" : "off"}>${icon(r.online ? "CircleCheck" : "CircleDashed", 16)}</span>
        <span class="t"><b>${r.name}</b>
          <small>${r.online ? t("runner.online") : r.lastSeen ? t("runner.seen", { date: formatDate(r.lastSeen) }) : t("runner.never")}
            ${r.hostname ? ` · ${r.hostname}` : ""}${r.version ? ` · ${r.version}` : ""} · ${t(r.commands ? "runner.commands_on" : "runner.commands_off")}</small></span>
        ${this.owner ? html`<button class="ghost icon danger" title=${t("runner.remove")} aria-label=${t("runner.remove")} @click=${() => this.removeRunner(r)}>${icon("Trash2", 15)}</button>` : nothing}
      </li>`)}</ul>` : html`<p class="muted">${t("runner.none")}</p>`}
      ${this.fresh?.token ? html`<div class="token" role="status">
        <b>${icon("KeyRound", 14)} ${t("runner.token_once")}</b>
        <pre>${cmd}</pre>
        <span class="muted">${t("runner.token_hint")}</span>
        <div><button class="ghost" @click=${() => this.copy(cmd)}>${icon("Copy", 13)} ${t("runner.copy")}</button></div>
      </div>` : nothing}
      ${this.owner ? html`<form @submit=${this.add}>
        <label class="field">${t("runner.name")}<input name="name" required maxlength="80" placeholder=${t("runner.name_ph")}></label>
        <button ?disabled=${this.busy}>${icon("Plus", 14)} ${t("runner.add")}</button>
      </form>` : nothing}`;
  }
}
customElements.define("phx-runners", PhxRunners);
