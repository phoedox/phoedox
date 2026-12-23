// Hand-off to Git (ADR-0094): on an entry's page (usually an imported
// process) people preview the implementation package and hand it to the
// customer's CI – branch with the package and AGENTS.md, an issue for the
// coding agent, a card; the pull request is linked back. Project settings →
// Code holds the defaults (repository, labels, mention, board).

import { LitElement, css, html, nothing } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { ApiError, api, type CodeRepo } from "../api";
import { formatDate, t, type Key } from "../i18n";
import { icon } from "../icon";
import { renderMarkdown } from "../md";
import { base } from "./shared";
import { toast } from "./toasts";

export interface Handoff {
  id: string; entityName: string; repo: string; mode: string; title: string; branch: string; base: string;
  issueNumber?: number; issueUrl?: string; taskId?: string; prNumber?: number; prUrl?: string;
  status: "open" | "pr" | "merged" | "closed" | "failed"; error?: string; createdAt: string; updatedAt: string;
}
interface HandoffSettings {
  mode: "ci" | "phoedox" | "both"; repoId?: string; base?: string; labels: string[]; assignees: string[];
  mention?: string; boardId?: string; column?: string; repos: CodeRepo[]; runBudgetCents: number; runMaxSteps: number;
  aiStart: "off" | "suggest" | "direct" | "auto"; runBudget: number; inheritedBudget: number;
  models?: { ref: string; label: string; level?: string }[]; defaultModel?: string;
}
export interface Run {
  id: string; status: "queued" | "running" | "done" | "failed" | "cancelled"; model?: string; steps: number; maxSteps: number;
  budgetMicros: number; costMicros: number; summary?: string; error?: string; createdAt: string; finishedAt?: string;
  log: { at: string; kind: "text" | "tool" | "info" | "error"; tool?: string; text?: string; failed?: boolean }[];
}
interface RunnerInfo { id: string; name: string; online: boolean; commands: boolean; version?: string; hostname?: string; lastSeen?: string; token?: string }
interface HandoffPackage {
  title: string; branch: string; path: string; markdown: string; issueTitle: string; issueBody: string;
  files: { path: string; content: string }[]; steps: number; requirements: number; screens: number; binding: number;
}
interface HandoffResult { package: HandoffPackage; handoff?: Handoff; updated?: boolean; earlier: Handoff[]; settings: HandoffSettings; run?: Run }

const statusIcon: Record<Handoff["status"], string> = { open: "CircleDot", pr: "GitPullRequest", merged: "GitMerge", closed: "CircleX", failed: "TriangleAlert" };

