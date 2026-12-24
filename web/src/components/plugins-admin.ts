import { LitElement, css, html } from "lit";
import { ApiError, api, type CatalogEntry, type PluginCollection, type PluginInfo, type PluginLog, type Project } from "../api";
import { formatSize } from "../files";
import { formatDate, locale, t } from "../i18n";
import { icon } from "../icon";
import { categoryLabel, pluginTile, tileStyles } from "./plugin-tile";
import { permLabel } from "../plugin-perms";
import "./admin-settings";
import { base } from "./shared";
import { toast } from "./toasts";
import { currentUser } from "../state";
import { saveSortPref, sortPref } from "../sortpref";

interface List { plugins: PluginInfo[]; store: boolean; enabled: boolean; unsigned: boolean }

/** Plugins of the instance (system admins): install, update, switch, licenses, logs. */
export class PhxPluginsAdmin extends LitElement {
  static properties = {
    list: { state: true }, error: { state: true }, busy: { state: true }, catalog: { state: true }, catalogError: { state: true },
    collections: { state: true }, collection: { state: true },
    q: { state: true }, cat: { state: true }, sort: { state: true }, hideInstalled: { state: true }, grouped: { state: true },
    page: { state: true }, openId: { state: true }, groupsOpen: { state: true },
    confirming: { state: true }, updatingAll: { state: true }, confirmAll: { state: true }, logs: { state: true }, logsFor: { state: true }, removing: { state: true },
    request: { state: true }, requested: { state: true }, installedReq: { state: true }, ownProjects: { state: true },
    iq: { state: true }, iFilter: { state: true }, iPage: { state: true }, iOpen: { state: true },
  };
  static styles = [base, tileStyles, css`
    .req { display: grid; gap: 10px; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); margin-bottom: 18px; }
    .req .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .req select { width: auto; margin-left: 6px; }
    :host { display: block; max-width: 900px; margin: 0 auto; padding: 28px 16px 60px; }
    h1 { margin-bottom: 16px; }
    h2 { font-size: 18px; margin: 30px 0 10px; }
    p { line-height: 1.5; }
    .plugin { margin-bottom: 12px; display: grid; gap: 10px; }
    .plugin header { display: flex; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
    .plugin header .t { flex: 1; min-width: 220px; }
    .plugin header h3 { font-size: 16px; margin: 0; }
    .chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .chip.good { color: var(--good); } .chip.bad { color: var(--bad); }
    .perms { margin: 0; padding: 0; list-style: none; display: grid; gap: 3px; font-size: 13px; }
    .perms li { display: flex; flex-wrap: wrap; gap: 2px 8px; align-items: baseline; }
    .perms code { font-size: 12px; color: var(--muted); }
    .bar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .bar button, .bar .btn { padding: 4px 10px; font-size: 13px; }
    .warn { border-left: 3px solid var(--bad); padding: 8px 12px; background: var(--surface2); border-radius: 0 var(--radius) var(--radius) 0; font-size: 14px; }
    .warn.soft { border-left-color: var(--signal); }
    form.inline { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    form.inline input { flex: 1; min-width: 200px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    td { padding: 3px 8px 3px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
    td.lv { text-transform: uppercase; color: var(--muted); }
    td.lv.error { color: var(--bad); }
    .upload { display: grid; gap: 8px; max-width: 560px; }
    .upload label { display: grid; gap: 4px; font-size: 14px; }
    textarea { width: 100%; min-height: 90px; font-family: var(--font-mono); font-size: 12px; }
    /* Store: one compact list (ADR on the Roadmap card "Browse the store"). */
    .updates { display: grid; gap: 8px; border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line)); background: color-mix(in srgb, var(--accent-soft) 55%, var(--surface));
      border-radius: calc(var(--radius) * 1.5); padding: 12px 14px; margin-bottom: 12px; }
    .updates header { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .updates header b { flex: 1; }
    .urow { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: 14px; }
    .urow .t { flex: 1; min-width: 160px; }
    .urow .np { flex-basis: 100%; padding-left: 36px; font-size: 13px; color: var(--signal); }
    .updates .all { display: grid; gap: 8px; }
    .tools { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; }
    .tools .search { flex: 1 1 220px; min-width: 0; }
    .tools select { width: auto; max-width: 100%; }
    .tools label.tg { display: inline-flex; gap: 6px; align-items: center; font-size: 14px; white-space: nowrap; }
    .tools label.tg input { width: auto; margin: 0; }
    .count { margin-left: auto; font: 12.5px var(--font-mono); color: var(--muted); }
    .slist { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.5); background: var(--surface); overflow: hidden; }
    .srow { display: grid; grid-template-columns: 30px minmax(0, 190px) minmax(0, 150px) minmax(0, 1fr) auto 20px; gap: 12px; align-items: center;
      padding: 8px 12px; border-top: 1px solid var(--line); cursor: pointer; }
    .slist > .srow:first-child { border-top: 0; }
    @media (hover: hover) and (pointer: fine) { .srow:hover { background: color-mix(in srgb, var(--accent-soft) 35%, transparent); } }
    .srow:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .srow .nm { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .srow .nm small { font-weight: 400; color: var(--muted); font-size: 12.5px; }
    .srow .cat { font-size: 13px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .srow .sum { font-size: 13.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .srow .chev { color: var(--muted); transition: transform var(--dur-fast) var(--ease-out); }
    .srow[aria-expanded="true"] .chev { transform: rotate(90deg); }
    .srow .act button { padding: 3px 10px; font-size: 13px; }
    .sexp { display: grid; gap: 10px; padding: 6px 14px 14px 54px; background: color-mix(in srgb, var(--surface2) 45%, var(--surface)); font-size: 14px; }
    .sexp p { margin: 0; }
    .meta { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: 13px; color: var(--muted); }
    .meta span { display: inline-flex; gap: 4px; align-items: center; }
    .slist.grp .srow { grid-template-columns: 30px minmax(0, 190px) minmax(0, 1fr) auto 20px; }
    .slist.grp .srow .cat { display: none; }
    .group { display: grid; gap: 6px; margin-bottom: 14px; }
    .group h3 { margin: 0; font-size: 15px; display: flex; gap: 8px; align-items: baseline; }
    .group h3 span { font: 12.5px var(--font-mono); color: var(--muted); font-weight: 400; }
    .pager { display: flex; gap: 8px; align-items: center; justify-content: flex-end; margin-top: 10px; font-size: 13.5px; }
    .more { justify-self: start; }
    .srow .st { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    .srow .st .chip { white-space: nowrap; }
    .chip.att { color: var(--signal); }
    .sexp .idline { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; }
    .sexp .idline code { font-size: 12px; color: var(--muted); }
    .sexp .warn { margin: 0; }
    @media (max-width: 760px) {
      .srow, .slist.grp .srow { grid-template-columns: 30px minmax(0, 1fr) auto 20px; }
      .srow .cat, .srow .sum { display: none; }
      .sexp { padding-left: 14px; }
    }
    @media (prefers-reduced-motion: reduce) { .srow .chev { transition: none; } }
  `];
  list?: List;
  error = "";
  busy = false;
  catalog?: CatalogEntry[];
  catalogError = "";
  collections: PluginCollection[] = [];
  /** The collection chosen as filter ("" = all). */
  collection = "";
  /** Store list: search, category, sort, hide installed, group by category, page, expanded row. */
  q = "";
  cat = "";
  sort: "name" | "rating" | "new" = sortPref("plugins", ["name", "rating", "new"] as const) ?? "name";
  hideInstalled = false;
  grouped = false;
  page = 0;
  openId = "";
  /** Categories whose group shows all plugins, not only the first ones. */
  groupsOpen = new Set<string>();
  confirming = "";
  /** "Update all": progress (done of total) while it runs, and whether new permissions wait for a yes. */
  updatingAll?: { done: number; total: number };
  confirmAll = false;
  logs: PluginLog[] = [];
  logsFor = "";
  removing = "";
  /** Plugin id from an install link (?install=…), e.g. from the store's website. */
  request = new URLSearchParams(location.search).get("install") ?? "";
  /** Its catalog entry once found; null = not in this instance's store. */
  requested?: CatalogEntry | null;
  installedReq = false;
  ownProjects: Project[] = [];
  /** Installed plugins: search, status filter, page, expanded row. */
  iq = "";
  iFilter: "" | "on" | "off" | "updates" | "attention" = "";
  iPage = 0;
  iOpen = "";

