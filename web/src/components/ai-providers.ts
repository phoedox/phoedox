import { LitElement, css, html, nothing } from "lit";
import { ApiError, api } from "../api";
import { locale, t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";
import { toast } from "./toasts";

/** Prices in US dollars per million tokens (ADR-0099). */
export interface AIPriceFlat { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number }
/** Prices of calls with at least minInput input tokens (input and cache). */
export interface AITier extends AIPriceFlat { minInput: number }
export interface AIPrice extends AIPriceFlat { tiers?: AITier[] }
export interface AIModel extends AIPrice {
  id: string; label?: string; charge?: AIPrice;
  /** Own price as a markup on the cost in percent (20 = cost + 20 %); replaces charge when set. */
  chargePercent?: number;
}

/** The price Phoedox charges for a model (same rule as the server). */
export function chargeOf(m: AIModel): AIPrice {
  if (m.chargePercent != null) return scale(costOf(m), 1 + m.chargePercent / 100);
  return m.charge ?? costOf(m);
}

/** What the provider charges for a model. */
export function costOf(m: AIModel): AIPrice {
  return { input: m.input, output: m.output, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite, cacheWrite1h: m.cacheWrite1h, tiers: m.tiers };
}

/** Every price (base and tiers) times f, rounded like the server. */
export function scale(p: AIPrice, f: number): AIPrice {
  const r = (v?: number) => (v == null ? v : Math.round(v * f * 1e9) / 1e9);
  const flat = (x: AIPriceFlat) => ({ input: r(x.input)!, output: r(x.output)!, cacheRead: r(x.cacheRead)!, cacheWrite: r(x.cacheWrite)!, cacheWrite1h: r(x.cacheWrite1h) });
  return { ...flat(p), tiers: p.tiers?.map((t) => ({ ...flat(t), minInput: t.minInput })) };
}

type PriceKey = keyof AIPriceFlat;
const PRICE_KEYS = ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h"] as const;
const PRICE_LABEL = { input: "ai_providers.price_in", output: "ai_providers.price_out", cacheRead: "ai_providers.price_cache_read", cacheWrite: "ai_providers.price_cache_write", cacheWrite1h: "ai_providers.price_cache_write_1h" } as const;

/** A proposed price from a source (POST …/ai/prices). */
interface PriceChange { model: string; label?: string; match: string; new?: boolean; old?: AIPrice; price: AIPrice }
interface PriceLoad { source: string; updated?: string; changes: PriceChange[]; same: number; unknown: string[]; noPrice?: string[] }
type PriceSource = "phoedox" | "openrouter" | "provider";
export interface AIProvider {
  id: string; orgId?: string; name: string; kind: "anthropic" | "openai"; baseUrl: string; hasKey: boolean; builtIn?: boolean;
  effort?: string; models: AIModel[]; enabled: boolean; showName?: boolean;
}

/** Presets for the form; prices of other providers come from their price lists. */
export const PRESETS: { key: string; name: string; kind: AIProvider["kind"]; url: string; effort?: string; models?: AIModel[] }[] = [
  { key: "anthropic", name: "Anthropic", kind: "anthropic", url: "", effort: "medium", models: [
    { id: "claude-opus-5-5", input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
    { id: "claude-sonnet-5-5", input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 },
    { id: "claude-haiku-5-5", input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2,
      tiers: [{ minInput: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, cacheWrite1h: 1 }] },
  ] },
  { key: "openai", name: "OpenAI", kind: "openai", url: "https://api.openai.com/v1" },
  { key: "mistral", name: "Mistral", kind: "openai", url: "https://api.mistral.ai/v1" },
  { key: "kimi", name: "Kimi (Moonshot)", kind: "openai", url: "https://api.moonshot.ai/v1" },
  { key: "openrouter", name: "OpenRouter", kind: "openai", url: "https://openrouter.ai/api/v1" },
  { key: "ollama", name: "Ollama", kind: "openai", url: "http://localhost:11434/v1" },
  { key: "gateway", name: "", kind: "openai", url: "" },
];

interface Draft { id: string; name: string; kind: AIProvider["kind"]; baseUrl: string; apiKey: string; keepKey: boolean; effort: string; models: AIModel[]; enabled: boolean; showName: boolean }

const emptyModel = (id = ""): AIModel => ({ id, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const fmtNum = (v: number) => v.toLocaleString(locale(), { maximumFractionDigits: 4 });

/** Model providers of the instance (org "") or an organization (ADR-0067). */
export class PhxAIProviders extends LitElement {
  static properties = { org: {}, list: { state: true }, draft: { state: true }, found: { state: true }, busy: { state: true },
    source: { state: true }, loaded: { state: true }, picked: { state: true } };
  static styles = [base, css`
    :host { display: grid; gap: 10px; }
    .prov { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); padding: 10px 12px; display: grid; gap: 6px; background: var(--surface); }
    .prov header { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .prov header strong { flex: 1; min-width: 0; }
    .prov header button { padding: 4px 8px; }
    .meta { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
    .models { display: flex; gap: 4px; flex-wrap: wrap; }
    form { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); padding: 12px; display: grid; gap: 10px; background: var(--surface); }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .model { border: 1px solid var(--line); border-radius: var(--radius); padding: 8px; display: grid; gap: 6px; background: var(--bg); }
    .model .head { display: grid; grid-template-columns: 1fr 1fr auto; gap: 6px; }
    .model input { padding: 5px 6px; font-size: 13px; }
    .model button { padding: 4px 6px; }
    .prices { display: grid; grid-template-columns: 110px repeat(5, minmax(0, 1fr)) 28px; gap: 6px; align-items: end; }
    .prices.tier button { width: 28px; padding: 4px 0; }
    .prices.tier .what input { width: 100%; }
    .tiers { display: grid; gap: 6px; }
    .tiers .add { justify-self: start; font-size: 12px; padding: 3px 8px; }
    .load { border: 1px solid var(--line); border-radius: var(--radius); padding: 10px; display: grid; gap: 8px; background: var(--bg); }
    .load header { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
    .load header small { color: var(--muted); }
    .load ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; max-height: 320px; overflow: auto; }
    .load li label { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 8px; align-items: start; font-size: 13px; padding: 4px; border-radius: calc(var(--radius) * 0.75); }
    .load li label:hover { background: var(--surface2); }
    .load li .diff { grid-column: 2; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .load li .diff b { color: var(--fg); font-weight: 600; }
    .load .new { font-size: 11px; color: var(--accent); border: 1px solid currentColor; border-radius: 99px; padding: 0 6px; margin-left: 4px; }
    /* The button lines up with the select, not with the label above it. */
    .loader { display: flex; gap: 6px; align-items: flex-end; flex-wrap: wrap; }
    .loader select { width: auto; }
    .prices .what { font-size: 12px; color: var(--muted); align-self: center; }
    label.price { display: grid; gap: 2px; font-size: 11px; color: var(--muted); }
    .mode { display: inline-flex; border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
    .mode button { border: 0; border-radius: 0; background: var(--surface); color: var(--fg); padding: 4px 10px; font-size: 12.5px; }
    .mode button + button { border-left: 1px solid var(--line); }
    .mode button[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
    .pct { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; }
    .pct input { width: 90px; }
    .result { font-size: 12.5px; color: var(--muted); display: grid; grid-template-columns: 110px repeat(5, minmax(0, 1fr)) 28px; gap: 6px; }
    .result .cell { display: grid; gap: 2px; } .result .cell small { font-size: 11px; }
    .result > span:first-child { align-self: center; font-size: 12px; }
    .result b { color: var(--fg); font-variant-numeric: tabular-nums; font-weight: 600; }
    .result .up { color: var(--good); } .result .down { color: var(--bad); }
    .ownrow { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; }
    @media (max-width: 600px) { .result { grid-template-columns: repeat(2, minmax(0, 1fr)); } .result > span:first-child { grid-column: 1 / -1; } }
    label.switch.small { font-size: 13px; }
    @media (max-width: 600px) { .prices, .prices.tier { grid-template-columns: repeat(2, minmax(0, 1fr)); } .prices .what { grid-column: 1 / -1; } .model .head { grid-template-columns: 1fr auto; } }
    .found { display: flex; gap: 4px; flex-wrap: wrap; }
    .found button { font-weight: 400; font-size: 12px; padding: 3px 8px; }
    label.switch { display: flex; gap: 8px; align-items: center; font-size: 14px; }
    label.switch input { width: auto; }
    p.hint { margin: 0; font-size: 12px; color: var(--muted); }
    @media (max-width: 600px) { .grid2 { grid-template-columns: 1fr; } }
  `];
  org = "";
  list: AIProvider[] = [];
  draft?: Draft;
  found: string[] = [];
  busy = false;
  source: PriceSource = "phoedox";
  loaded?: PriceLoad;
  picked = new Set<string>();

  private get path() {
    return this.org ? `/orgs/${this.org}/ai/providers` : "/admin/ai/providers";
  }

  private get pricesPath() {
    return this.org ? `/orgs/${this.org}/ai/prices` : "/admin/ai/prices";
  }

  async connectedCallback() {
    super.connectedCallback();
    await this.load();
  }

  private async load() {
    this.list = (await api<AIProvider[]>("GET", this.path).catch(() => [])) ?? [];
    this.dispatchEvent(new CustomEvent("changed", { detail: this.list }));
  }

  private fail(e: unknown) {
    toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
  }

  private start(preset: string) {
    const p = PRESETS.find((x) => x.key === preset) ?? PRESETS[0];
    this.found = [];
    this.loaded = undefined;
    this.draft = { id: "", name: p.name, kind: p.kind, baseUrl: p.url, apiKey: "", keepKey: false, effort: p.effort ?? "", models: (p.models ?? []).map((m) => ({ ...m })), enabled: true, showName: false };
  }

  private edit(p: AIProvider) {
    this.found = [];
    this.loaded = undefined;
    this.draft = { id: p.id, name: p.name, kind: p.kind, baseUrl: p.baseUrl, apiKey: "", keepKey: p.hasKey, effort: p.effort ?? "", models: p.models.map((m) => ({ ...m })), enabled: p.enabled, showName: !!p.showName };
  }

  private async save(e: Event) {
    e.preventDefault();
    const d = this.draft!;
    const body: Record<string, unknown> = { name: d.name, kind: d.kind, baseUrl: d.baseUrl, effort: d.kind === "anthropic" ? d.effort : "", models: d.models.filter((m) => m.id.trim()), enabled: d.enabled, showName: d.showName };
    if (d.apiKey || !d.keepKey) body.apiKey = d.apiKey;
    this.busy = true;
    try {
      const saved = await api<AIProvider>(d.id ? "PUT" : "POST", d.id ? `${this.path}/${d.id}` : this.path, body);
      toast(t("ai_providers.saved"));
      await this.load();
      // Stay in the form after adding, so models can be loaded from the provider.
      this.edit(saved);
      if (!d.id && !saved.models.length) await this.discover();
    } catch (err) {
      this.fail(err);
    } finally {
      this.busy = false;
    }
  }

  private async discover() {
    if (!this.draft?.id) return;
    this.busy = true;
    try {
      const have = new Set(this.draft.models.map((m) => m.id));
      this.found = (await api<string[]>("POST", `${this.path}/${this.draft.id}/models`)).filter((id) => !have.has(id));
      if (!this.found.length) toast(t("ai_providers.no_new_models"));
    } catch (err) {
      this.fail(err);
    } finally {
      this.busy = false;
    }
  }

  private async removeProvider(p: AIProvider) {
    if (!confirm(t("ai_providers.delete_confirm", { name: p.name }))) return;
    try {
      await api("DELETE", `${this.path}/${p.id}`);
      await this.load();
    } catch (err) {
      this.fail(err);
    }
  }

  private async toggle(p: AIProvider, on: boolean) {
    try {
      await api("PUT", `${this.path}/${p.id}`, { name: p.name, kind: p.kind, baseUrl: p.baseUrl, effort: p.effort ?? "", models: p.models, enabled: on });
      await this.load();
    } catch (err) {
      this.fail(err);
    }
  }

  private setModel(i: number, patch: Partial<AIModel>) {
    const models = this.draft!.models.slice();
    models[i] = { ...models[i], ...patch };
    this.draft = { ...this.draft!, models };
  }

  private num(v: string) {
    const n = Number(v.replace(",", "."));
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }

  private priceInputs(p: AIPriceFlat | undefined, base: AIPriceFlat, set: (k: PriceKey, v: number | undefined) => void) {
    return PRICE_KEYS.map((k) => {
      const v = p?.[k];
      // An empty one-hour price means twice the input price (Anthropic's rule).
      const ph = k === "cacheWrite1h" ? t("ai_providers.cache_1h_default", { v: fmtNum(2 * (p ?? base).input) }) : p ? "" : String(base[k] ?? "");
      return html`<label class="price">${t(PRICE_LABEL[k])}
        <input type="number" min="0" step="0.001" .value=${v == null || (k === "cacheWrite1h" && !v) ? "" : String(v)} placeholder=${ph}
          @input=${(e: Event) => { const raw = (e.target as HTMLInputElement).value; set(k, k === "cacheWrite1h" && raw.trim() === "" ? undefined : this.num(raw)); }}></label>`;
    });
  }

  /** Prices by input size: one row per tier, sorted by size. */
  private tiersEditor(p: AIPrice, set: (tiers: AITier[] | undefined) => void) {
    const tiers = p.tiers ?? [];
    const put = (i: number, patch: Partial<AITier>) => set(tiers.map((x, k) => (k === i ? { ...x, ...patch } : x)));
    return html`<div class="tiers">
      ${tiers.map((tier, i) => html`<div class="prices tier">
        <label class="price what">${t("ai_providers.tier_from")}
          <input type="number" min="1" step="1000" required .value=${String(tier.minInput)} aria-label=${t("ai_providers.tier_from")}
            @change=${(e: Event) => put(i, { minInput: Math.max(1, Math.round(this.num((e.target as HTMLInputElement).value))) })}></label>
        ${this.priceInputs(tier, tier, (k, v) => put(i, { [k]: v }))}
        <button type="button" class="ghost" aria-label=${t("ai_providers.remove_tier")} @click=${() => set(tiers.length > 1 ? tiers.filter((_, k) => k !== i) : undefined)}>${icon("X", 13)}</button>
      </div>`)}
      ${tiers.length < 10 ? html`<button type="button" class="ghost add" title=${t("ai_providers.tiers_hint")}
        @click=${() => set([...tiers, { minInput: tiers.length ? Math.max(...tiers.map((x) => x.minInput)) * 2 : 200000, input: p.input, output: p.output, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite, cacheWrite1h: p.cacheWrite1h }])}>
        ${icon("Plus", 12)} ${t("ai_providers.add_tier")}</button>` : nothing}
    </div>`;
  }

  /** Asks a source for prices of the form's models (nothing is saved). */
  private async loadPrices() {
    const d = this.draft!;
    this.busy = true;
    try {
      const res = await api<PriceLoad>("POST", this.pricesPath, { source: this.source, provider: d.id, models: d.models.filter((m) => m.id.trim()) });
      this.loaded = res;
      this.picked = new Set(res.changes.filter((c) => !c.new).map((c) => c.model));
      if (!res.changes.length) toast(t("ai_providers.load_none"));
    } catch (err) {
      this.fail(err);
    } finally {
      this.busy = false;
    }
  }

  /** Puts the chosen prices into the form; markups in percent follow. */
  private applyPrices() {
    const l = this.loaded!;
    const models = this.draft!.models.slice();
    for (const c of l.changes) {
      if (!this.picked.has(c.model)) continue;
      const p = { input: c.price.input, output: c.price.output, cacheRead: c.price.cacheRead, cacheWrite: c.price.cacheWrite, cacheWrite1h: c.price.cacheWrite1h, tiers: c.price.tiers };
      const i = models.findIndex((m) => m.id === c.model);
      if (i >= 0) models[i] = { ...models[i], ...p };
      else models.push({ id: c.model, label: c.label, ...p });
    }
    this.draft = { ...this.draft!, models };
    this.loaded = undefined;
    toast(t("ai_providers.load_applied"));
  }

  /** "Input $1 → $4 · Output …" for the prices that change. */
  private diffText(c: PriceChange) {
    const fmt = (v?: number) => `$${(v ?? 0).toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
    const parts = PRICE_KEYS.filter((k) => !c.old || (c.old[k] ?? 0) !== (c.price[k] ?? 0)).map((k) =>
      html`${t(PRICE_LABEL[k])} ${c.old ? html`${fmt(c.old[k])} → ` : nothing}<b>${fmt(c.price[k])}</b>`);
    const tiers = c.price.tiers ?? [];
    const tierChanged = JSON.stringify(c.old?.tiers ?? []) !== JSON.stringify(tiers);
    if (tierChanged) {
      parts.push(tiers.length
        ? html`${tiers.map((x) => t("ai_providers.tier_short", { n: x.minInput.toLocaleString(locale()), in: fmt(x.input), out: fmt(x.output) })).join(" · ")}`
        : html`${t("ai_providers.load_no_tiers")}`);
    }
    return parts.map((x, i) => html`${i ? " · " : ""}${x}`);
  }

  private loadPanel() {
    const l = this.loaded!;
    const n = l.changes.filter((c) => this.picked.has(c.model)).length;
    const pick = (id: string, on: boolean) => { const s = new Set(this.picked); if (on) s.add(id); else s.delete(id); this.picked = s; };
    return html`<div class="load" role="group" aria-label=${t("ai_providers.load_title")}>
      <header><strong>${t("ai_providers.load_title")}</strong>
        <small>${t(`ai_providers.source_${l.source as PriceSource}`)}${l.updated ? ` · ${t("ai_providers.load_updated", { date: l.updated })}` : ""}${l.same ? ` · ${t("ai_providers.load_same", { n: l.same })}` : ""}</small></header>
      ${l.changes.length ? html`<ul>${l.changes.map((c) => html`<li><label>
        <input type="checkbox" .checked=${this.picked.has(c.model)} @change=${(e: Event) => pick(c.model, (e.target as HTMLInputElement).checked)}>
        <span>${c.label || c.model}${c.label ? html` <small class="meta">${c.model}</small>` : nothing}${c.new ? html`<span class="new">${t("ai_providers.load_new")}</span>` : nothing}${c.match !== c.model ? html` <small class="meta">← ${c.match}</small>` : nothing}</span>
        <span class="diff">${this.diffText(c)}</span></label></li>`)}</ul>` : html`<p class="hint">${t("ai_providers.load_none")}</p>`}
      ${l.unknown.length ? html`<p class="hint">${t("ai_providers.load_unknown", { ids: l.unknown.join(", ") })}</p>` : nothing}
      ${l.noPrice?.length ? html`<p class="hint">${t("ai_providers.load_noprice", { ids: l.noPrice.slice(0, 20).join(", ") + (l.noPrice.length > 20 ? " …" : "") })}</p>` : nothing}
      <p class="hint">${t("ai_providers.load_hint")}</p>
      <div class="row">
        ${l.changes.length ? html`<button type="button" ?disabled=${!n} @click=${this.applyPrices}>${t("ai_providers.load_apply", { n })}</button>` : nothing}
        <button type="button" class="ghost" @click=${() => (this.loaded = undefined)}>${t("doc.cancel")}</button>
      </div>
    </div>`;
  }

  /** The markup in percent that own prices amount to (input price, else output). */
  private percentOf(m: AIModel) {
    const c = m.charge;
    if (!c) return 0;
    const base = m.input || m.output;
    const own = m.input ? c.input : c.output;
    return base ? Math.round((own / base - 1) * 1000) / 10 : 0;
  }

  /** What Phoedox charges, per price, with the difference to the cost. */
  private result(m: AIModel) {
    const c = chargeOf(m);
    const fmt = (v: number) => `$${v.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
    const row = (label: string, cost: AIPriceFlat, own: AIPriceFlat) => html`<div class="result" aria-live="polite"><span>${label}</span>
      ${PRICE_KEYS.map((k) => {
        const base = k === "cacheWrite1h" ? cost[k] || 2 * cost.input : cost[k];
        const v = k === "cacheWrite1h" ? own[k] || 2 * own.input : own[k];
        const diff = base ? Math.round((v / base - 1) * 1000) / 10 : 0;
        return html`<span class="cell"><small>${t(PRICE_LABEL[k])}</small><span><b>${fmt(v)}</b>${base && diff ? html` <span class=${diff > 0 ? "up" : "down"}>${diff > 0 ? "+" : ""}${diff.toLocaleString(locale())} %</span>` : nothing}</span></span>`;
      })}</div>`;
    const tiers = (c.tiers ?? []).slice().sort((a, b) => a.minInput - b.minInput);
    return html`${row(t("ai_providers.result"), m, c)}
      ${tiers.map((x) => row(t("ai_providers.tier_result", { n: x.minInput.toLocaleString(locale()) }), m.tiers?.find((y) => y.minInput === x.minInput) ?? x, x))}`;
  }

  private modelRow(m: AIModel, i: number) {
    const d = this.draft!;
    const charge = m.charge;
    const pct = m.chargePercent != null;
    const own = pct || !!charge;
    return html`<div class="model">
      <div class="head">
        <input required .value=${m.id} placeholder=${t("ai_providers.model_id")} aria-label=${t("ai_providers.model_id")} @input=${(e: Event) => this.setModel(i, { id: (e.target as HTMLInputElement).value })}>
        <input .value=${m.label ?? ""} placeholder=${t("ai_providers.model_label")} aria-label=${t("ai_providers.model_label")} @input=${(e: Event) => this.setModel(i, { label: (e.target as HTMLInputElement).value })}>
        <button type="button" class="ghost" aria-label=${t("ai_providers.remove_model")} @click=${() => (this.draft = { ...d, models: d.models.filter((_, k) => k !== i) })}>${icon("X", 13)}</button>
      </div>
      <div class="prices"><span class="what">${t("ai_providers.cost")}</span>${this.priceInputs(m, m, (k, v) => this.setModel(i, { [k]: v }))}</div>
      ${this.tiersEditor(m, (tiers) => this.setModel(i, { tiers }))}
      <label class="switch small"><input type="checkbox" .checked=${own}
        @change=${(e: Event) => this.setModel(i, (e.target as HTMLInputElement).checked ? { chargePercent: 0, charge: undefined } : { charge: undefined, chargePercent: undefined })}>
        ${t("ai_providers.own_price")}</label>
      ${own ? html`<div class="ownrow">
          <span class="mode" role="group" aria-label=${t("ai_providers.own_price_mode")}>
            <button type="button" aria-pressed=${pct ? "true" : "false"} @click=${() => this.setModel(i, { chargePercent: this.percentOf(m), charge: undefined })}>${t("ai_providers.mode_percent")}</button>
            <button type="button" aria-pressed=${pct ? "false" : "true"} @click=${() => this.setModel(i, { charge: chargeOf(m), chargePercent: undefined })}>${t("ai_providers.mode_prices")}</button>
          </span>
          ${pct ? html`<label class="pct">${t("ai_providers.markup")}
            <input type="number" step="1" min="-100" max="1000" .value=${String(m.chargePercent)} aria-label=${t("ai_providers.markup")}
              @input=${(e: Event) => { const v = Number((e.target as HTMLInputElement).value.replace(",", ".")); this.setModel(i, { chargePercent: Number.isFinite(v) ? Math.max(-100, Math.min(1000, v)) : 0 }); }}> %</label>` : nothing}
        </div>
        ${pct ? nothing : html`<div class="prices"><span class="what">${t("ai_providers.charge")}</span>${this.priceInputs(charge, m, (k, v) => this.setModel(i, { charge: { ...(charge ?? chargeOf(m)), [k]: v } }))}</div>
          ${this.tiersEditor(charge ?? chargeOf(m), (tiers) => this.setModel(i, { charge: { ...(charge ?? chargeOf(m)), tiers } }))}`}
        ${this.result(m)}` : nothing}
    </div>`;
  }

  private form() {
    const d = this.draft!;
    const set = (patch: Partial<Draft>) => (this.draft = { ...d, ...patch });
    return html`<form @submit=${this.save}>
      <div class="grid2">
        <label class="field">${t("ai_providers.name")}<input required maxlength="80" .value=${d.name} @input=${(e: Event) => set({ name: (e.target as HTMLInputElement).value })}></label>
        <label class="field">${t("ai_providers.kind")}<select .value=${d.kind} @change=${(e: Event) => set({ kind: (e.target as HTMLSelectElement).value as AIProvider["kind"] })}>
          <option value="anthropic" ?selected=${d.kind === "anthropic"}>Anthropic (Messages API)</option>
          <option value="openai" ?selected=${d.kind === "openai"}>${t("ai_providers.kind_openai")}</option></select></label>
      </div>
      <label class="field">${t("ai_providers.base_url")}<input type="url" .value=${d.baseUrl} ?required=${d.kind === "openai"}
        placeholder=${d.kind === "anthropic" ? "https://api.anthropic.com" : "https://…/v1"} @input=${(e: Event) => set({ baseUrl: (e.target as HTMLInputElement).value })}></label>
      <p class="hint">${t(d.kind === "openai" ? "ai_providers.base_url_hint_openai" : "ai_providers.base_url_hint_anthropic")}${this.org ? ` ${t("ai_providers.org_network_hint")}` : ""}</p>
      <label class="field">${t("ai_providers.api_key")}<input type="password" autocomplete="off" .value=${d.apiKey}
        placeholder=${d.keepKey ? t("ai_providers.key_kept") : ""} @input=${(e: Event) => set({ apiKey: (e.target as HTMLInputElement).value })}></label>
      ${d.keepKey ? html`<label class="switch"><input type="checkbox" .checked=${!d.keepKey} @change=${(e: Event) => set({ keepKey: !(e.target as HTMLInputElement).checked })}> ${t("ai_providers.remove_key")}</label>` : nothing}
      ${d.kind === "anthropic" ? html`<label class="field">${t("ai_providers.effort")}<select @change=${(e: Event) => set({ effort: (e.target as HTMLSelectElement).value })}>
        ${["", "low", "medium", "high", "xhigh", "max"].map((v) => html`<option value=${v} ?selected=${d.effort === v}>${v || t("ai_providers.effort_none")}</option>`)}</select></label>` : nothing}

      <label class="switch"><input type="checkbox" .checked=${d.showName} @change=${(e: Event) => set({ showName: (e.target as HTMLInputElement).checked })}> ${t("ai_providers.show_name")}</label>
      <p class="hint">${t("ai_providers.show_name_hint")}</p>

      <strong>${t("ai_providers.models")}</strong>
      <p class="hint">${t("ai_providers.prices_hint")}</p>
      ${d.models.map((m, i) => this.modelRow(m, i))}
      <div class="row">
        <button type="button" class="ghost" @click=${() => (this.draft = { ...d, models: [...d.models, emptyModel()] })}>${icon("Plus", 13)} ${t("ai_providers.add_model")}</button>
        ${d.id ? html`<button type="button" class="ghost" ?disabled=${this.busy} @click=${this.discover}>${icon("RefreshCw", 13)} ${t("ai_providers.discover")}</button>` : html`<span class="hint">${t("ai_providers.discover_after_save")}</span>`}
      </div>
      <div class="loader">
        <label class="field">${t("ai_providers.source")}<select @change=${(e: Event) => (this.source = (e.target as HTMLSelectElement).value as PriceSource)}>
          ${(["phoedox", "openrouter", ...(d.id ? ["provider"] : [])] as PriceSource[]).map((v) => html`<option value=${v} ?selected=${this.source === v}>${t(`ai_providers.source_${v}`)}</option>`)}
        </select></label>
        <button type="button" class="ghost" ?disabled=${this.busy || (this.source !== "provider" && !d.models.some((m) => m.id.trim()))} @click=${this.loadPrices}>${icon("Download", 13)} ${t("ai_providers.load_prices")}</button>
      </div>
      ${this.loaded ? this.loadPanel() : nothing}
      ${this.found.length ? html`<div class="found" role="group" aria-label=${t("ai_providers.found")}>${this.found.map((id) => html`<button type="button" class="ghost"
        @click=${() => { this.draft = { ...this.draft!, models: [...this.draft!.models, emptyModel(id)] }; this.found = this.found.filter((x) => x !== id); }}>${icon("Plus", 12)} ${id}</button>`)}</div>` : nothing}
      <div class="row">
        <button ?disabled=${this.busy}>${t("doc.save")}</button>
        <button type="button" class="ghost" @click=${() => { this.draft = undefined; this.found = []; }}>${t("ai_providers.close")}</button>
      </div>
    </form>`;
  }

  render() {
    return html`
      ${this.list.map((p) => html`<div class="prov">
        <header>
          <strong>${p.name}</strong>
          <span class="chip">${p.kind === "anthropic" ? "Anthropic" : t("ai_providers.kind_openai")}</span>
          ${p.builtIn ? html`<span class="chip">${t("ai_providers.builtin")}</span>` : html`
            <label class="switch"><input type="checkbox" .checked=${p.enabled} @change=${(e: Event) => this.toggle(p, (e.target as HTMLInputElement).checked)}> ${t("ai_providers.enabled")}</label>
            <button class="ghost" aria-label=${t("ai_providers.edit", { name: p.name })} @click=${() => this.edit(p)}>${icon("Pencil", 13)}</button>
            <button class="danger" aria-label=${t("ai_providers.delete", { name: p.name })} @click=${() => this.removeProvider(p)}>${icon("Trash2", 13)}</button>`}
        </header>
        <div class="meta">${p.baseUrl || (p.kind === "anthropic" ? "api.anthropic.com" : "")} · ${p.hasKey ? t("ai_providers.key_set") : t("ai_providers.key_missing")}</div>
        <div class="models">${p.models.length ? p.models.map((m) => html`<span class="chip" title=${t("ai_providers.price_title", { in: chargeOf(m).input, out: chargeOf(m).output })}>${m.label || m.id}${m.charge || m.chargePercent != null ? html` ${icon("Tag", 11)}` : nothing}</span>`)
          : html`<span class="meta">${t("ai_providers.no_models")}</span>`}</div>
      </div>`)}
      ${this.draft ? this.form() : html`<div class="row">
        <label class="field" style="flex:1;max-width:320px">${t("ai_providers.add")}<select @change=${(e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v) this.start(v); (e.target as HTMLSelectElement).value = ""; }}>
          <option value="">${t("ai_providers.choose")}</option>
          ${PRESETS.map((p) => html`<option value=${p.key}>${p.key === "gateway" ? t("ai_providers.preset_gateway") : p.name}</option>`)}
        </select></label>
      </div>`}`;
  }
}
customElements.define("phx-ai-providers", PhxAIProviders);