/** Hand-offs of an entry with the dialog to start one (editors). */
export class PhxHandoff extends LitElement {
  static properties = {
    project: {}, entity: {}, kind: {}, canEdit: { type: Boolean },
    list: { state: true }, settings: { state: true }, preview: { state: true }, busy: { state: true }, tab: { state: true }, runs: { state: true },
  };
  static styles = [base, css`
    :host { display: block; }
    h2 { font-size: 16px; display: flex; align-items: center; gap: 8px; }
    h2 button { margin-left: auto; }
    ul.list { list-style: none; padding: 0; margin: 6px 0 0; display: grid; gap: 6px; }
    ul.list li { display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; align-items: center; font-size: 14px; }
    ul.list li small { grid-column: 2; color: var(--muted); font-size: 12.5px; }
    .st-merged { color: var(--good); } .st-pr { color: var(--accent); } .st-failed, .bad { color: var(--bad); } .st-closed { color: var(--muted); }
    dialog { border: 1px solid var(--line); border-radius: var(--radius-card, 12px); background: var(--surface); color: var(--fg); padding: 20px; width: min(860px, 96vw); max-height: 92dvh; box-shadow: 0 18px 50px color-mix(in srgb, var(--shade) 20%, transparent); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    dialog h2 { font-size: 18px; margin: 0 0 6px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 12px; margin-top: 12px; }
    .grid .wide { grid-column: 1 / -1; }
    @media (max-width: 640px) { .grid { grid-template-columns: 1fr; } }
    .field { display: grid; gap: 4px; font-size: 14px; }
    .field small, .muted { color: var(--muted); font-size: 13px; }
    textarea { min-height: 70px; resize: vertical; }
    .counts { display: flex; gap: 6px; flex-wrap: wrap; margin: 12px 0 8px; }
    .tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--line); margin-top: 6px; overflow-x: auto; }
    .tabs button { border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: none; padding: 6px 10px; color: var(--muted); white-space: nowrap; }
    .tabs button[aria-selected="true"] { color: var(--fg); border-bottom-color: var(--accent); }
    .pane { border: 1px solid var(--line); border-top: 0; border-radius: 0 0 calc(var(--radius) * 1.25) calc(var(--radius) * 1.25); padding: 12px 14px; max-height: 46dvh; overflow: auto; font-size: 14px; }
    .pane pre { margin: 0; white-space: pre-wrap; word-break: break-word; font: 12.5px/1.5 var(--font-mono); }
    .pane table { border-collapse: collapse; font-size: 13px; } .pane th, .pane td { border: 1px solid var(--line); padding: 3px 6px; text-align: left; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .end { justify-content: flex-end; margin-top: 16px; }
    .note { padding: 10px 12px; border-radius: calc(var(--radius) * 1.25); background: var(--surface2); font-size: 13.5px; margin-top: 10px; }
    .runs { grid-column: 1 / -1; }
    .run { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); padding: 8px 10px; margin-top: 6px; display: grid; gap: 6px; font-size: 13px; }
    .run .sum { margin: 0; }
    .run ol.log { margin: 6px 0 0; padding: 0 0 0 4px; list-style: none; display: grid; gap: 3px; max-height: 240px; overflow: auto; font-size: 12.5px; }
    .run ol.log code { font-size: 12px; overflow-wrap: anywhere; }
    .run-done { color: var(--good); } .run-failed, .run-cancelled { color: var(--bad); } .run-running, .run-queued { color: var(--accent); }
    button.link { border: 0; background: none; padding: 0; color: var(--accent); font: inherit; cursor: pointer; text-decoration: underline; }
    .modes { display: flex; gap: 8px; flex-wrap: wrap; grid-column: 1 / -1; }
    .modes label { display: flex; gap: 6px; align-items: center; padding: 6px 10px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); cursor: pointer; font-size: 14px; }
    .modes label:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); }
    .modes input { width: auto; margin: 0; }
  `];
  project = "";
  entity = "";
  kind = "";
  canEdit = false;
  list: Handoff[] = [];
  settings?: HandoffSettings;
  preview?: HandoffResult;
  busy = false;
  tab = 0;
  private loaded = "";
  private form = { repo: "", title: "", notes: "", base: "", mode: "ci", model: "" };
  /** Runs per hand-off, loaded when opened. */
  runs: Record<string, Run[] | undefined> = {};
  private timer?: number;

  willUpdate() {
    const key = `${this.project}/${this.entity}`;
    if (!this.project || !this.entity || key === this.loaded) return;
    this.loaded = key;
    void this.load();
  }

  private async load() {
    this.list = (await api<Handoff[]>("GET", `/projects/${this.project}/handoffs?entity=${encodeURIComponent(this.entity)}`).catch(() => [])) ?? [];
    if (this.canEdit) this.settings = (await api<HandoffSettings>("GET", `/projects/${this.project}/handoff-settings`).catch(() => undefined)) ?? undefined;
  }

  private get dialog() {
    return this.renderRoot.querySelector("dialog");
  }

  private async open() {
    this.form = { repo: this.settings?.repoId ?? this.settings?.repos[0]?.id ?? "", title: "", notes: "", base: this.settings?.base ?? "", mode: this.settings?.mode === "phoedox" ? "phoedox" : "ci", model: this.settings?.defaultModel ?? "" };
    this.preview = undefined;
    this.tab = 0;
    await this.updateComplete;
    this.dialog?.showModal();
    void this.run(true);
  }

