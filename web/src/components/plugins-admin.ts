import { LitElement, css, html } from "lit";
import { ApiError, api, type CatalogEntry, type PluginCollection, type PluginInfo, type PluginLog, type Project } from "../api";
import { formatSize } from "../files";
import { formatDate, locale, t } from "../i18n";
import { icon } from "../icon";
import { categoryLabel, pluginTile, tileStyles, type TileSource } from "./plugin-tile";
import { permKind, permLabel } from "../plugin-perms";
import { sswitch } from "./settings-ui";
import "./admin-settings";
import { base } from "./shared";
import { toast } from "./toasts";
import { currentUser } from "../state";
import { saveSortPref, sortPref } from "../sortpref";

interface List { plugins: PluginInfo[]; store: boolean; enabled: boolean; unsigned: boolean }
/** Which plugins the list shows. */
type Seg = "all" | "mine" | "updates" | "attention";
/** One plugin of the list: installed, in the store, or both. */
interface Item { id: string; name: string; summary: string; category?: string; tile: TileSource; p?: PluginInfo; c?: CatalogEntry }

/**
 * Plugins of the instance (system admins): install, update, switch, licenses,
 * logs. One list of installed and store plugins on the left, the selected one
 * on the right (variant C of "Plugins page redesign").
 */
export class PhxPluginsAdmin extends LitElement {
  static properties = {
    list: { state: true }, error: { state: true }, busy: { state: true }, catalog: { state: true }, catalogError: { state: true },
    collections: { state: true }, collection: { state: true }, q: { state: true }, seg: { state: true }, sort: { state: true }, sel: { state: true },
    confirming: { state: true }, updatingAll: { state: true }, confirmAll: { state: true }, logs: { state: true }, logsFor: { state: true }, removing: { state: true },
    request: { state: true }, requested: { state: true }, installedReq: { state: true }, ownProjects: { state: true },
  };
  static styles = [base, tileStyles, css`
    :host { display: block; max-width: 1180px; margin: 0 auto; padding: 28px 16px 60px; }
    h1 { margin-bottom: 6px; }
    .intro { color: var(--muted); margin: 0 0 18px; max-width: 72ch; line-height: 1.5; }
    .req { display: grid; gap: 10px; border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); margin-bottom: 18px; }
    .req .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .req select { width: auto; margin-left: 6px; }
    .req header { display: flex; gap: 12px; align-items: flex-start; }
    .req header h3 { font-size: 16px; margin: 0; }
    .warn { border-left: 3px solid var(--bad); padding: 8px 12px; background: var(--surface2); border-radius: 0 var(--radius) var(--radius) 0; font-size: 14px; margin: 0; }
    .warn.soft { border-left-color: var(--signal); }
    /* List and details (variant C of "Plugins page redesign"). */
    .split { display: grid; grid-template-columns: minmax(280px, 360px) minmax(0, 1fr); height: max(560px, calc(100vh - 230px));
      border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.5); background: var(--surface); overflow: hidden; }
    .left { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--line); }
    .lt { display: grid; gap: 8px; padding: 12px; border-bottom: 1px solid var(--line); }
    .lt .row2 { display: flex; gap: 6px; }
    .lt .row2 select { flex: 1; min-width: 0; font-size: 13px; padding: 4px 8px; }
    .seg { display: flex; background: var(--surface2); border-radius: var(--radius); padding: 2px; }
    .seg button { flex: 1; border: 0; background: none; color: var(--muted); padding: 5px 6px; font-size: 13px; font-weight: 500; border-radius: calc(var(--radius) * .8);
      display: inline-flex; gap: 4px; justify-content: center; align-items: baseline; white-space: nowrap; }
    .seg button[aria-pressed="true"] { background: var(--surface); color: var(--fg); box-shadow: 0 1px 2px color-mix(in srgb, var(--shade) 10%, transparent); }
    .seg .n { font: 11.5px var(--font-mono); opacity: .75; }
    .items { overflow: auto; flex: 1; padding-bottom: 8px; }
    .uall { display: grid; gap: 8px; margin: 10px 12px 2px; padding: 8px 10px; border-radius: var(--radius); background: var(--accent-soft); font-size: 13px; }
    .uall .r { display: flex; gap: 8px; align-items: center; }
    .uall .r span { flex: 1; }
    .uall button { padding: 4px 10px; font-size: 12.5px; }
    .grp { font: 600 11.5px var(--font-body); letter-spacing: .06em; text-transform: uppercase; color: var(--muted); padding: 14px 14px 4px; display: flex; gap: 6px; }
    .grp span { font-family: var(--font-mono); font-weight: 400; letter-spacing: 0; }
    .it { display: flex; gap: 10px; align-items: center; width: 100%; border: 0; border-radius: 0; background: none; color: var(--fg); padding: 7px 14px; font-weight: 400; text-align: left; }
    @media (hover: hover) and (pointer: fine) { .it:hover { background: color-mix(in srgb, var(--surface2) 60%, transparent); } }
    .it[aria-current="true"] { background: var(--accent-soft); }
    .it:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .it .t { flex: 1; min-width: 0; }
    .it b { display: block; font-weight: 600; font-size: 13.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .it small { display: block; color: var(--muted); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
    .dot.on { background: var(--good); } .dot.off { background: var(--line); } .dot.up { background: var(--accent); } .dot.att { background: var(--bad); }
    .none { color: var(--muted); padding: 16px 14px; margin: 0; font-size: 14px; }
    .right { overflow: auto; padding: 26px 30px 30px; display: grid; gap: 18px; align-content: start; scroll-margin-top: 72px; }
    .hero { display: flex; gap: 16px; align-items: center; }
    .hero h2 { font-size: 24px; margin: 0; }
    .hero .v { font: 12.5px var(--font-mono); color: var(--muted); margin-top: 3px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .by { display: flex; gap: 4px 14px; flex-wrap: wrap; color: var(--muted); font-size: 13px; }
    .by span { display: inline-flex; gap: 5px; align-items: center; }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; padding-bottom: 18px; border-bottom: 1px solid var(--line); }
    .acts .sp { flex: 1; }
    .acts .onoff { display: inline-flex; gap: 8px; align-items: center; padding: 4px 10px 4px 6px; border: 1px solid var(--line); border-radius: 999px; font-size: 13px; }
    .confirm { display: grid; gap: 8px; }
    .confirm .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .desc { line-height: 1.6; max-width: 66ch; margin: 0; }
    .facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1px; background: var(--line); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
    .facts div { background: var(--surface); padding: 9px 12px; min-width: 0; }
    .facts small { display: block; color: var(--muted); font-size: 12px; }
    .facts b { font-weight: 600; font-size: 14px; }
    h3 { font-size: 14px; margin: 0 0 6px; }
    .perms { list-style: none; margin: 0; padding: 0; display: grid; }
    .perms li { display: grid; grid-template-columns: 22px minmax(0, 1fr); padding: 6px 0; border-bottom: 1px dashed var(--line); font-size: 13.5px; }
    .perms li:last-child { border-bottom: 0; }
    .perms li > svg { margin-top: 2px; color: var(--muted); }
    .perms li.write > svg { color: var(--tc-blue); } .perms li.net > svg { color: var(--signal); }
    .perms code { font-size: 11.5px; color: var(--muted); margin-left: 6px; }
    .perms .new { color: var(--accent); font-weight: 600; font-size: 12px; margin-left: 6px; white-space: nowrap; }
    .legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--muted); margin-top: 6px; }
    .legend span { display: inline-flex; gap: 4px; align-items: center; }
    .legend .write { color: var(--tc-blue); } .legend .net { color: var(--signal); }
    .chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .chip.good { color: var(--good); } .chip.bad { color: var(--bad); } .chip.att { color: var(--signal); }
    details.tech summary { cursor: pointer; color: var(--muted); font-size: 13px; }
    details.tech > div { display: grid; gap: 8px; margin-top: 8px; font-size: 13px; }
    details.tech code { font-size: 12px; color: var(--muted); word-break: break-all; }
    form.inline { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    form.inline input { flex: 1; min-width: 200px; }
    textarea { width: 100%; min-height: 90px; font-family: var(--font-mono); font-size: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    td { padding: 3px 8px 3px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
    td.lv { text-transform: uppercase; color: var(--muted); }
    td.lv.error { color: var(--bad); }
    .empty { display: grid; place-items: center; align-content: center; gap: 8px; color: var(--muted); text-align: center; height: 100%; }
    .foot { display: flex; gap: 8px 18px; flex-wrap: wrap; align-items: center; margin: 12px 0 26px; }
    .foot button { background: none; border: 0; color: var(--muted); padding: 4px 0; font-weight: 500; font-size: 13.5px; }
    @media (hover: hover) and (pointer: fine) { .foot button:hover { color: var(--fg); } }
    dialog { border: 1px solid var(--line); border-radius: var(--radius-card, 12px); background: var(--surface); color: var(--fg); padding: 20px; width: min(520px, 92vw); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    dialog h2 { font-size: 18px; margin: 0 0 12px; }
    .upload { display: grid; gap: 10px; }
    .upload label { display: grid; gap: 4px; font-size: 14px; }
    .upload .row { display: flex; gap: 8px; justify-content: flex-end; }
    .sw { position: relative; width: 34px; height: 20px; padding: 0; border-radius: 999px; background: var(--line); border: 0; flex: none; transition: background var(--dur-fast) var(--ease-out); }
    .sw::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--surface);
      box-shadow: 0 1px 2px color-mix(in srgb, var(--shade) 25%, transparent); transition: transform var(--dur-fast) var(--ease-out); }
    .sw[aria-checked="true"] { background: var(--good); }
    .sw[aria-checked="true"]::after { transform: translateX(14px); }
    .sw:active { transform: none; }
    @media (max-width: 820px) {
      .split { grid-template-columns: minmax(0, 1fr); height: auto; }
      .left { border-right: 0; border-bottom: 1px solid var(--line); }
      .items { max-height: 46vh; }
      .right { padding: 20px 16px; }
      .facts { grid-template-columns: 1fr; }
    }
    @media (prefers-reduced-motion: reduce) { .sw, .sw::after { transition: none; } }
  `];
  list?: List;
  error = "";
  busy = false;
  catalog?: CatalogEntry[];
  catalogError = "";
  collections: PluginCollection[] = [];
  /** The collection chosen as filter ("" = all). */
  collection = "";
  /** The list: search, which plugins, sort; the selected plugin. */
  q = "";
  seg: Seg = "all";
  sort: "name" | "rating" | "new" = sortPref("plugins", ["name", "rating", "new"] as const) ?? "name";
  sel = "";
  /** Install or update waiting for a yes to its permissions (plugin id). */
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
      this.renderRoot.querySelector<HTMLDialogElement>("dialog.up")?.close();
      this.sel = r.id;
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

