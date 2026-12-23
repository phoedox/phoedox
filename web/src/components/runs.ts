import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { ApiError, api } from "../api";
import { formatDate, t, type Key } from "../i18n";
import { icon } from "../icon";
import { renderMarkdown } from "../md";
import { base } from "./shared";
import { toast } from "./toasts";

/** A run of a coding agent (ADR-0104): Phoedox's own or an external tool's. */
export interface AgentRun {
  id: string; projectId: string; handoffId?: string; taskId?: string; entityId?: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled"; source: "phoedox" | "external";
  title?: string; tool?: string; model?: string; steps: number; maxSteps: number; budgetMicros: number; costMicros: number;
  summary?: string; error?: string; createdAt: string; startedAt?: string | null; finishedAt?: string | null;
  results: RunResult[] | null; stopRequestedAt?: string | null; transcriptBytes: number;
}
export interface RunResult { kind: "branch" | "pr" | "commit" | "page" | "file" | "url"; label?: string; url?: string; ref?: string }
export interface RunEvent { id: number; kind: "message" | "tool_call" | "tool_result" | "diff" | "log" | "error" | "status"; role?: string; name?: string; text?: string; data?: unknown; at: string }

export const runLive = (s: AgentRun["status"]) => s === "queued" || s === "running";
const set = (v?: string | null) => !!v && !v.startsWith("0001-");
export const runCost = (r: AgentRun) => `$${(r.costMicros / 1e6).toFixed(2)}`;
const statusIcon = (s: AgentRun["status"]) => (runLive(s) ? "Loader" : s === "done" ? "CircleCheck" : s === "cancelled" ? "CircleStop" : "CircleX");
const resultIcon: Record<RunResult["kind"], string> = { branch: "GitBranch", pr: "GitPullRequest", commit: "GitCommitHorizontal", page: "FileText", file: "Paperclip", url: "Link" };