  private async run(dryRun: boolean) {
    this.busy = true;
    try {
      const res = await api<HandoffResult>("POST", `/projects/${this.project}/handoffs`, { entity: this.entity, repo: this.form.repo, title: this.form.title, notes: this.form.notes, base: this.form.base, mode: this.form.mode, model: this.form.mode === "phoedox" ? this.form.model : "", dryRun });
      if (dryRun) {
        this.preview = res;
      } else {
        toast(res.run ? t("run.started") : t(res.updated ? "handoff.updated" : "handoff.done", { n: res.handoff?.issueNumber ?? 0 }));
        this.dialog?.close();
        await this.load();
        if (res.handoff && res.run) void this.loadRuns(res.handoff.id);
      }
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private input(name: keyof PhxHandoff["form"]) {
    return (e: Event) => { this.form = { ...this.form, [name]: (e.target as HTMLInputElement).value }; };
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.timer);
  }

  /** Runs of a hand-off through Phoedox; refreshed while one is running. */
  private async loadRuns(id: string) {
    clearTimeout(this.timer);
    const runs = (await api<Run[]>("GET", `/projects/${this.project}/handoffs/${id}/runs`).catch(() => [])) ?? [];
    this.runs = { ...this.runs, [id]: runs };
    if (runs.some((r) => r.status === "queued" || r.status === "running")) this.timer = window.setTimeout(() => void this.loadRuns(id), 3000);
    else if (runs.length) void this.load();
  }

  private async cancel(r: Run, h: Handoff) {
    try {
      await api("POST", `/projects/${this.project}/runs/${r.id}/cancel`);
      void this.loadRuns(h.id);
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  }

  private runView(h: Handoff, r: Run) {
    const cost = (r.costMicros / 1e6).toFixed(2);
    const live = r.status === "queued" || r.status === "running";
    return html`<div class="run">
      <div class="row"><span class="chip run-${r.status}">${icon(live ? "Loader" : r.status === "done" ? "CircleCheck" : "CircleX", 12)} ${t(`run.status_${r.status}` as Key)}</span>
        <span class="muted">${t("run.steps", { n: r.steps, max: r.maxSteps })} · $${cost}${r.budgetMicros ? ` / $${(r.budgetMicros / 1e6).toFixed(2)}` : ""}${r.model ? ` · ${r.model}` : ""}</span>
        ${live && this.canEdit ? html`<button class="ghost" @click=${() => this.cancel(r, h)}>${icon("Pause", 13)} ${t("run.cancel")}</button>` : nothing}</div>
      <a class="transcript" href="/p/${this.project}/runs/${r.id}">${icon("ScrollText", 13)} ${t("runs.open")}</a>
      ${r.summary ? html`<p class="sum">${r.summary}</p>` : nothing}
      ${r.error ? html`<p class="bad">${r.error}</p>` : nothing}
      <details ?open=${live}><summary>${t("run.log", { n: r.log.length })}</summary>
        <ol class="log">${r.log.slice(-60).map((e) => html`<li class=${e.failed ? "bad" : ""}>${e.kind === "tool" ? html`${icon("Terminal", 12)} <b>${e.tool}</b> <code>${e.text ?? ""}</code>` : e.kind === "text" ? html`${icon("Bot", 12)} ${e.text}` : html`${icon("Info", 12)} ${e.text}`}</li>`)}</ol>
      </details></div>`;
  }

  private toggleRuns(h: Handoff) {
    if (this.runs[h.id]) {
      const { [h.id]: _, ...rest } = this.runs;
      this.runs = rest;
      clearTimeout(this.timer);
    } else void this.loadRuns(h.id);
  }

  private item(h: Handoff) {
    const runs = this.runs[h.id];
    return html`<li><span class="st-${h.status}">${icon(h.mode === "phoedox" ? "Bot" : statusIcon[h.status], 15)}</span>
      <span>${h.issueUrl ? html`<a href=${h.issueUrl} target="_blank" rel="noopener external">${h.repo}#${h.issueNumber}</a>` : h.repo}
        ${h.prUrl ? html` → <a href=${h.prUrl} target="_blank" rel="noopener external">${t("handoff.pr", { n: h.prNumber ?? 0 })}</a>` : nothing}
        ${h.mode === "phoedox" ? html` · <button class="link" @click=${() => this.toggleRuns(h)}>${t(runs ? "run.hide" : "run.show")}</button>` : nothing}</span>
      <small>${t(`handoff.status_${h.status}` as Key)} · <code>${h.branch}</code> · ${formatDate(h.updatedAt)}${h.error ? html` · <span class="bad">${h.error}</span>` : nothing}</small>
      ${runs?.length ? html`<div class="runs">${this.runView(h, runs[0])}</div>` : nothing}</li>`;
  }

  private panes(p: HandoffPackage) {
    const tabs = [
      { label: t("handoff.tab_package"), body: html`${unsafeHTML(renderMarkdown(p.markdown, this.project))}` },
      { label: t("handoff.tab_issue"), body: html`<p><b>${p.issueTitle}</b></p>${unsafeHTML(renderMarkdown(p.issueBody, this.project))}` },
      ...p.files.slice(1).map((f) => ({ label: f.path, body: html`<pre>${f.content}</pre>` })),
    ];
    const cur = tabs[Math.min(this.tab, tabs.length - 1)];
    return html`<div class="tabs" role="tablist">${tabs.map((x, i) => html`<button role="tab" aria-selected=${i === this.tab ? "true" : "false"} @click=${() => (this.tab = i)}>${x.label}</button>`)}</div>
      <div class="pane" role="tabpanel">${cur.body}</div>`;
  }

  private renderDialog() {
    const s = this.settings;
    const p = this.preview?.package;
    const both = s?.mode === "both";
    const viaPhoedox = this.form.mode === "phoedox";
    const noRepo = !s?.repos.length;
    const repo = s?.repos.find((r) => r.id === this.form.repo);
    return html`<dialog aria-labelledby="ht" @close=${() => (this.preview = undefined)}>
      <h2 id="ht">${icon("GitBranchPlus", 18)} ${t("handoff.title")}</h2>
      <p class="muted">${t("handoff.intro")}</p>
      ${noRepo ? html`<p class="note">${icon("Info", 14)} ${t("handoff.no_repo")} <a href="/p/${this.project}/settings/code">${t("handoff.settings_link")}</a></p>` : nothing}
      ${viaPhoedox ? html`<p class="note">${icon("Bot", 14)} ${t("run.intro", { budget: ((s?.runBudget ?? 0) / 100).toFixed(2), steps: s?.runMaxSteps ?? 0 })}</p>` : nothing}
      <div class="grid">
        ${both ? html`<div class="modes" role="radiogroup" aria-label=${t("handoff.mode")}>
          ${(["ci", "phoedox"] as const).map((m) => html`<label><input type="radio" name="hmode" .checked=${this.form.mode === m} @change=${() => (this.form = { ...this.form, mode: m })}> ${t(`handoff.mode_${m}` as Key)}</label>`)}
        </div>` : nothing}
        <label class="field">${t("handoff.repo")}
          <select .value=${this.form.repo} @change=${this.input("repo")} ?disabled=${noRepo}>
            ${(s?.repos ?? []).map((r) => html`<option value=${r.id} ?selected=${r.id === this.form.repo}>${r.owner}/${r.name}</option>`)}
          </select>${repo && !repo.tokenVar ? html`<small class="bad">${t("handoff.no_token")}</small>` : nothing}</label>
        <label class="field">${t("handoff.base")}<input .value=${this.form.base} placeholder=${t("handoff.base_default")} @input=${this.input("base")} spellcheck="false"></label>
        ${viaPhoedox && s?.models?.length ? html`<label class="field wide">${t("run.model")}
          <select @change=${this.input("model")}>${s.models.map((m) => html`<option value=${m.ref} ?selected=${m.ref === this.form.model}>${m.label}${m.ref === s.defaultModel ? ` · ${t("run.model_default")}` : ""}</option>`)}</select></label>` : nothing}
        <label class="field wide">${t("handoff.issue_title")}<input .value=${this.form.title} placeholder=${p?.title ?? ""} @input=${this.input("title")}></label>
        <label class="field wide">${t("handoff.notes")}<textarea .value=${this.form.notes} @input=${this.input("notes")} placeholder=${t("handoff.notes_hint")}></textarea></label>
      </div>
      <div class="row" style="margin-top:8px"><button class="ghost" ?disabled=${this.busy} @click=${() => this.run(true)}>${icon("RefreshCw", 14)} ${t("handoff.refresh")}</button></div>
      ${p ? html`<div class="counts">
          <span class="chip">${icon("ListOrdered", 12)} ${t("handoff.n_steps", { n: p.steps })}</span>
          <span class="chip ${p.requirements ? "" : "bad"}">${icon("ListChecks", 12)} ${t("handoff.n_reqs", { n: p.requirements })}</span>
          <span class="chip">${icon("Presentation", 12)} ${t("handoff.n_screens", { n: p.screens })}</span>
          <span class="chip ${p.binding ? "good" : ""}">${icon("ShieldCheck", 12)} ${t("handoff.n_binding", { n: p.binding })}</span>
          <span class="chip mono">${icon("GitBranch", 12)} ${p.branch}</span>
        </div>${this.panes(p)}` : html`<p class="muted">${t("app.loading")}</p>`}
      <div class="row end">
        <button class="ghost" @click=${() => this.dialog?.close()}>${t("doc.cancel")}</button>
        <button ?disabled=${this.busy || noRepo || !p || !repo?.tokenVar} @click=${() => this.run(false)}>${icon(viaPhoedox ? "Bot" : "Send", 14)} ${t(viaPhoedox ? "run.start" : "handoff.start")}</button>
      </div>
    </dialog>`;
  }

  render() {
    const show = this.list.length > 0 || (this.canEdit && this.kind === "process");
    if (!show) return nothing;
    return html`<h2 style="margin-top:12px">${icon("GitBranchPlus", 16)} ${t("handoff.section")}
        ${this.canEdit ? html`<button class="ghost" @click=${this.open}>${t("handoff.open")}</button>` : nothing}</h2>
      ${this.list.length ? html`<ul class="list">${this.list.map((h) => this.item(h))}</ul>` : html`<p class="muted">${t("handoff.none")}</p>`}
      ${this.canEdit ? this.renderDialog() : nothing}`;
  }
}
customElements.define("phx-handoff", PhxHandoff);

/** Project settings → Code: defaults for hand-offs (owners edit). */
export class PhxHandoffSettings extends LitElement {
  static properties = { project: {}, owner: { type: Boolean }, s: { state: true }, boards: { state: true }, busy: { state: true } };
  static styles = [base, css`
    :host { display: block; max-width: 760px; }
    form { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 12px; }
    form .wide { grid-column: 1 / -1; }
    @media (max-width: 640px) { form { grid-template-columns: 1fr; } }
    .field { display: grid; gap: 4px; font-size: 14px; }
    .field small, .muted { color: var(--muted); font-size: 13px; }
    .modes { display: grid; gap: 6px; }
    .modes label { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; padding: 8px 12px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); cursor: pointer; font-size: 14px; }
    .modes label:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); }
    .modes input { width: auto; margin: 3px 0 0; }
    .modes small { grid-column: 2; color: var(--muted); font-size: 13px; }
  `];
  project = "";
  owner = false;
  s?: HandoffSettings;
  boards: { id: string; title: string }[] = [];
  busy = false;

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  private async load() {
    this.s = (await api<HandoffSettings>("GET", `/projects/${this.project}/handoff-settings`).catch(() => undefined)) ?? undefined;
    const docs = (await api<{ id: string; title: string; type: string }[]>("GET", `/projects/${this.project}/documents`).catch(() => [])) ?? [];
    this.boards = docs.filter((d) => d.type === "board");
  }

  private async save(e: SubmitEvent) {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const list = (k: string) => String(f.get(k) ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    this.busy = true;
    try {
      this.s = await api<HandoffSettings>("PUT", `/projects/${this.project}/handoff-settings`, {
        mode: f.get("mode"), repoId: f.get("repo"), base: String(f.get("base") ?? "").trim(), labels: list("labels"), assignees: list("assignees"),
        mention: String(f.get("mention") ?? "").trim(), board: f.get("board"), column: String(f.get("column") ?? "").trim(),
        runBudgetCents: String(f.get("budget") ?? "").trim() ? Math.round(Number(f.get("budget")) * 100) : 0, runMaxSteps: Number(f.get("steps") ?? 0) || 0,
        aiStart: f.get("aistart") ?? "off",
      });
      toast(t("handoff.saved"));
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  render() {
    const s = this.s;
    if (!s) return html`<p class="muted">${t("app.loading")}</p>`;
    const ro = !this.owner;
    return html`<form @submit=${this.save}>
      <div class="modes wide" role="radiogroup" aria-label=${t("handoff.mode")}>
        ${(["ci", "phoedox", "both"] as const).map((m) => html`<label><input type="radio" name="mode" value=${m} ?checked=${s.mode === m} ?disabled=${ro}>
          <span>${t(`handoff.mode_${m}` as Key)}</span><small>${t(`handoff.mode_${m}_help` as Key)}</small></label>`)}
      </div>
      <label class="field">${t("handoff.repo")}<select name="repo" ?disabled=${ro}>
        <option value="">${t("handoff.repo_ask")}</option>
        ${s.repos.map((r) => html`<option value=${r.id} ?selected=${r.id === s.repoId}>${r.owner}/${r.name}</option>`)}</select></label>
      <label class="field">${t("handoff.base")}<input name="base" .value=${s.base ?? ""} placeholder=${t("handoff.base_default")} ?disabled=${ro} spellcheck="false"></label>
      <label class="field">${t("handoff.labels")}<input name="labels" .value=${s.labels.join(", ")} placeholder="claude, phoedox" ?disabled=${ro}><small>${t("handoff.labels_hint")}</small></label>
      <label class="field">${t("handoff.assignees")}<input name="assignees" .value=${s.assignees.join(", ")} placeholder="Copilot" ?disabled=${ro}><small>${t("handoff.assignees_hint")}</small></label>
      <label class="field wide">${t("handoff.mention")}<input name="mention" .value=${s.mention ?? ""} placeholder="@claude" ?disabled=${ro}><small>${t("handoff.mention_hint")}</small></label>
      <label class="field">${t("handoff.board")}<select name="board" ?disabled=${ro}>
        <option value="">${t("handoff.board_none")}</option>
        ${this.boards.map((b) => html`<option value=${b.id} ?selected=${b.id === s.boardId}>${b.title}</option>`)}</select></label>
      <label class="field">${t("handoff.column")}<input name="column" .value=${s.column ?? ""} placeholder=${t("handoff.column_default")} ?disabled=${ro}></label>
      ${s.mode !== "ci" ? html`<label class="field">${t("run.budget")}<input name="budget" type="number" min="0.01" max="1000" step="0.01" .value=${s.runBudgetCents ? (s.runBudgetCents / 100).toFixed(2) : ""} placeholder=${(s.inheritedBudget / 100).toFixed(2)} ?disabled=${ro}><small>${t("run.budget_hint_inherit", { budget: (s.inheritedBudget / 100).toFixed(2) })}</small></label>
      <label class="field">${t("run.max_steps")}<input name="steps" type="number" min="5" max="500" step="1" .value=${String(s.runMaxSteps)} ?disabled=${ro}><small>${t("run.max_steps_hint")}</small></label>` : nothing}
      <label class="field wide">${t("handoff.ai_start")}<select name="aistart" ?disabled=${ro}>
        ${(["off", "suggest", "direct", "auto"] as const).map((m) => html`<option value=${m} ?selected=${(s.aiStart ?? "off") === m}>${t(`handoff.ai_start_${m}` as Key)}</option>`)}
      </select><small>${t("handoff.ai_start_hint")}</small></label>
      ${this.owner ? html`<div class="wide"><button ?disabled=${this.busy}>${t("handoff.save")}</button></div>` : nothing}
    </form>`;
  }
}
customElements.define("phx-handoff-settings", PhxHandoffSettings);

interface PrototypeInfo {
  document: string; id: string; title: string; url: string; version: number; screens: number; openComments: number;
  approval: { status: "none" | "pending" | "approved" | "changes" | "outdated"; version?: number; decision?: string; decisionSlug?: string; comment?: string };
}
interface ProcessBrief { steps: { slug: string; name: string }[]; prototypes: PrototypeInfo[]; stepsWithoutScreen?: string[] }

const approvalIcon: Record<PrototypeInfo["approval"]["status"], string> = { none: "CircleDashed", pending: "Hourglass", approved: "BadgeCheck", changes: "MessageSquareWarning", outdated: "TriangleAlert" };

/** Prototypes of a process (ADR-0094, stage 5): screens per step, open comments, approval. */
export class PhxProcessPrototypes extends LitElement {
  static properties = { project: {}, entity: {}, kind: {}, canEdit: { type: Boolean }, brief: { state: true }, busy: { state: true } };
  static styles = [base, css`
    :host { display: block; }
    h2 { font-size: 16px; display: flex; align-items: center; gap: 8px; }
    ul { list-style: none; padding: 0; margin: 6px 0 0; display: grid; gap: 8px; }
    li { display: grid; grid-template-columns: auto 1fr auto; gap: 2px 8px; align-items: center; font-size: 14px; }
    li small { grid-column: 2 / -1; color: var(--muted); font-size: 12.5px; }
    .ap-approved { color: var(--good); } .ap-changes, .ap-outdated { color: var(--signal); } .ap-pending { color: var(--accent); } .ap-none { color: var(--muted); }
    .muted { color: var(--muted); font-size: 13px; }
    .gap { margin: 6px 0 0; font-size: 13px; }
  `];
  project = "";
  entity = "";
  kind = "";
  canEdit = false;
  brief?: ProcessBrief;
  busy = false;
  private loaded = "";

  willUpdate() {
    const key = `${this.project}/${this.entity}/${this.kind}`;
    if (!this.project || !this.entity || key === this.loaded) return;
    this.loaded = key;
    this.brief = undefined;
    if (this.kind === "process") void this.load();
  }

  private async load() {
    this.brief = (await api<ProcessBrief>("GET", `/projects/${this.project}/entities/${encodeURIComponent(this.entity)}/process-brief`).catch(() => undefined)) ?? undefined;
  }

  private async ask(pr: PrototypeInfo) {
    const note = prompt(t("proto.ask_note"), "");
    if (note === null) return;
    this.busy = true;
    try {
      await api("POST", `/projects/${this.project}/documents/${pr.document}/prototype-approval`, { note });
      toast(t("proto.asked"));
      await this.load();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  render() {
    const b = this.brief;
    if (!b || (!b.prototypes.length && !(this.kind === "process" && b.steps.length))) return nothing;
    const missing = (b.stepsWithoutScreen ?? []).map((s) => b.steps.find((x) => x.slug === s)?.name ?? s);
    return html`<h2 style="margin-top:12px">${icon("Presentation", 16)} ${t("proto.section")}</h2>
      ${b.prototypes.length ? html`<ul>${b.prototypes.map((pr) => {
        const ap = pr.approval;
        const canAsk = this.canEdit && (ap.status === "none" || ap.status === "changes" || ap.status === "outdated" || (ap.status === "pending" && (ap.version ?? 0) < pr.version));
        return html`<li><span class="ap-${ap.status}">${icon(approvalIcon[ap.status], 15)}</span>
          <a href="/p/${this.project}/d/${pr.document}">${pr.title}</a>
          ${canAsk ? html`<button class="ghost" ?disabled=${this.busy} @click=${() => this.ask(pr)}>${t("proto.ask")}</button>` : html`<span></span>`}
          <small>${t(`proto.status_${ap.status}` as Key, { version: ap.version ?? 0 })}${ap.decisionSlug ? html` · <a href="/p/${this.project}/d/${ap.decisionSlug}">${ap.decision}</a>` : nothing}
            · ${t("proto.n_screens", { n: pr.screens })}${pr.openComments ? html` · ${t("proto.n_comments", { n: pr.openComments })}` : nothing}
            ${ap.status === "changes" && ap.comment ? html`<br>„${ap.comment}“` : nothing}</small></li>`;
      })}</ul>` : html`<p class="muted">${t("proto.none")}</p>`}
      ${missing.length ? html`<p class="gap muted">${icon("CircleDashed", 13)} ${t("proto.missing", { steps: missing.join(", ") })}</p>` : nothing}`;
  }
}
customElements.define("phx-process-prototypes", PhxProcessPrototypes);