  /** Permissions grouped by what they allow; those new in an update are marked. */
  private perms(list: string[], added: string[] = []) {
    if (!list.length) return html`<p class="muted" style="margin:0;font-size:13px">${t("plugins.no_perms")}</p>`;
    const ic = { read: "ShieldCheck", write: "Layers", net: "Globe" } as const;
    const order = { net: 0, write: 1, read: 2 } as const;
    const sorted = [...list].sort((a, b) => order[permKind(a)] - order[permKind(b)]);
    const kinds = new Set(list.map(permKind));
    return html`<ul class="perms">${sorted.map((x) => html`<li class=${permKind(x)}>${icon(ic[permKind(x)], 14)}<span>${permLabel(x)}<code>${x}</code>${added.includes(x) ? html`<span class="new">${t("plugins.new_in_update")}</span>` : ""}</span></li>`)}</ul>
      <div class="legend">${(["read", "write", "net"] as const).filter((k) => kinds.has(k)).map((k) => html`<span class=${k}>${icon(ic[k], 12)} ${t(`plugins.perm_kind_${k}` as never)}</span>`)}</div>`;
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



  /** Installed plugins with a newer version in the store. */
  private updates() {
    return (this.catalog ?? []).filter((c) => c.installed && c.installed !== c.version);
  }

  /** Permissions the store version asks for that the installed one does not have. */
  private addedPerms(c: CatalogEntry) {
    const had = new Set(this.list?.plugins.find((p) => p.id === c.id)?.permissions ?? []);
    return c.permissions.filter((x) => !had.has(x));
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

  /** Whether an installed plugin needs a look: a problem, a recall, a missing license. */
  private attention(p: PluginInfo): boolean {
    return !!p.problem || !!p.recall || (p.license.required && !p.license.valid);
  }

  /** Installed and store plugins as one list. */
  private items(): Item[] {
    const by = new Map<string, Item>();
    for (const c of this.catalog ?? []) by.set(c.id, { id: c.id, name: c.name, summary: c.summary, category: c.category, tile: c, c });
    for (const p of this.list?.plugins ?? []) {
      const it = by.get(p.id);
      if (it) it.p = p;
      else by.set(p.id, { id: p.id, name: p.name, summary: p.description ?? "", category: p.category, tile: p, p });
    }
    return [...by.values()];
  }

  /** The version an installed plugin can be updated to, if any. */
  private newer(it: Item): string | undefined {
    if (!it.p) return undefined;
    if (it.c && it.c.version !== it.p.version) return it.c.version;
    return it.p.latest || undefined;
  }

  private inSeg(it: Item, seg: Seg) {
    return { all: true, mine: !!it.p, updates: !!this.newer(it), attention: !!it.p && this.attention(it.p) }[seg];
  }

  /** The items the list shows: segment, collection and search, sorted. */
  private shown(all: Item[]): Item[] {
    const col = this.collections.find((c) => c.slug === this.collection);
    const q = this.q.trim().toLowerCase();
    const list = all.filter((it) => this.inSeg(it, this.seg) && (!col || col.plugins.includes(it.id)) &&
      (!q || `${it.name} ${it.id} ${it.summary} ${it.c?.author ?? ""} ${categoryLabel(it.category)}`.toLowerCase().includes(q)));
    const name = (a: Item, b: Item) => a.name.localeCompare(b.name, locale());
    const by = {
      name,
      rating: (a: Item, b: Item) => (b.c?.rating ?? 0) - (a.c?.rating ?? 0) || (b.c?.ratings ?? 0) - (a.c?.ratings ?? 0) || name(a, b),
      new: (a: Item, b: Item) => (b.c?.published ?? "").localeCompare(a.c?.published ?? "") || name(a, b),
    }[this.sort];
    return list.sort(by);
  }

  /** The status dot of a list row: needs a look, update, on, off; none when not installed. */
  private dot(it: Item) {
    const p = it.p;
    if (!p) return "";
    const [cls, key] = this.attention(p) ? ["att", "plugins.dot_attention"] : this.newer(it) ? ["up", "plugins.dot_update"] : p.enabled ? ["on", "plugins.on"] : ["off", "plugins.off"];
    return html`<span class="dot ${cls}" role="img" title=${t(key as never)} aria-label=${t(key as never)}></span>`;
  }

  private select(id: string) {
    if (this.sel === id) return;
    this.sel = id;
    this.confirming = "";
    this.removing = "";
    this.logsFor = "";
    if (matchMedia("(max-width: 820px)").matches) void this.updateComplete.then(() => this.renderRoot.querySelector(".right")?.scrollIntoView({ block: "start" }));
  }

  /** Up and down move through the list. */
  private onListKey(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...this.renderRoot.querySelectorAll<HTMLButtonElement>(".it")];
    const i = rows.indexOf(e.target as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    next.focus();
    next.click();
  }

  private row(it: Item, cur: string) {
    return html`<button class="it" aria-current=${it.id === cur ? "true" : "false"} @click=${() => this.select(it.id)}>
      ${pluginTile(it.tile, 30)}<span class="t"><b>${it.name}</b><small>${it.summary}</small></span>${this.dot(it)}</button>`;
  }

  private left(all: Item[], list: Item[], cur: string) {
    const ups = this.updates();
    const run = this.updatingAll;
    const many = ups.filter((c) => !c.recall).length;
    const n = (s: Seg) => all.filter((it) => this.inSeg(it, s)).length;
    const segs: [Seg, string][] = [["all", "plugins.all"], ["mine", "plugins.seg_installed"], ["updates", "plugins.seg_updates"]];
    if (n("attention")) segs.push(["attention", "plugins.seg_attention"]);
    const grouped = this.sort === "name" && !this.collection;
    const cats = [...new Set(list.map((it) => it.category ?? "other"))].sort((a, b) => categoryLabel(a).localeCompare(categoryLabel(b), locale()));
    return html`<div class="left">
      <div class="lt">
        <input type="search" .value=${this.q} placeholder=${t("plugins.search")} aria-label=${t("plugins.search")} @input=${(e: Event) => (this.q = (e.target as HTMLInputElement).value)}>
        <div class="seg" role="group" aria-label=${t("plugins.state_filter")}>${segs.map(([s, k]) => html`<button aria-pressed=${this.seg === s ? "true" : "false"} @click=${() => (this.seg = s)}>${t(k as never)} <span class="n">${n(s)}</span></button>`)}</div>
        ${this.catalog ? html`<div class="row2">
          ${this.collections.length ? html`<select aria-label=${t("plugins.collections")} @change=${(e: Event) => (this.collection = (e.target as HTMLSelectElement).value)}>
            <option value="" ?selected=${!this.collection}>${t("plugins.all_collections")}</option>
            ${this.collections.map((col) => html`<option value=${col.slug} ?selected=${this.collection === col.slug} title=${col.description}>${col.title}</option>`)}</select>` : ""}
          <select aria-label=${t("plugins.sort")} @change=${(e: Event) => { const v = (e.target as HTMLSelectElement).value as "name"; saveSortPref("plugins", v); this.sort = v; }}>
            <option value="name" ?selected=${this.sort === "name"}>${t("plugins.sort_name")}</option>
            <option value="rating" ?selected=${this.sort === "rating"}>${t("plugins.sort_rating")}</option>
            <option value="new" ?selected=${this.sort === "new"}>${t("plugins.sort_new")}</option>
          </select></div>` : ""}
      </div>
      <div class="items" @keydown=${this.onListKey}>
        ${ups.length ? html`<div class="uall"><div class="r"><span>${t("plugins.updates_title", { n: ups.length })}</span>
            ${many > 1 && !this.confirmAll ? html`<button ?disabled=${this.busy} @click=${() => this.updateAll()}>${run ? t("plugins.update_all_progress", { done: run.done, total: run.total }) : t("plugins.update_all")}</button>` : ""}</div>
          ${this.confirmAll ? html`<span>${t("plugins.update_all_perms")}</span>
            <div class="r"><button ?disabled=${this.busy} @click=${() => this.updateAll(true)}>${t("plugins.update_all_confirm")}</button>
              <button class="ghost" @click=${() => (this.confirmAll = false)}>${t("doc.cancel")}</button></div>` : ""}</div>` : ""}
        ${this.catalogError ? html`<p class="none error">${this.catalogError} <button class="ghost" @click=${this.loadCatalog}>${t("plugins.browse")}</button></p>` : ""}
        ${this.list?.store && !this.catalog && !this.catalogError ? html`<p class="none">${t("app.loading")}</p>` : ""}
        ${!list.length ? html`<p class="none">${t(all.length ? "plugins.store_no_match" : "plugins.none")}</p>`
          : grouped ? cats.map((k) => { const l = list.filter((it) => (it.category ?? "other") === k); return html`<div class="grp">${categoryLabel(k)} <span>${l.length}</span></div>${l.map((it) => this.row(it, cur))}`; })
          : list.map((it) => this.row(it, cur))}
      </div>
    </div>`;
  }

  /** Install or update: straight away without new permissions or a recall, else after a yes. */
  private get(it: Item) {
    const to = this.newer(it) ?? (it.p ? undefined : it.c?.version);
    if (!to) return;
    const added = it.c ? (it.p ? this.addedPerms(it.c) : it.c.permissions) : [];
    if (added.length || it.c?.recall) this.confirming = it.id;
    else void this.install(it.id, to);
  }

  private detail(it: Item) {
    const p = it.p, c = it.c;
    const to = this.newer(it);
    const added = p && c && to ? this.addedPerms(c) : !p && c ? c.permissions : [];
    const recall = p?.recall || (c?.recall ? "warning" : "");
    const recallNote = p?.recallNote ?? c?.recallNote;
    const perms = c && (to || !p) ? c.permissions : p?.permissions ?? [];
    const version = p ? (to ? t("plugins.v_update", { from: p.version, to }) : t("plugins.v_installed", { version: p.version })) : t("plugins.v_store", { version: c?.version ?? "" });
    return html`
      <div class="hero">${pluginTile(it.tile, 64)}<div><h2>${it.name}</h2>
        <div class="v">${version}${c?.channel === "beta" ? html`<span class="chip att" title=${t("plugins.beta_hint")}>${t("plugins.beta")}</span>` : ""}</div></div></div>
      ${c ? html`<div class="by"><span>${c.author}</span>${c.verified ? html`<span>${icon("BadgeCheck", 13)} ${t("plugins.verified_author")}</span>` : ""}
        ${c.authorDomain ? html`<span title=${t("plugins.domain_verified", { domain: c.authorDomain })}>${icon("Globe", 13)} ${c.authorDomain}</span>` : ""}
        <span>${categoryLabel(it.category)}</span>
        ${c.ratings ? html`<span title=${t("plugins.rating", { avg: c.rating ?? 0, n: c.ratings })}>${icon("Star", 13)} ${(c.rating ?? 0).toLocaleString(locale(), { maximumFractionDigits: 1 })} (${c.ratings})</span>` : ""}</div>`
        : html`<div class="by"><span>${categoryLabel(it.category)}</span></div>`}
      ${recall ? html`<p class="warn ${recall === "warning" ? "soft" : ""}">${icon("TriangleAlert", 14)} <b>${t(recall === "critical" ? (p?.criticalPath ? "plugins.recall_critical_path" : "plugins.recall_critical") : "plugins.recall_warning")}</b>
        ${recallNote ? html`<br>${recallNote}` : ""}</p>` : ""}
      ${p?.problem ? html`<p class="warn">${icon("CircleAlert", 14)} ${t(p.problem === "incompatible" ? "plugins.problem_incompatible" : "plugins.problem_manifest", { needs: p.needs ?? "" })}</p>` : ""}
      ${this.confirming === it.id ? html`<div class="warn soft confirm"><b>${t(p ? "plugins.update_perms_confirm" : "plugins.confirm_perms")}</b>
          ${added.length ? html`<span>${added.map((x) => permLabel(x)).join(" · ")}</span>` : ""}
          <div class="row"><button ?disabled=${this.busy} @click=${() => this.install(it.id, (to ?? c?.version)!)}>${t(p ? "plugins.update_allow" : "plugins.install_with_perms")}</button>
            <button class="ghost" @click=${() => (this.confirming = "")}>${t("doc.cancel")}</button></div></div>` : ""}
      <div class="acts">
        ${to ? html`<button ?disabled=${this.busy || this.confirming === it.id} @click=${() => this.get(it)}>${icon("RefreshCw", 14)} ${t("plugins.update_to", { version: to })}</button>`
          : !p && c ? html`<button ?disabled=${this.busy || !!c.recall || this.confirming === it.id || !this.list?.enabled} @click=${() => this.get(it)}>${icon("Download", 14)} ${t("plugins.install")}</button>` : ""}
        ${p ? html`<span class="onoff">${sswitch(p.enabled, t("plugins.switch_label", { name: p.name }), () => void this.toggle(p), this.busy)} ${t(p.enabled ? "plugins.on" : "plugins.off")}</span>` : ""}
        <span class="sp"></span>
        ${p ? html`<button class="ghost" aria-expanded=${this.logsFor === p.id ? "true" : "false"} @click=${() => this.showLogs(p)}>${icon("ScrollText", 14)} ${t("plugins.logs")}</button>
          ${this.removing === p.id
            ? html`<span class="muted" style="font-size:13px">${t("plugins.uninstall_confirm")}</span>
              <button class="danger" ?disabled=${this.busy} @click=${() => this.uninstall(p)}>${t("plugins.uninstall")}</button>
              <button class="ghost" @click=${() => (this.removing = "")}>${t("doc.cancel")}</button>`
            : html`<button class="ghost" @click=${() => (this.removing = p.id)}>${icon("Trash2", 14)} ${t("plugins.uninstall")}</button>`}` : ""}
      </div>
      ${this.logsFor === p?.id ? (this.logs.length ? html`<table>${this.logs.map((l) => html`<tr><td class="muted" style="white-space:nowrap">${formatDate(l.time)}</td>
        <td class="lv ${l.level}">${l.level}</td><td class="mono">${l.msg}</td></tr>`)}</table>` : html`<p class="muted" style="margin:0;font-size:13px">${t("plugins.no_logs")}</p>`) : ""}
      ${(p?.description || it.summary) ? html`<p class="desc">${p?.description || it.summary}</p>` : ""}
      <div class="facts">
        <div><small>${t("plugins.fact_used")}</small><b>${p ? t("plugins.projects_n", { count: p.projects }) : "–"}</b></div>
        <div><small>${t(c?.published ? "plugins.fact_published" : "plugins.fact_installed")}</small><b>${c?.published ? formatDate(c.published) : p ? formatDate(p.installedAt) : "–"}</b></div>
        <div><small>${t("plugins.fact_source")}</small><b>${p ? t(p.source === "store" ? "plugins.from_store" : "plugins.from_upload") : t(c?.channel === "beta" ? "plugins.beta" : "plugins.store")}</b></div>
      </div>
      <div><h3>${t("plugins.perms_what")}</h3>${this.perms(perms, p ? added : [])}</div>
      ${p ? this.license(p) : ""}
      ${p ? html`<details class="tech"><summary>${t("plugins.technical")}</summary><div>
        <div class="chips"><code>${p.id}</code>
          ${p.signed ? html`<span class="chip good" title=${p.signedBy}>${icon("BadgeCheck", 12)} ${t("plugins.signed")}</span>` : html`<span class="chip bad">${icon("TriangleAlert", 12)} ${t("plugins.unsigned")}</span>`}
          <span class="chip">${formatSize(p.size, locale())}</span><span class="chip">${formatDate(p.updatedAt)}</span></div>
        ${p.kinds.length || p.tools.length || p.events.length || p.frontend || p.criticalPath ? html`<div class="chips">
          ${p.kinds.map((k) => html`<span class="chip">${icon("Shapes", 12)} ${k}</span>`)}
          ${p.tools.map((k) => html`<span class="chip">${icon("Bot", 12)} ${k}</span>`)}
          ${p.events.map((k) => html`<span class="chip">${icon("Clock", 12)} ${k}</span>`)}
          ${p.frontend ? html`<span class="chip" title=${t("plugins.frontend_hint")}>${icon("Monitor", 12)} ${t("plugins.frontend")}</span>` : ""}
          ${p.criticalPath ? html`<span class="chip">${icon("ShieldCheck", 12)} ${t("plugins.critical_path")}</span>` : ""}</div>` : ""}
        <code>sha256 ${p.sha256}</code></div></details>` : ""}`;
  }

  private openUpload() {
    this.renderRoot.querySelector<HTMLDialogElement>("dialog.up")?.showModal();
  }

  render() {
    const l = this.list;
    const all = l ? this.items() : [];
    const list = this.shown(all);
    // The selected plugin; else the first update, the first that needs a look, the first shown.
    const pick = all.find((it) => it.id === this.sel) ?? all.find((it) => this.newer(it)) ?? all.find((it) => it.p && this.attention(it.p)) ?? list[0];
    return html`<div class="enter">
      <h1>${t("plugins.title")}</h1>
      ${this.requestCard()}
      ${this.error && !this.request ? html`<p class="error">${this.error}</p>` : ""}
      ${l ? html`
        ${!l.enabled ? html`<p class="warn" style="margin-bottom:14px">${t("plugins.server_off")}</p>` : ""}
        <p class="intro">${t("plugins.intro")}</p>
        <div class="split">
          ${this.left(all, list, pick?.id ?? "")}
          <div class="right" aria-live="polite">${pick ? this.detail(pick) : html`<div class="empty">${icon("Puzzle", 28)}<span>${t("plugins.pick_hint")}</span></div>`}</div>
        </div>
        <div class="foot"><button @click=${this.openUpload}>${icon("Upload", 14)} ${t("plugins.upload")}</button></div>
        <phx-admin-settings section="plugins"></phx-admin-settings>
        <dialog class="up" aria-labelledby="up-title">
          <h2 id="up-title">${t("plugins.upload")}</h2>
          <form class="upload" @submit=${this.upload}>
            <label>${t("plugins.package")}<input type="file" name="package" required accept=".phxp,.tgz,.gz,application/gzip"></label>
            <label>${t("plugins.signature")}<input type="file" name="signature" accept=".sig,.json,application/json"></label>
            <p class="muted" style="margin:0;font-size:13px">${t(l.unsigned ? "plugins.unsigned_allowed" : "plugins.signature_hint")}</p>
            <div class="row"><button type="button" class="ghost" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("dialog.up")?.close()}>${t("doc.cancel")}</button>
              <button ?disabled=${this.busy || !l.enabled}>${icon("Upload", 14)} ${t("plugins.upload_install")}</button></div>
          </form>
        </dialog>` : !this.error ? html`<p class="muted">${t("app.loading")}</p>` : ""}
    </div>`;
  }
}
customElements.define("phx-plugins-admin", PhxPluginsAdmin);