  async connectedCallback() {
    super.connectedCallback();
    await this.load();
    // The catalog loads with the page: updates are shown on top.
    if (this.list?.store && !this.request) void this.loadCatalog();
    if (this.request && this.list?.store) {
      await this.loadCatalog();
      this.requested = this.catalog?.find((c) => c.id === this.request) ?? null;
      if (this.requested && this.requested.installed === this.requested.version) await this.loadOwnProjects();
    }
  }

  /** The plugin an install link asks for: shown first, installed only after a click. */
  private requestCard() {
    if (!this.request) return "";
    if (!currentUser.get()?.isAdmin) {
      return html`<section class="plugin card req" aria-label=${t("plugins.request_title")}>
        <b>${t("plugins.request_admin_only")}</b>
        <p class="muted" style="margin:0">${t("plugins.request_send_link")}</p>
        <div class="row"><code class="mono" style="word-break:break-all;align-self:center">${location.href}</code>
          <button class="ghost" @click=${this.copyLink}>${icon("Copy", 13)} ${t("plugins.request_copy")}</button></div></section>`;
    }
    if (this.list && !this.list.store) return html`<p class="warn">${t("plugins.request_no_store")}</p>`;
    if (this.requested === undefined) return html`<p class="muted">${t("app.loading")}</p>`;
    if (this.requested === null) return html`<p class="warn">${t("plugins.request_unknown", { id: this.request })}</p>`;
    const c = this.requested;
    if (this.installedReq || c.installed === c.version) {
      return html`<section class="plugin card req" aria-label=${t("plugins.request_title")}>
        <b>${icon("BadgeCheck", 15)} ${t("plugins.request_done", { name: c.name })}</b>
        ${this.ownProjects.length ? html`<form class="inline" @submit=${this.enableIn}>
          <label class="muted" style="font-size:13px">${t("plugins.request_enable_in")}
            <select name="project">${this.ownProjects.map((p) => html`<option value=${p.slug}>${p.name}</option>`)}</select></label>
          <button ?disabled=${this.busy}>${icon("Power", 13)} ${t("plugins.enable")}</button></form>` : ""}
        <button class="ghost" style="justify-self:start" @click=${this.clearRequest}>${t("board.close")}</button></section>`;
    }
    return html`<section class="plugin card req" aria-label=${t("plugins.request_title")}>
      <span class="muted" style="font-size:12.5px">${icon("Store", 12)} ${t("plugins.request_title")}</span>
      <header>${pluginTile(c, 38)}
        <div class="t"><h3>${c.name} <span class="muted" style="font-weight:400">${c.version}</span></h3>
          <span class="muted" style="font-size:13px">${c.author}${c.verified ? html` · ${icon("BadgeCheck", 12)} ${t("plugins.verified_author")}` : ""}</span>
          ${c.summary ? html`<p class="muted" style="margin:4px 0 0;font-size:14px">${c.summary}</p>` : ""}</div></header>
      ${c.recall ? html`<p class="warn">${icon("TriangleAlert", 14)} ${t("plugins.recall_warning")} ${c.recallNote ?? ""}</p>` : ""}
      <b>${t("plugins.confirm_perms")}</b>${this.perms(c.permissions)}
      <div class="row"><button ?disabled=${this.busy || !!c.recall} @click=${() => this.installRequested(c)}>${icon("Download", 13)} ${t(c.installed ? "plugins.update_now" : "plugins.install_with_perms")}</button>
        <button class="ghost" @click=${this.clearRequest}>${t("doc.cancel")}</button></div>
    </section>`;
  }