/** Seconds as "1 h 4 min", "3 min 5 s" or "12 s". */
export function duration(sec: number): string {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min${s ? ` ${s} s` : ""}`;
  return `${s} s`;
}

/** Splits a unified diff into lines with their kind for colouring. */
export function diffLines(text: string): { kind: "add" | "del" | "hunk" | "ctx"; line: string }[] {
  return text.split("\n").map((line) => ({
    kind: line.startsWith("@@") ? "hunk" : line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : "ctx",
    line,
  }));
}

function statusChip(r: AgentRun) {
  return html`<span class="chip run-${r.status}">${icon(statusIcon(r.status), 12)} ${t(`run.status_${r.status}` as Key)}</span>`;
}

/** Runs of a card or an entry with a link to each run's transcript. */
export class PhxRunsList extends LitElement {
  static properties = { project: {}, task: {}, entity: {}, runs: { state: true } };
  static styles = [base, css`
    :host { display: block; }
    h3 { font-size: 13px; margin: 4px 0 6px; color: var(--muted); font-weight: 600; display: flex; gap: 6px; align-items: center; }
    ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 4px; }
    li a { display: flex; gap: 8px; align-items: center; font-size: 13px; padding: 6px 8px; border-radius: var(--radius); background: var(--surface2); color: var(--fg); text-decoration: none; }
    li a:hover { background: color-mix(in srgb, var(--accent) 10%, var(--surface2)); }
    .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .meta { color: var(--muted); font-size: 12px; white-space: nowrap; }
    .chip { font-size: 11.5px; display: inline-flex; gap: 4px; align-items: center; }
    .run-done { color: var(--good); } .run-failed, .run-cancelled { color: var(--bad); } .run-running, .run-queued { color: var(--accent); }
  `];
  project = "";
  task = "";
  entity = "";
  runs: AgentRun[] = [];
  private timer = 0;

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.timer);
  }

  private async load() {
    const q = this.task ? `task=${encodeURIComponent(this.task)}` : `entity=${encodeURIComponent(this.entity)}`;
    this.runs = (await api<AgentRun[]>("GET", `/projects/${this.project}/runs?${q}&limit=20`).catch(() => [])) ?? [];
    clearTimeout(this.timer);
    if (this.runs.some((r) => runLive(r.status))) this.timer = window.setTimeout(() => void this.load(), 5000);
  }

  render() {
    if (!this.runs.length) return nothing;
    return html`<h3>${icon("Bot", 14)} ${t("runs.title")}</h3>
      <ul>${this.runs.map((r) => html`<li><a href="/p/${this.project}/runs/${r.id}">
        ${statusChip(r)}
        <span class="title">${r.title || t("runs.untitled")}</span>
        <span class="meta">${[r.tool, r.costMicros ? runCost(r) : "", formatDate(r.createdAt)].filter(Boolean).join(" · ")}</span>
      </a></li>`)}</ul>`;
  }
}
customElements.get("phx-runs-list") || customElements.define("phx-runs-list", PhxRunsList);

/**
 * One run as a session view: status, cost, results and the transcript, live
 * while the run goes on (SSE /live, missed entries from /events?after=) and
 * replayable afterwards.
 */
export class PhxRunView extends LitElement {
  static properties = {
    project: {}, runId: {}, run: { state: true }, events: { state: true }, error: { state: true },
    replay: { state: true }, speed: { state: true }, busy: { state: true },
  };
  static styles = [base, css`
    :host { display: block; padding: 24px 28px 60px; max-width: 1000px; margin: 0 auto; }
    header { display: grid; gap: 6px; margin-bottom: 14px; }
    h1 { font-size: 22px; margin: 0; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .meta { color: var(--muted); font-size: 13.5px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    .chip { font-size: 12.5px; display: inline-flex; gap: 4px; align-items: center; }
    .run-done { color: var(--good); } .run-failed, .run-cancelled { color: var(--bad); } .run-running, .run-queued { color: var(--accent); }
    .stopreq { color: var(--signal); font-size: 13px; display: flex; gap: 6px; align-items: center; }
    .results { display: flex; gap: 8px; flex-wrap: wrap; margin: 6px 0 4px; }
    .results a { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line); color: var(--fg); text-decoration: none; }
    .summary { background: var(--surface2); border-radius: calc(var(--radius) * 1.25); padding: 10px 14px; margin: 8px 0; font-size: 14px; }
    .bad { color: var(--bad); }
    .bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; position: sticky; top: 0; background: var(--bg); padding: 8px 0; z-index: 1; border-bottom: 1px solid var(--line); margin-bottom: 10px; }
    .bar input[type=range] { flex: 1; min-width: 140px; }
    .bar select { width: auto; }
    ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    li.ev { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); padding: 8px 12px; background: var(--surface); }
    li.message.user { background: var(--surface2); }
    li.error { border-color: var(--bad); }
    .head { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
    .head b { color: var(--fg); font-weight: 600; }
    .head time { margin-left: auto; }
    .text { font-size: 14px; overflow-wrap: anywhere; }
    .text :first-child { margin-top: 0; } .text :last-child { margin-bottom: 0; }
    pre { margin: 4px 0 0; padding: 8px 10px; background: var(--surface2); border-radius: var(--radius); overflow: auto; font-size: 12.5px; max-height: 420px; }
    pre.diff span { display: block; white-space: pre; }
    pre.diff .add { background: color-mix(in srgb, var(--good) 16%, transparent); }
    pre.diff .del { background: color-mix(in srgb, var(--bad) 16%, transparent); }
    pre.diff .hunk { color: var(--muted); }
    details summary { cursor: pointer; font-size: 13px; }
    .empty { color: var(--muted); }
  `];
  project = "";
  runId = "";
  run?: AgentRun;
  events: RunEvent[] = [];
  error = "";
  /** Replay position (number of shown entries) or -1 for everything. */
  replay = -1;
  speed = 1;
  busy = false;
  private source?: EventSource;
  private timer = 0;
  private loadedFor = "";

  updated() {
    if (this.loadedFor !== this.runId) {
      this.loadedFor = this.runId;
      void this.load();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.source?.close();
    clearInterval(this.timer);
  }

  private get base() {
    return `/projects/${this.project}/runs/${this.runId}`;
  }

  private async load() {
    this.source?.close();
    this.events = [];
    try {
      this.run = await api<AgentRun>("GET", this.base);
      await this.catchUp();
      if (runLive(this.run.status)) this.listen();
    } catch (e) {
      this.error = e instanceof ApiError ? e.text : t("error.unknown");
    }
  }

  /** Fetches the transcript entries after the last one we have. */
  private async catchUp() {
    for (;;) {
      const after = this.events.at(-1)?.id ?? 0;
      const page = (await api<RunEvent[]>("GET", `${this.base}/events?after=${after}&limit=1000`)) ?? [];
      if (page.length) this.events = [...this.events, ...page];
      if (page.length < 1000) return;
    }
  }

  private listen() {
    const es = new EventSource(`/api/v1${this.base}/live`);
    this.source = es;
    es.addEventListener("hello", () => void this.catchUp());
    es.addEventListener("change", (m) => {
      const it = JSON.parse((m as MessageEvent).data) as { type: string; event?: RunEvent; run?: AgentRun };
      if (it.type === "event" && it.event && it.event.id > (this.events.at(-1)?.id ?? 0)) this.events = [...this.events, it.event];
      if (it.run) {
        this.run = it.run;
        if (!runLive(it.run.status)) es.close();
      }
    });
  }

  private async stop() {
    if (!this.run || !confirm(t(this.run.source === "external" ? "runs.stop_confirm_external" : "runs.stop_confirm"))) return;
    this.busy = true;
    try {
      await api("POST", `${this.base}/cancel`);
      this.run = await api<AgentRun>("GET", this.base);
      toast(t(this.run.source === "external" ? "runs.stop_requested" : "runs.stopped"));
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private play() {
    clearInterval(this.timer);
    if (this.replay < 0 || this.replay >= this.events.length) this.replay = 0;
    this.timer = window.setInterval(() => {
      if (this.replay >= this.events.length) {
        clearInterval(this.timer);
        this.timer = 0;
        return;
      }
      this.replay++;
    }, 700 / this.speed);
    this.requestUpdate();
  }

  private pause() {
    clearInterval(this.timer);
    this.timer = 0;
    this.requestUpdate();
  }

  private showAll() {
    this.pause();
    this.replay = -1;
  }

  private resultLink(r: RunResult) {
    const href = r.kind === "page" && r.ref ? `/p/${this.project}/d/${r.ref}` : r.kind === "file" && r.ref ? `/api/v1/files/${r.ref}` : r.url ?? "";
    const label = r.label || r.ref || r.url || r.kind;
    const external = !!r.url && r.kind !== "page" && r.kind !== "file";
    return html`<a href=${href} target=${external ? "_blank" : "_self"} rel="noopener noreferrer">${icon(resultIcon[r.kind] ?? "Link", 13)} ${label}</a>`;
  }

  private body(e: RunEvent): TemplateResult {
    const data = e.data !== undefined && e.data !== null ? html`<details><summary>${t("runs.data")}</summary><pre>${JSON.stringify(e.data, null, 2)}</pre></details>` : nothing;
    switch (e.kind) {
      case "message":
        return html`<div class="text">${unsafeHTML(renderMarkdown(e.text ?? "", this.project))}</div>${data}`;
      case "diff":
        return html`<pre class="diff">${diffLines(e.text ?? "").map((l) => html`<span class=${l.kind}>${l.line || " "}</span>`)}</pre>`;
      case "tool_call":
      case "tool_result":
        // Short output inline, long output folded; tool input (data) folded below.
        return (e.text ?? "").length > 300
          ? html`<details><summary>${(e.text ?? "").slice(0, 120)}</summary><pre>${e.text}</pre></details>${data}`
          : html`${e.text ? html`<pre>${e.text}</pre>` : nothing}${data}`;
      default:
        return html`<div class="text">${e.text ?? ""}</div>${data}`;
    }
  }

  private eventView(e: RunEvent) {
    const kindIcon = { message: e.role === "user" ? "User" : "Bot", tool_call: "Terminal", tool_result: "CornerDownRight", diff: "FileDiff", log: "Info", error: "TriangleAlert", status: "Activity" }[e.kind] ?? "Info";
    const who = e.kind === "message" ? t(`runs.role_${e.role || "assistant"}` as Key) : t(`runs.kind_${e.kind}` as Key);
    return html`<li class="ev ${e.kind} ${e.role ?? ""}">
      <div class="head">${icon(kindIcon, 13)} <b>${who}</b>${e.name ? html` <code>${e.name}</code>` : nothing}<time datetime=${e.at}>${new Date(e.at).toLocaleTimeString()}</time></div>
      ${this.body(e)}</li>`;
  }

  render() {
    if (this.error) return html`<p class="bad" role="alert">${this.error}</p>`;
    const r = this.run;
    if (!r) return html`<p class="empty">${t("app.loading")}</p>`;
    const live = runLive(r.status);
    const started = set(r.startedAt) ? new Date(r.startedAt!) : null;
    const ended = set(r.finishedAt) ? new Date(r.finishedAt!) : live ? new Date() : null;
    const shown = this.replay < 0 ? this.events : this.events.slice(0, this.replay);
    const playing = !!this.timer;
    return html`
      <header>
        <h1>${icon("Bot", 20)} ${r.title || t("runs.untitled")} ${statusChip(r)}</h1>
        <div class="meta">
          ${r.tool ? html`<span>${icon("Wrench", 13)} ${r.tool}</span>` : html`<span>${icon("Bot", 13)} Phoedox</span>`}
          ${r.model ? html`<span>${r.model}</span>` : nothing}
          <span>${r.maxSteps ? t("run.steps", { n: r.steps, max: r.maxSteps }) : t("runs.steps", { n: r.steps })}</span>
          <span>${runCost(r)}${r.budgetMicros ? ` / $${(r.budgetMicros / 1e6).toFixed(2)}` : ""}</span>
          ${started ? html`<span>${formatDate(r.startedAt!)}${ended ? ` · ${duration((ended.getTime() - started.getTime()) / 1000)}` : ""}</span>` : nothing}
          ${history.length > 1 ? html`<button class="ghost" @click=${() => history.back()}>${icon("ArrowLeft", 13)} ${t("runs.back")}</button>` : nothing}
          ${live ? html`<button class="ghost" ?disabled=${this.busy || set(r.stopRequestedAt)} @click=${this.stop}>${icon("CircleStop", 14)} ${t("run.cancel")}</button>` : nothing}
        </div>
        ${set(r.stopRequestedAt) && live ? html`<p class="stopreq">${icon("Hourglass", 14)} ${t("runs.stop_waiting")}</p>` : nothing}
        ${r.results?.length ? html`<div class="results">${r.results.map((x) => this.resultLink(x))}</div>` : nothing}
        ${r.summary ? html`<div class="summary">${unsafeHTML(renderMarkdown(r.summary, this.project))}</div>` : nothing}
        ${r.error ? html`<p class="bad">${icon("TriangleAlert", 14)} ${r.error}</p>` : nothing}
      </header>
      ${this.events.length ? html`<div class="bar" role="toolbar" aria-label=${t("runs.replay")}>
        ${live ? html`<span class="chip run-running">${icon("Radio", 13)} ${t("runs.live")}</span>` : html`
          <button class="ghost" @click=${() => (playing ? this.pause() : this.play())}>${icon(playing ? "Pause" : "Play", 14)} ${t(playing ? "runs.pause" : "runs.replay")}</button>
          <input type="range" min="0" max=${this.events.length} .value=${String(this.replay < 0 ? this.events.length : this.replay)} aria-label=${t("runs.position")}
            @input=${(ev: Event) => { this.pause(); this.replay = Number((ev.target as HTMLInputElement).value); }}>
          <select aria-label=${t("runs.speed")} .value=${String(this.speed)} @change=${(ev: Event) => { this.speed = Number((ev.target as HTMLSelectElement).value); if (playing) this.play(); }}>
            ${[1, 2, 4, 8].map((s) => html`<option value=${s}>${s}×</option>`)}</select>
          ${this.replay >= 0 ? html`<button class="ghost" @click=${this.showAll}>${t("runs.show_all")}</button>` : nothing}`}
        <span class="meta">${t("runs.entries", { n: shown.length, total: this.events.length })}</span>
      </div>` : nothing}
      ${shown.length ? html`<ol>${shown.map((e) => this.eventView(e))}</ol>` : html`<p class="empty">${t(live ? "runs.waiting" : "runs.no_transcript")}</p>`}`;
  }
}
customElements.get("phx-run-view") || customElements.define("phx-run-view", PhxRunView);
