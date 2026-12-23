import { LitElement, css, html, nothing } from "lit";
import type { ChatModel } from "../ai-chat";
import { locale, t } from "../i18n";
import { icon } from "../icon";
import { base } from "./shared";

const LEVELS = ["very_low", "low", "normal", "high", "very_high"] as const;
type Level = (typeof LEVELS)[number];
const levelOf = (m: ChatModel): Level => (LEVELS as readonly string[]).includes(m.level ?? "") ? (m.level as Level) : "normal";

/** "$4", "$0.5", "$12.5": short dollar amounts for the pill. */
const short = (v: number) => `$${v.toLocaleString(locale(), { maximumFractionDigits: v < 1 ? 2 : v < 10 ? 1 : 0 })}`;
const money = (v: number) => `$${v.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

/** Model choice of the AI chat: a list with a coloured price pill per model
 * (short prices, or only a level when prices are hidden) and a card with
 * all prices on hover or keyboard focus. Fires "change" with the ref. */
export class PhxModelPicker extends LitElement {
  static properties = {
    models: { attribute: false }, value: {}, hidePrices: { type: Boolean }, blocked: { type: Boolean },
    open: { state: true }, active: { state: true }, card: { state: true },
  };
  static styles = [base, css`
    :host { display: inline-block; max-width: 100%; position: relative; font-size: 12.5px; }
    .trigger { display: inline-flex; gap: 6px; align-items: center; max-width: 100%; padding: 3px 6px 3px 8px; font-size: 12.5px; font-weight: 500;
      background: var(--surface); color: var(--fg); border: 1px solid var(--line); border-radius: var(--radius); }
    .trigger .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .single { display: inline-flex; gap: 6px; align-items: center; }
    ul { position: absolute; z-index: 30; top: calc(100% + 4px); left: 0; min-width: min(320px, 92vw); max-width: min(420px, 92vw); max-height: 320px; overflow: auto;
      margin: 0; padding: 4px; list-style: none; background: var(--surface); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); box-shadow: 0 14px 34px color-mix(in srgb, var(--shade) 18%, transparent); }
    li { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 6px 8px; border-radius: calc(var(--radius) * 0.875); cursor: pointer; }
    li[aria-selected="true"] { background: var(--accent-soft); }
    li.active { outline: 2px solid var(--accent); outline-offset: -2px; }
    li[aria-disabled="true"] { opacity: 0.5; cursor: not-allowed; }
    li .who { display: grid; min-width: 0; }
    li .who b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li .who small, .trigger small { color: var(--muted); font-size: 11px; }
    .pill { flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
      white-space: nowrap; font-variant-numeric: tabular-nums; border: 1px solid transparent; }
    .lv-very_low { color: var(--good); background: color-mix(in srgb, var(--good) 18%, transparent); }
    .lv-low { color: var(--good); background: color-mix(in srgb, var(--good) 7%, transparent); border-color: color-mix(in srgb, var(--good) 40%, transparent); }
    .lv-normal { color: var(--wire); background: color-mix(in srgb, var(--wire) 12%, transparent); }
    .lv-high { color: var(--signal); background: color-mix(in srgb, var(--signal) 16%, transparent); }
    .lv-very_high { color: var(--bad); background: color-mix(in srgb, var(--bad) 15%, transparent); }
    .card { position: fixed; z-index: 40; width: 260px; padding: 10px 12px; display: grid; gap: 6px; pointer-events: none;
      background: var(--surface); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); box-shadow: 0 14px 34px color-mix(in srgb, var(--shade) 18%, transparent); font-size: 12.5px; }
    .card header { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
    .card header b { font-size: 13px; }
    .card dl { margin: 0; display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; }
    .card dt { color: var(--muted); }
    .card dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
    .card .tier { grid-column: 1 / -1; margin-top: 4px; font-size: 11.5px; color: var(--muted); }
    .card p { margin: 0; color: var(--muted); font-size: 11.5px; }
    .scale { display: flex; gap: 3px; }
    .scale span { flex: 1; height: 5px; border-radius: calc(var(--radius) * 0.375); background: var(--line); }
    .scale span.on { background: currentColor; }
  `];
  models: ChatModel[] = [];
  value = "";
  hidePrices = false;
  blocked = false;
  open = false;
  active = -1;
  card?: { ref: string; x: number; y: number };

  private outside = (e: PointerEvent) => {
    if (this.open && !e.composedPath().includes(this)) this.close();
  };

  connectedCallback() {
    super.connectedCallback();
    document.addEventListener("pointerdown", this.outside);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("pointerdown", this.outside);
  }

  private get current() {
    return this.models.find((m) => m.ref === this.value) ?? this.models[0];
  }

  /** The provider's name, when admins show it or two models share a name. */
  private provider(m: ChatModel) {
    const twin = this.models.some((x) => x !== m && x.label === m.label);
    return m.showProvider || twin ? m.provider : "";
  }

  private disabled(m: ChatModel) {
    return !m.own && this.blocked;
  }

  private pill(m: ChatModel) {
    const lv = levelOf(m);
    const p = m.price;
    const text = this.hidePrices || !p ? t(`ai_chat.level_${lv}`) : p.input || p.output ? `${short(p.input)} / ${short(p.output)}` : t("ai_chat.price_free");
    return html`<span class="pill lv-${lv}" aria-label=${t("ai_chat.level_title", { level: t(`ai_chat.level_${lv}`) })}>${text}</span>`;
  }

  /** Shows the card next to an element (left of it when there is room). */
  private showCard(m: ChatModel, el: Element) {
    const r = el.getBoundingClientRect();
    const w = 272;
    const left = r.left > w + 8;
    const x = left ? r.left - w - 4 : Math.min(r.left, window.innerWidth - w - 8);
    const y = Math.max(8, Math.min(left ? r.top : r.bottom + 4, window.innerHeight - 260));
    this.card = { ref: m.ref, x, y };
  }

  private hideCard = () => {
    this.card = undefined;
  };

  private cardView() {
    const m = this.models.find((x) => x.ref === this.card?.ref);
    if (!m || !this.card) return nothing;
    const lv = levelOf(m);
    const p = m.price;
    const n = LEVELS.indexOf(lv);
    const prov = this.provider(m);
    return html`<div class="card" role="tooltip" style=${`left:${this.card.x}px;top:${this.card.y}px`}>
      <header><b>${m.label}</b>${this.pill(m)}</header>
      ${prov ? html`<p>${prov}${m.own ? ` · ${t("ai_chat.own_key")}` : ""}</p>` : m.own ? html`<p>${t("ai_chat.own_key")}</p>` : nothing}
      <div class="scale lv-${lv}" aria-hidden="true">${LEVELS.map((_, i) => html`<span class=${i <= n ? "on" : ""}></span>`)}</div>
      ${this.hidePrices || !p ? html`<p>${t("ai_chat.level_hint")}</p>` : html`
        <dl>
          <dt>${t("ai_providers.price_in")}</dt><dd>${money(p.input)}</dd>
          <dt>${t("ai_providers.price_out")}</dt><dd>${money(p.output)}</dd>
          ${p.cacheRead ? html`<dt>${t("ai_providers.price_cache_read")}</dt><dd>${money(p.cacheRead)}</dd>` : nothing}
          ${p.cacheWrite ? html`<dt>${t("ai_providers.price_cache_write")}</dt><dd>${money(p.cacheWrite)}</dd>` : nothing}
          ${p.cacheWrite1h ? html`<dt>${t("ai_providers.price_cache_write_1h")}</dt><dd>${money(p.cacheWrite1h)}</dd>` : nothing}
          ${(p.tiers ?? []).slice().sort((a, b) => a.minInput - b.minInput).map((x) => html`<span class="tier">${t("ai_chat.tier_from", { n: x.minInput.toLocaleString(locale()) })}</span>
            <dt>${t("ai_providers.price_in")} / ${t("ai_providers.price_out")}</dt><dd>${money(x.input)} / ${money(x.output)}</dd>`)}
        </dl>
        <p>${t("ai_chat.price_unit")}</p>`}
    </div>`;
  }

  private toggle() {
    if (this.open) return this.close();
    this.open = true;
    this.active = Math.max(0, this.models.findIndex((m) => m.ref === this.value));
    void this.updateComplete.then(() => this.focusActive());
  }

  private close(focus = false) {
    this.open = false;
    this.card = undefined;
    if (focus) this.renderRoot.querySelector<HTMLButtonElement>(".trigger")?.focus();
  }

  private focusActive() {
    const li = this.renderRoot.querySelectorAll<HTMLLIElement>("li")[this.active];
    if (!li) return;
    li.scrollIntoView({ block: "nearest" });
    this.showCard(this.models[this.active], li);
  }

  private pick(m: ChatModel) {
    if (this.disabled(m)) return;
    this.value = m.ref;
    this.dispatchEvent(new CustomEvent("change", { detail: m.ref }));
    this.close(true);
  }

  private key(e: KeyboardEvent) {
    if (!this.open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); this.toggle(); }
      return;
    }
    const n = this.models.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      this.active = (this.active + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      void this.updateComplete.then(() => this.focusActive());
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      this.active = e.key === "Home" ? 0 : n - 1;
      void this.updateComplete.then(() => this.focusActive());
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (this.models[this.active]) this.pick(this.models[this.active]);
    } else if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") e.preventDefault();
      this.close(e.key === "Escape");
    }
  }

  render() {
    const cur = this.current;
    if (!cur) return nothing;
    if (this.models.length === 1) {
      return html`<span class="single" @mouseenter=${(e: Event) => this.showCard(cur, e.currentTarget as Element)} @mouseleave=${this.hideCard}>
        ${cur.label} ${this.pill(cur)}</span>${this.cardView()}`;
    }
    const prov = this.provider(cur);
    return html`
      <button type="button" class="trigger" aria-haspopup="listbox" aria-expanded=${this.open ? "true" : "false"} aria-label=${`${t("ai_chat.model")}: ${cur.label}`}
        @click=${this.toggle} @keydown=${this.key}
        @mouseenter=${(e: Event) => !this.open && this.showCard(cur, e.currentTarget as Element)} @mouseleave=${() => !this.open && this.hideCard()}>
        <span class="name">${cur.label}${prov ? html` <small>${prov}</small>` : nothing}</span>${this.pill(cur)}${icon("ChevronDown", 13)}
      </button>
      ${this.open ? html`<ul role="listbox" aria-label=${t("ai_chat.model")} aria-activedescendant=${`opt-${this.active}`} @mouseleave=${this.hideCard}>
        ${this.models.map((m, i) => {
          const p = this.provider(m);
          return html`<li id=${`opt-${i}`} role="option" aria-selected=${m.ref === this.value ? "true" : "false"} aria-disabled=${this.disabled(m) ? "true" : "false"}
            class=${i === this.active ? "active" : ""}
            @mouseenter=${(e: Event) => { this.active = i; this.showCard(m, e.currentTarget as Element); }} @click=${() => this.pick(m)}>
            <span class="who"><b>${m.label}</b>${p || m.own ? html`<small>${[p, m.own ? t("ai_chat.own_key") : ""].filter(Boolean).join(" · ")}</small>` : nothing}</span>
            ${this.pill(m)}
          </li>`;
        })}
      </ul>` : nothing}
      ${this.cardView()}`;
  }
}
customElements.define("phx-model-picker", PhxModelPicker);