  private async installRequested(c: CatalogEntry) {
    const r = await this.call(() => api<PluginInfo>("POST", "/admin/plugins/install", { id: c.id, version: c.version }));
    if (!r) return;
    toast(t("plugins.installed", { name: r.name, version: r.version }));
    this.installedReq = true;
    await Promise.all([this.loadOwnProjects(), this.load(), this.loadCatalog()]);
  }

  /** Projects the admin owns, to switch the new plugin on right away. */
  private async loadOwnProjects() {
    const all = await api<Project[]>("GET", "/projects").catch(() => [] as Project[]);
    this.ownProjects = all.filter((p) => p.role === "owner");
  }

  private async copyLink() {
    try {
      await navigator.clipboard.writeText(location.href);
      toast(t("plugins.request_copied"));
    } catch {
      toast(t("error.unknown"), "error");
    }
  }

  private async enableIn(e: SubmitEvent) {
    e.preventDefault();
    const slug = String(new FormData(e.target as HTMLFormElement).get("project") ?? "");
    if (!slug || !this.requested) return;
    const ok = await this.call(() => api("PUT", `/projects/${slug}/plugins/${this.requested!.id}`, { enabled: true }), t("plugins.request_enabled"));
    if (ok !== undefined) location.assign(`/p/${slug}/settings`);
  }

  private clearRequest() {
    this.request = "";
    history.replaceState(null, "", location.pathname);
  }

  private async load() {
    try {
      this.list = await api<List>("GET", "/admin/plugins");
      this.error = "";
    } catch (e) {
      this.error = e instanceof ApiError ? e.text : t("error.unknown");
    }
  }

  private async call<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
    this.busy = true;
    try {
      const r = await fn();
      if (done) toast(done);
      return r;
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
      return undefined;
    } finally {
      this.busy = false;
    }
  }

  private async upload(e: SubmitEvent) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const f = new FormData(form);
    const pkg = f.get("package") as File | null;
    if (!pkg || !pkg.size) return;
    const headers: Record<string, string> = { "X-Phoedox": "1", "Content-Type": "application/gzip" };
    const sigFile = f.get("signature") as File | null;
    if (sigFile && sigFile.size) {
      try {
        const sig = JSON.parse(await sigFile.text()) as { keyId: string; sig: string };
        headers["Phoedox-Signature"] = `${sig.keyId}:${sig.sig}`;
      } catch {
        toast(t("plugins.bad_sig_file"), "error");
        return;
      }
    }
    const r = await this.call(async () => {
      const res = await fetch("/api/v1/admin/plugins", { method: "POST", headers, body: pkg, credentials: "same-origin" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, d.code ?? "unknown", d.key ?? "error.unknown", d.params ?? {});
      return d as PluginInfo;
    });
    if (r) {
      toast(t("plugins.installed", { name: r.name, version: r.version }));
      form.reset();
      await this.load();
    }
  }

  private async loadCatalog() {
    try {
      [this.catalog, this.collections] = await Promise.all([
        api<CatalogEntry[]>("GET", "/admin/plugins/catalog"),
        api<PluginCollection[]>("GET", "/admin/plugins/collections").catch(() => [] as PluginCollection[]),
      ]);
      this.catalogError = "";
    } catch (e) {
      this.catalogError = e instanceof ApiError ? e.text : t("error.unknown");
    }
  }

  private async install(id: string, version: string) {
    const r = await this.call(() => api<PluginInfo>("POST", "/admin/plugins/install", { id, version }));
    if (r) {
      toast(t("plugins.installed", { name: r.name, version: r.version }));
      this.confirming = "";
      await Promise.all([this.load(), this.catalog ? this.loadCatalog() : undefined]);
    }
  }

  private async toggle(p: PluginInfo) {
    if (await this.call(() => api("PATCH", `/admin/plugins/${p.id}`, { enabled: !p.enabled }))) await this.load();
  }

  private async uninstall(p: PluginInfo) {
    if (await this.call(() => api("DELETE", `/admin/plugins/${p.id}`), t("plugins.uninstalled", { name: p.name }))) {
      this.removing = "";
      await this.load();
    }
  }

  private async showLogs(p: PluginInfo) {
    if (this.logsFor === p.id) {
      this.logsFor = "";
      return;
    }
    this.logs = (await this.call(() => api<PluginLog[]>("GET", `/admin/plugins/${p.id}/logs`))) ?? [];
    this.logsFor = p.id;
  }

  private async redeem(e: SubmitEvent, p: PluginInfo) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const code = String(new FormData(form).get("code") ?? "").trim();
    if (await this.call(() => api("POST", `/admin/plugins/${p.id}/license/redeem`, { code }), t("plugins.license_saved"))) {
      form.reset();
      await this.load();
    }
  }

  private async pasteLicense(e: SubmitEvent, p: PluginInfo) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const text = String(new FormData(form).get("file") ?? "").trim();
    const r = await this.call(async () => {
      const res = await fetch(`/api/v1/admin/plugins/${p.id}/license`, { method: "PUT", headers: { "X-Phoedox": "1", "Content-Type": "application/json" }, body: text, credentials: "same-origin" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, d.code ?? "unknown", d.key ?? "error.unknown", d.params ?? {});
      return d;
    }, t("plugins.license_saved"));
    if (r) {
      form.reset();
      await this.load();
    }
  }

  private perms(list: string[]) {
    if (!list.length) return html`<p class="muted" style="margin:0;font-size:13px">${t("plugins.no_perms")}</p>`;
    return html`<ul class="perms">${list.map((p) => html`<li>${icon("KeyRound", 12)}<span>${permLabel(p)}</span><code>${p}</code></li>`)}</ul>`;
  }

  private license(p: PluginInfo) {
    const l = p.license;
    if (!l.required && !l.valid && !l.hint) return "";
    const state = l.valid
      ? (l.trialEnd && !l.plan ? html`<span class="chip">${t("plugins.trial_until", { date: formatDate(l.trialEnd) })}</span>`
        : html`<span class="chip good">${icon("BadgeCheck", 12)} ${t("plugins.licensed", { plan: l.plan ?? "" })}${l.expires ? ` · ${t("share.until", { date: formatDate(l.expires) })}` : ""}</span>`)
      : html`<span class="chip bad">${t(l.required ? "plugins.license_needed" : "plugins.license_none")}</span>`;
    return html`<div style="display:grid;gap:6px">
      <div class="chips">${state}${l.hint === "commercial" ? html`<span class="chip">${t("plugins.license_commercial")}</span>` : ""}
        ${l.problem ? html`<span class="chip bad">${t(`plugins.license_problem.${l.problem}` as never)}</span>` : ""}</div>
      ${this.list?.store ? html`<form class="inline" @submit=${(e: SubmitEvent) => this.redeem(e, p)}>
        <input name="code" required placeholder="PHX-XXXX-XXXX-XXXX" aria-label=${t("plugins.license_code")} class="mono" autocomplete="off">
        <button class="ghost" ?disabled=${this.busy}>${t("plugins.redeem")}</button></form>` : ""}
      <details><summary class="muted" style="font-size:13px">${t("plugins.license_paste")}</summary>
        <form @submit=${(e: SubmitEvent) => this.pasteLicense(e, p)} style="display:grid;gap:6px;margin-top:6px">
          <textarea name="file" required aria-label=${t("plugins.license_file")}></textarea>
          <div><button class="ghost" ?disabled=${this.busy}>${t("plugins.license_save")}</button></div></form></details>
    </div>`;
  }

  /** Whether an installed plugin needs a look: a problem, a recall, a missing license. */
  private attention(p: PluginInfo): boolean {
    return !!p.problem || !!p.recall || (p.license.required && !p.license.valid);
  }

  /** The state chips of an installed plugin's row: what needs a look first, then on/off. */
  private states(p: PluginInfo) {
    const out = [];
    if (p.problem) out.push(html`<span class="chip bad">${icon("CircleAlert", 12)} ${t("plugins.state_problem")}</span>`);
    else if (p.recall) out.push(html`<span class="chip ${p.recall === "critical" ? "bad" : "att"}">${icon("TriangleAlert", 12)} ${t("plugins.state_recall")}</span>`);
    else if (p.license.required && !p.license.valid) out.push(html`<span class="chip bad">${icon("KeyRound", 12)} ${t("plugins.license_needed")}</span>`);
    if (p.latest) out.push(html`<span class="chip att" title=${t("plugins.update", { version: p.latest })}>${icon("CircleArrowUp", 12)} ${p.latest}</span>`);
    out.push(html`<span class="chip ${p.enabled ? "good" : ""}">${t(p.enabled ? "plugins.on" : "plugins.off")}</span>`);
    return out;
  }

  private toggleInstalled(p: PluginInfo) {
    this.iOpen = this.iOpen === p.id ? "" : p.id;
    if (this.removing && this.removing !== this.iOpen) this.removing = "";
  }

  /** One installed plugin as a row of the list; the details open below it. */
  private installedRow(p: PluginInfo) {
    const open = this.iOpen === p.id;
    return html`<div class="srow" role="button" tabindex="0" aria-expanded=${open ? "true" : "false"} @click=${() => this.toggleInstalled(p)}
        @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.toggleInstalled(p); } }}>
        ${pluginTile(p, 30)}
        <span class="nm">${p.name} <small>${p.version}</small></span>
        <span class="cat">${categoryLabel(p.category)}</span>
        <span class="sum">${p.description ?? ""}</span>
        <span class="st">${this.states(p)}</span>
        <span class="chev">${icon("ChevronRight", 15)}</span>
      </div>
      ${open ? this.details(p) : ""}`;
  }

  private details(p: PluginInfo) {
    return html`<div class="sexp">
      <div class="idline"><code>${p.id}</code>
        ${p.signed ? html`<span class="chip good" title=${p.signedBy}>${icon("BadgeCheck", 12)} ${t("plugins.signed")}</span>` : html`<span class="chip bad">${icon("TriangleAlert", 12)} ${t("plugins.unsigned")}</span>`}
        <span class="chip">${t(p.source === "store" ? "plugins.from_store" : "plugins.from_upload")}</span>
        <span class="muted" style="font-size:13px">${t("plugins.used_in", { count: p.projects })} · ${formatSize(p.size, locale())} · ${formatDate(p.updatedAt)}</span></div>
      ${p.description ? html`<p>${p.description}</p>` : ""}
      ${p.recall ? html`<p class="warn ${p.recall === "warning" ? "soft" : ""}">${icon("TriangleAlert", 14)} <b>${t(p.recall === "critical" ? (p.criticalPath ? "plugins.recall_critical_path" : "plugins.recall_critical") : "plugins.recall_warning")}</b>
        ${p.recallNote ? html`<br>${p.recallNote}` : ""}</p>` : ""}
      ${p.problem ? html`<p class="warn">${icon("CircleAlert", 14)} ${t(p.problem === "incompatible" ? "plugins.problem_incompatible" : "plugins.problem_manifest", { needs: p.needs ?? "" })}</p>` : ""}
      ${p.latest ? html`<p class="warn soft">${t("plugins.update", { version: p.latest })}
        <button class="ghost" style="padding:3px 9px;margin-left:6px" ?disabled=${this.busy} @click=${() => this.install(p.id, p.latest!)}>${t("plugins.update_now")}</button></p>` : ""}
      <div><b style="font-size:13px">${t("plugins.perms_title")}</b>${this.perms(p.permissions)}</div>
      ${p.kinds.length || p.tools.length || p.events.length || p.frontend || p.criticalPath ? html`<div class="chips">
        ${p.kinds.map((k) => html`<span class="chip">${icon("Shapes", 12)} ${k}</span>`)}
        ${p.tools.map((k) => html`<span class="chip">${icon("Bot", 12)} ${k}</span>`)}
        ${p.events.map((k) => html`<span class="chip">${icon("Clock", 12)} ${k}</span>`)}
        ${p.frontend ? html`<span class="chip" title=${t("plugins.frontend_hint")}>${icon("Monitor", 12)} ${t("plugins.frontend")}</span>` : ""}
        ${p.criticalPath ? html`<span class="chip">${icon("ShieldCheck", 12)} ${t("plugins.critical_path")}</span>` : ""}
      </div>` : ""}
      ${this.license(p)}
      <div class="bar">
        <button class="ghost" ?disabled=${this.busy} @click=${() => this.toggle(p)}>${icon("Power", 13)} ${t(p.enabled ? "plugins.disable" : "plugins.enable")}</button>
        <button class="ghost" aria-expanded=${this.logsFor === p.id} @click=${() => this.showLogs(p)}>${icon("ScrollText", 13)} ${t("plugins.logs")}</button>
        ${this.removing === p.id
          ? html`<span class="muted" style="font-size:13px">${t("plugins.uninstall_confirm")}</span>
            <button class="danger" ?disabled=${this.busy} @click=${() => this.uninstall(p)}>${t("plugins.uninstall")}</button>
            <button class="ghost" @click=${() => (this.removing = "")}>${t("doc.cancel")}</button>`
          : html`<button class="danger" @click=${() => (this.removing = p.id)}>${icon("Trash2", 13)} ${t("plugins.uninstall")}</button>`}
      </div>
      ${this.logsFor === p.id ? (this.logs.length ? html`<table>${this.logs.map((l) => html`<tr><td class="muted" style="white-space:nowrap">${formatDate(l.time)}</td>
        <td class="lv ${l.level}">${l.level}</td><td class="mono">${l.msg}</td></tr>`)}</table>` : html`<p class="muted" style="margin:0;font-size:13px">${t("plugins.no_logs")}</p>`) : ""}
    </div>`;
  }

  /** Installed plugins: search and status filter, those needing a look first, then by name. */
  private installedList(all: PluginInfo[]) {
    if (!all.length) return html`<p class="muted">${t("plugins.none")}</p>`;
    const q = this.iq.trim().toLowerCase();
    const keep = (p: PluginInfo) => ({ "": true, on: p.enabled, off: !p.enabled, updates: !!p.latest, attention: this.attention(p) })[this.iFilter] &&
      (!q || `${p.name} ${p.id} ${p.description ?? ""} ${categoryLabel(p.category)}`.toLowerCase().includes(q));
    const rank = (p: PluginInfo) => (this.attention(p) ? 0 : p.latest ? 1 : 2);
    const list = all.filter(keep).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, locale()));
    const n = (f: typeof this.iFilter) => all.filter((p) => ({ "": true, on: p.enabled, off: !p.enabled, updates: !!p.latest, attention: this.attention(p) })[f]).length;
    const set = (patch: Partial<this>) => { Object.assign(this, patch, { iPage: 0 }); };
    const tools = html`<div class="tools">
      <input class="search" type="search" .value=${this.iq} placeholder=${t("plugins.search_installed")} aria-label=${t("plugins.search_installed")} @input=${(e: Event) => set({ iq: (e.target as HTMLInputElement).value } as Partial<this>)}>
      <select aria-label=${t("plugins.state_filter")} @change=${(e: Event) => set({ iFilter: (e.target as HTMLSelectElement).value as "" } as Partial<this>)}>
        ${(["", "on", "off", "updates", "attention"] as const).map((f) => html`<option value=${f} ?selected=${this.iFilter === f}>${t(`plugins.filter_${f || "all"}` as never, { n: n(f) })}</option>`)}
      </select>
      <span class="count">${t("plugins.shown", { n: list.length, total: all.length })}</span>
    </div>`;
    if (!list.length) return html`${tools}<p class="muted">${t("plugins.installed_no_match")}</p>`;
    const pages = Math.max(1, Math.ceil(list.length / PhxPluginsAdmin.PAGE));
    const page = Math.min(this.iPage, pages - 1);
    const from = page * PhxPluginsAdmin.PAGE;
    const rows = list.slice(from, from + PhxPluginsAdmin.PAGE);
    return html`${tools}<div class="slist">${rows.map((p) => this.installedRow(p))}</div>
      ${pages > 1 ? html`<nav class="pager" aria-label=${t("plugins.pages")}>
        <span class="muted">${t("plugins.range", { from: from + 1, to: from + rows.length, total: list.length })}</span>
        <button class="ghost" ?disabled=${page === 0} @click=${() => (this.iPage = page - 1)} aria-label=${t("plugins.prev")}>${icon("ChevronLeft", 14)}</button>
        <span>${page + 1} / ${pages}</span>
        <button class="ghost" ?disabled=${page >= pages - 1} @click=${() => (this.iPage = page + 1)} aria-label=${t("plugins.next")}>${icon("ChevronRight", 14)}</button>
      </nav>` : ""}`;
  }

  /** The catalog, filtered by collection, search, category and "hide installed", then sorted. */
  private shown(): CatalogEntry[] {
    const all = this.catalog ?? [];
    const col = this.collections.find((c) => c.slug === this.collection);
    let list = col ? col.plugins.map((id) => all.find((c) => c.id === id)).filter((c): c is CatalogEntry => !!c) : all;
    const q = this.q.trim().toLowerCase();
    list = list.filter((c) => (!this.cat || (c.category ?? "other") === this.cat) && (!this.hideInstalled || c.installed !== c.version) &&
      (!q || `${c.name} ${c.id} ${c.summary} ${c.author} ${categoryLabel(c.category)}`.toLowerCase().includes(q)));
    if (col && this.sort === "name") return list; // a collection keeps its own order
    const by = {
      name: (a: CatalogEntry, b: CatalogEntry) => a.name.localeCompare(b.name, locale()),
      rating: (a: CatalogEntry, b: CatalogEntry) => (b.rating ?? 0) - (a.rating ?? 0) || (b.ratings ?? 0) - (a.ratings ?? 0) || a.name.localeCompare(b.name, locale()),
      new: (a: CatalogEntry, b: CatalogEntry) => (b.published ?? "").localeCompare(a.published ?? "") || a.name.localeCompare(b.name, locale()),
    }[this.sort];
    return [...list].sort(by);
  }

  private static readonly PAGE = 20;
  private static readonly GROUP = 8;

  private action(c: CatalogEntry) {
    if (c.installed === c.version) return html`<span class="chip good">${icon("Check", 12)} ${t("plugins.installed_chip")}</span>`;
    return html`<button class=${c.installed ? "ghost" : ""} ?disabled=${this.busy} @click=${(e: Event) => { e.stopPropagation(); this.openId = c.id; this.confirming = c.id; }}>
      ${icon(c.installed ? "RefreshCw" : "Download", 13)} ${t(c.installed ? "plugins.update_now" : "plugins.install")}</button>`;
  }

  private toggleRow(c: CatalogEntry) {
    this.openId = this.openId === c.id ? "" : c.id;
    if (this.confirming && this.confirming !== this.openId) this.confirming = "";
  }

  private row(c: CatalogEntry) {
    const open = this.openId === c.id;
    return html`<div class="srow" role="button" tabindex="0" aria-expanded=${open ? "true" : "false"} @click=${() => this.toggleRow(c)}
        @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.toggleRow(c); } }}>
        ${pluginTile(c, 30)}
        <span class="nm">${c.name} <small>${c.version}${c.channel === "beta" ? ` · ${t("plugins.beta")}` : ""}</small></span>
        <span class="cat">${categoryLabel(c.category)}</span>
        <span class="sum">${c.summary ?? ""}</span>
        <span class="act">${this.action(c)}</span>
        <span class="chev">${icon("ChevronRight", 15)}</span>
      </div>
      ${open ? html`<div class="sexp">
        <div class="meta"><span>${c.author}</span>${c.verified ? html`<span>${icon("BadgeCheck", 12)} ${t("plugins.verified_author")}</span>` : ""}
          ${c.authorDomain ? html`<span title=${t("plugins.domain_verified", { domain: c.authorDomain })}>${icon("Globe", 12)} ${c.authorDomain}</span>` : ""}
          ${c.ratings ? html`<span title=${t("plugins.rating", { avg: c.rating ?? 0, n: c.ratings })}>${icon("Star", 12)} ${(c.rating ?? 0).toLocaleString(locale(), { maximumFractionDigits: 1 })} (${c.ratings})</span>` : ""}
          ${c.published ? html`<span>${t("plugins.published", { date: formatDate(c.published) })}</span>` : ""}
          ${c.installed && c.installed !== c.version ? html`<span class="chip">${t("plugins.installed_version", { version: c.installed })}</span>` : ""}</div>
        ${c.summary ? html`<p>${c.summary}</p>` : ""}
        ${c.recall ? html`<p class="warn">${icon("TriangleAlert", 14)} ${t("plugins.recall_warning")} ${c.recallNote ?? ""}</p>` : ""}
        ${this.confirming === c.id ? html`<div class="warn soft" style="display:grid;gap:8px">
            <b>${t("plugins.confirm_perms")}</b>${this.perms(c.permissions)}
            <div><button ?disabled=${this.busy} @click=${() => this.install(c.id, c.version)}>${t("plugins.install_with_perms")}</button>
              <button class="ghost" @click=${() => (this.confirming = "")}>${t("doc.cancel")}</button></div></div>`
          : html`<div><b style="font-size:13px">${t("plugins.perms_title")}</b>${this.perms(c.permissions)}</div>`}
      </div>` : ""}`;
  }

  /** Installed plugins with a newer version in the store. */
  private updates() {
    return (this.catalog ?? []).filter((c) => c.installed && c.installed !== c.version);
  }

  /** Permissions the store version asks for that the installed one does not have. */
  private addedPerms(c: CatalogEntry) {
    const had = new Set(this.list?.plugins.find((p) => p.id === c.id)?.permissions ?? []);
    return c.permissions.filter((x) => !had.has(x));
  }

  /** One update from the updates box: straight away unless it asks for new permissions. */
  private updateOne(c: CatalogEntry) {
    if (!this.addedPerms(c).length && !c.recall) return this.install(c.id, c.version);
    this.openId = c.id; this.confirming = c.id; this.q = c.name; this.cat = ""; this.hideInstalled = false; this.page = 0;
  }

  /** Updates every plugin in the box one after another; recalled versions are left out. */
  private async updateAll(confirmed = false) {
    const ups = this.updates().filter((c) => !c.recall);
    if (!confirmed && ups.some((c) => this.addedPerms(c).length)) {
      this.confirmAll = true;
      return;
    }
    this.confirmAll = false;
    this.busy = true;
    this.updatingAll = { done: 0, total: ups.length };
    const failed: string[] = [];
    for (const c of ups) {
      try {
        await api<PluginInfo>("POST", "/admin/plugins/install", { id: c.id, version: c.version });
      } catch {
        failed.push(c.name);
      }
      this.updatingAll = { done: this.updatingAll.done + 1, total: ups.length };
    }
    this.updatingAll = undefined;
    this.busy = false;
    if (failed.length) toast(t("plugins.update_all_failed", { names: failed.join(", ") }), "error");
    else toast(t("plugins.update_all_done", { n: ups.length }));
    await Promise.all([this.load(), this.loadCatalog()]);
  }

  private updatesBlock() {
    const ups = this.updates();
    if (!ups.length) return "";
    const many = ups.filter((c) => !c.recall).length > 1;
    const run = this.updatingAll;
    return html`<section class="updates" aria-label=${t("plugins.updates_title", { n: ups.length })}>
      <header>${icon("CircleArrowUp", 16)}<b>${t("plugins.updates_title", { n: ups.length })}</b>
        ${many && !this.confirmAll ? html`<button ?disabled=${this.busy} @click=${() => this.updateAll()}>${icon("RefreshCw", 13)}
          ${run ? t("plugins.update_all_progress", { done: run.done, total: run.total }) : t("plugins.update_all")}</button>` : ""}</header>
      ${this.confirmAll ? html`<div class="warn soft all"><b>${t("plugins.update_all_perms")}</b>
        <div><button ?disabled=${this.busy} @click=${() => this.updateAll(true)}>${t("plugins.update_all_confirm")}</button>
          <button class="ghost" @click=${() => (this.confirmAll = false)}>${t("doc.cancel")}</button></div></div>` : ""}
      ${ups.map((c) => {
        const added = this.addedPerms(c);
        return html`<div class="urow">${pluginTile(c, 26)}<span class="t"><b>${c.name}</b> <code>${c.installed} → ${c.version}</code></span>
          ${c.recall ? html`<span class="chip bad">${icon("TriangleAlert", 12)} ${t("plugins.recalled")}</span>` : ""}
          <button class="ghost" ?disabled=${this.busy} @click=${() => this.updateOne(c)}>${icon("RefreshCw", 13)} ${t("plugins.update_now")}</button>
          ${added.length ? html`<span class="np">${t("plugins.new_perms")} ${added.map((x) => permLabel(x)).join(", ")}</span>` : ""}</div>`;
      })}
    </section>`;
  }

  private storeList() {
    const list = this.shown();
    const total = (this.catalog ?? []).length;
    const counts = new Map<string, number>();
    for (const c of this.catalog ?? []) counts.set(c.category ?? "other", (counts.get(c.category ?? "other") ?? 0) + 1);
    const cats = [...counts.keys()].sort((a, b) => categoryLabel(a).localeCompare(categoryLabel(b), locale()));
    const set = (patch: Partial<this>) => { Object.assign(this, patch, { page: 0 }); };
    const tools = html`<div class="tools">
      <input class="search" type="search" .value=${this.q} placeholder=${t("plugins.search")} aria-label=${t("plugins.search")} @input=${(e: Event) => set({ q: (e.target as HTMLInputElement).value } as Partial<this>)}>
      <select aria-label=${t("plugins.category")} @change=${(e: Event) => set({ cat: (e.target as HTMLSelectElement).value } as Partial<this>)}>
        <option value="" ?selected=${!this.cat}>${t("plugins.all_categories", { n: total })}</option>
        ${cats.map((k) => html`<option value=${k} ?selected=${this.cat === k}>${categoryLabel(k)} (${counts.get(k)})</option>`)}
      </select>
      <select aria-label=${t("plugins.sort")} @change=${(e: Event) => { const sort = (e.target as HTMLSelectElement).value as "name"; saveSortPref("plugins", sort); set({ sort } as Partial<this>); }}>
        <option value="name" ?selected=${this.sort === "name"}>${t("plugins.sort_name")}</option>
        <option value="rating" ?selected=${this.sort === "rating"}>${t("plugins.sort_rating")}</option>
        <option value="new" ?selected=${this.sort === "new"}>${t("plugins.sort_new")}</option>
      </select>
      <label class="tg"><input type="checkbox" .checked=${this.hideInstalled} @change=${(e: Event) => set({ hideInstalled: (e.target as HTMLInputElement).checked } as Partial<this>)}> ${t("plugins.hide_installed")}</label>
      <label class="tg"><input type="checkbox" .checked=${this.grouped} @change=${(e: Event) => set({ grouped: (e.target as HTMLInputElement).checked } as Partial<this>)}> ${t("plugins.group_by_category")}</label>
      <span class="count">${t("plugins.shown", { n: list.length, total })}</span>
    </div>`;
    if (!list.length) return html`${tools}<p class="muted">${t(total ? "plugins.store_no_match" : "plugins.store_empty")}</p>`;
    if (this.grouped) {
      const groups = cats.map((k) => [k, list.filter((c) => (c.category ?? "other") === k)] as const).filter(([, l]) => l.length);
      return html`${tools}${groups.map(([k, l]) => {
        const all = this.groupsOpen.has(k);
        const rows = all ? l : l.slice(0, PhxPluginsAdmin.GROUP);
        return html`<section class="group"><h3>${categoryLabel(k)} <span>${l.length}</span></h3>
          <div class="slist grp">${rows.map((c) => this.row(c))}</div>
          ${l.length > rows.length ? html`<button class="ghost more" @click=${() => { this.groupsOpen = new Set([...this.groupsOpen, k]); }}>${t("plugins.show_all", { n: l.length })}</button>` : ""}</section>`;
      })}`;
    }
    const pages = Math.max(1, Math.ceil(list.length / PhxPluginsAdmin.PAGE));
    const page = Math.min(this.page, pages - 1);
    const from = page * PhxPluginsAdmin.PAGE;
    const rows = list.slice(from, from + PhxPluginsAdmin.PAGE);
    return html`${tools}<div class="slist">${rows.map((c) => this.row(c))}</div>
      ${pages > 1 ? html`<nav class="pager" aria-label=${t("plugins.pages")}>
        <span class="muted">${t("plugins.range", { from: from + 1, to: from + rows.length, total: list.length })}</span>
        <button class="ghost" ?disabled=${page === 0} @click=${() => (this.page = page - 1)} aria-label=${t("plugins.prev")}>${icon("ChevronLeft", 14)}</button>
        <span>${page + 1} / ${pages}</span>
        <button class="ghost" ?disabled=${page >= pages - 1} @click=${() => (this.page = page + 1)} aria-label=${t("plugins.next")}>${icon("ChevronRight", 14)}</button>
      </nav>` : ""}`;
  }

  render() {
    const l = this.list;
    return html`<div class="enter">
      <h1>${t("plugins.title")}</h1>
      <phx-admin-settings section="plugins"></phx-admin-settings>
      ${this.requestCard()}
      ${this.error && !this.request ? html`<p class="error">${this.error}</p>` : ""}
      ${l ? html`
        ${!l.enabled ? html`<p class="warn">${t("plugins.server_off")}</p>` : ""}
        <p class="muted">${t("plugins.intro")}</p>
        <h2>${icon("Puzzle", 16)} ${t("plugins.installed_title", { n: l.plugins.length })}</h2>
        ${this.installedList(l.plugins)}
        ${l.store ? html`<h2>${icon("Store", 16)} ${t("plugins.store")}</h2>
          ${this.catalog && this.collections.length ? html`<div class="row" role="group" aria-label=${t("plugins.collections")} style="margin-bottom:10px">
            <button class="ghost" aria-pressed=${this.collection ? "false" : "true"} @click=${() => { this.collection = ""; this.page = 0; }}>${t("plugins.all")}</button>
            ${this.collections.map((col) => html`<button class="ghost" aria-pressed=${this.collection === col.slug ? "true" : "false"} title=${col.description}
              @click=${() => { this.collection = col.slug; this.page = 0; }}>${col.title}</button>`)}</div>
            ${this.collection ? html`<p class="muted">${this.collections.find((col) => col.slug === this.collection)?.description ?? ""}</p>` : ""}` : ""}
          ${this.catalog ? html`${this.updatesBlock()}${this.storeList()}`
            : this.catalogError ? html`<button class="ghost" @click=${this.loadCatalog}>${icon("Store", 14)} ${t("plugins.browse")}</button>` : html`<p class="muted">${t("app.loading")}</p>`}
          ${this.catalogError ? html`<p class="error">${this.catalogError}</p>` : ""}` : ""}
        <h2>${icon("Upload", 16)} ${t("plugins.upload")}</h2>
        <form class="upload" @submit=${this.upload}>
          <label>${t("plugins.package")}<input type="file" name="package" required accept=".phxp,.tgz,.gz,application/gzip"></label>
          <label>${t("plugins.signature")}<input type="file" name="signature" accept=".sig,.json,application/json"></label>
          <p class="muted" style="margin:0;font-size:13px">${t(l.unsigned ? "plugins.unsigned_allowed" : "plugins.signature_hint")}</p>
          <div><button ?disabled=${this.busy || !l.enabled}>${icon("Upload", 14)} ${t("plugins.upload_install")}</button></div>
        </form>` : !this.error ? html`<p class="muted">${t("app.loading")}</p>` : ""}
    </div>`;
  }
}
customElements.define("phx-plugins-admin", PhxPluginsAdmin);
