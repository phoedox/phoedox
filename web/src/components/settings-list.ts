import { LitElement, css, html, nothing, type PropertyDeclarations, type TemplateResult } from "lit";
import { ApiError } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { isEmail, splitEmails } from "../members";
import { base } from "./shared";
import { settingsUI } from "./settings-ui";
import { toast } from "./toasts";

/** A choice shown as a card or menu item: what it is and what it allows. */
export interface Choice { value: string; name: string; desc: string; icon: string }

/** Styles of every settings list (ADR-0111): rows, tags, menus, inline confirm, add panel. */
export const listStyles = css`
  :host { display: block; }
  .scard > header { align-items: center; gap: 10px; }
  .scard > header h2 { flex: 1; }
  .scard > header > p { flex-basis: 100%; order: 9; }
  header h2 .n { color: var(--muted); font-weight: 500; font-variant-numeric: tabular-nums; margin-left: 4px; }
  .filter { display: flex; align-items: center; gap: 6px; padding: 0 8px; border: 1px solid var(--line); border-radius: var(--radius); width: 200px; color: var(--muted); }
  .filter input { border: 0; background: none; padding: 6px 0; min-width: 0; flex: 1; box-shadow: none; }
  .filter:focus-within { border-color: var(--accent); }
  ul.list { list-style: none; margin: 0; padding: 0 8px 8px; }
  li.row { display: grid; grid-template-columns: 36px minmax(0, 1fr) auto auto; gap: 12px; align-items: center; padding: 8px 10px; border-radius: calc(var(--radius) * 1.25); }
  @media (hover: hover) and (pointer: fine) { li.row:hover { background: color-mix(in srgb, var(--surface2) 60%, transparent); } }
  .lead { width: 36px; height: 36px; border-radius: calc(var(--radius) * 1.25); display: grid; place-items: center; background: var(--surface2); color: var(--muted); }
  .who { min-width: 0; }
  .who b { font-weight: 600; display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center; overflow-wrap: anywhere; }
  .who .sub { display: block; color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tag { font-size: 11.5px; font-weight: 600; padding: 1px 7px; border-radius: 99px; background: var(--surface2); color: var(--muted); display: inline-flex; gap: 4px; align-items: center; white-space: nowrap; }
  .tag.guest { background: color-mix(in srgb, var(--signal) 16%, transparent); color: var(--signal); }
  .tag.ended { background: color-mix(in srgb, var(--bad) 14%, transparent); color: var(--bad); }
  .wrap { position: relative; }
  button.role { display: inline-flex; align-items: center; gap: 6px; border: 1px solid transparent; background: none; color: var(--fg); padding: 5px 8px 5px 10px; font-weight: 500; }
  button.role .chev { color: var(--muted); }
  @media (hover: hover) and (pointer: fine) { button.role:not(:disabled):hover { border-color: var(--line); background: var(--surface); } }
  button.role:disabled { opacity: 1; color: var(--muted); cursor: default; }
  span.role { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); padding: 5px 10px; }
  button.more { border: 0; background: none; color: var(--muted); padding: 6px; width: 32px; height: 32px; display: inline-grid; place-items: center; }
  @media (hover: hover) and (pointer: fine) { button.more:hover { background: var(--surface2); color: var(--fg); } }
  /* Opened a few times a day: short, from the trigger corner (ADR-0111). */
  [role="menu"] { position: absolute; right: 0; top: calc(100% + 6px); z-index: 30; min-width: 270px; padding: 6px; display: grid;
    background: var(--surface); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.5); box-shadow: 0 12px 32px color-mix(in srgb, var(--shade) 16%, transparent);
    transform-origin: top right; animation: pop var(--dur-fast) var(--ease-out); }
  @keyframes pop { from { opacity: 0; transform: scale(.96); } }
  [role="menu"] button { display: grid; grid-template-columns: 18px 1fr; gap: 1px 10px; text-align: left; border: 0; background: none; color: var(--fg);
    padding: 8px 10px; border-radius: var(--radius); font-weight: 400; }
  [role="menu"] button .d { grid-column: 2; color: var(--muted); font-size: 12.5px; }
  [role="menu"] button[aria-checked="true"] { color: var(--accent); }
  [role="menu"] button[aria-checked="true"] .t { font-weight: 600; }
  [role="menu"] button.bad { color: var(--bad); }
  [role="menu"] button:focus-visible { outline: none; background: var(--surface2); }
  @media (hover: hover) and (pointer: fine) { [role="menu"] button:not(:disabled):hover { background: var(--surface2); } }
  [role="menu"] hr { border: 0; border-top: 1px solid var(--line); margin: 4px; }
  li.confirm { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 10px; align-items: center; padding: 10px; border-radius: calc(var(--radius) * 1.25);
    background: color-mix(in srgb, var(--bad) 8%, transparent); }
  li.confirm p { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
  button.solid-bad { background: var(--bad); border-color: var(--bad); color: var(--on-color); }
  form.add, .panel { margin: 0 18px 14px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.5); padding: 14px; display: grid; gap: 14px;
    background: color-mix(in srgb, var(--surface2) 45%, var(--surface)); animation: drop .2s var(--ease-out); }
  li > .panel { margin: 4px 0 8px 48px; }
  @keyframes drop { from { opacity: 0; transform: translateY(-4px); } }
  .label { display: block; font-size: 12.5px; font-weight: 600; color: var(--muted); margin-bottom: 6px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-height: 40px; padding: 5px 8px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); background: var(--surface); cursor: text; }
  .chips:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  .chips input { border: 0; outline: 0; box-shadow: none; background: none; flex: 1; min-width: 180px; padding: 4px 2px; }
  .chip { display: inline-flex; align-items: center; gap: 2px; padding: 2px 3px 2px 10px; border-radius: 99px; background: var(--surface2); font-size: 13px; max-width: 100%; }
  .chip.plain { padding-right: 10px; }
  .chip.bad { background: color-mix(in srgb, var(--bad) 14%, transparent); color: var(--bad); }
  .chip button { border: 0; background: none; color: inherit; padding: 0; width: 22px; height: 22px; border-radius: 50%; display: inline-grid; place-items: center; }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .chiperr { margin: 6px 0 0; font-size: 12.5px; color: var(--bad); }
  .roles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; }
  .roles label { display: grid; grid-template-columns: 18px 1fr; gap: 2px 8px; padding: 10px 12px; border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); background: var(--surface); cursor: pointer;
    transition: border-color var(--dur-fast) ease, background-color var(--dur-fast) ease; }
  .roles label:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent-soft) 55%, var(--surface)); }
  .roles label:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
  .roles label:has(input:disabled) { opacity: .55; cursor: not-allowed; }
  .roles input { position: absolute; opacity: 0; pointer-events: none; }
  .roles .ico { color: var(--muted); margin-top: 2px; }
  .roles label:has(input:checked) .ico { color: var(--accent); }
  .roles .d { grid-column: 2; font-size: 12.5px; color: var(--muted); }
  .presets { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .presets button { border: 1px solid var(--line); background: var(--surface); color: var(--fg); padding: 4px 11px; border-radius: 99px; font-size: 13px; font-weight: 400; }
  .presets button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); font-weight: 600; }
  .presets input[type=date] { width: auto; padding: 4px 8px; }
  .hint { margin: 6px 0 0; font-size: 12.5px; color: var(--muted); display: flex; gap: 6px; align-items: center; }
  .foot { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: flex-end; }
  .foot .sum { margin-right: auto; color: var(--muted); font-size: 13px; }
  .empty { padding: 4px 10px 12px; color: var(--muted); }
  .panel.fresh { border-color: color-mix(in srgb, var(--good) 45%, var(--line)); background: color-mix(in srgb, var(--good) 7%, var(--surface)); gap: 10px; }
  .panel.fresh .hint { margin-top: 2px; }
  .url { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .url code { flex: 1 1 260px; min-width: 0; overflow-wrap: anywhere; padding: 7px 10px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); font-size: 13px; }
  @media (max-width: 700px) {
    .scard > header h2 { flex-basis: 100%; }
    .filter { flex: 1; width: auto; }
    li.row { grid-template-columns: 36px minmax(0, 1fr) auto; }
    li.row .wrap.r { grid-column: 2 / 4; grid-row: 2; justify-self: start; margin-left: -10px; }
    li.confirm { grid-template-columns: 1fr auto; } li.confirm > div { grid-column: 1 / -1; }
    li > .panel { margin-left: 0; }
  }
  @media (prefers-reduced-motion: reduce) { [role="menu"], form.add, .panel { animation-name: fade; } @keyframes fade { from { opacity: 0; } } }
`;

/**
 * Base of the settings lists (ADR-0111): one open menu at a time (closes on a
 * click outside or Escape, arrow keys move inside), one row asking to confirm,
 * an optional add panel, and changes that toast with Undo. Fires "changed"
 * after every change so the page reloads its data.
 */
export class SettingsList extends LitElement {
  static properties: PropertyDeclarations = {
    menu: { state: true }, confirming: { state: true }, adding: { state: true }, busy: { state: true },
    emails: { state: true }, draft: { state: true }, failed: { state: true },
  };
  static styles = [base, settingsUI, listStyles];

  /** The open menu: "<kind>:<id>". */
  menu = "";
  /** The row asking to confirm a destructive action. */
  confirming = "";
  adding = false;
  busy = false;
  /** Addresses in the chips field of the add panel. */
  emails: string[] = [];
  draft = "";
  /** Addresses the server refused, with its reason. */
  failed: Record<string, string> = {};

  connectedCallback() {
    super.connectedCallback();
    addEventListener("pointerdown", this.outside);
    this.addEventListener("keydown", this.onKey);
  }
  disconnectedCallback() {
    removeEventListener("pointerdown", this.outside);
    this.removeEventListener("keydown", this.onKey);
    super.disconnectedCallback();
  }

  private outside = (e: PointerEvent) => {
    if (this.menu && !e.composedPath().some((n) => n instanceof HTMLElement && n.classList.contains("wrap"))) this.menu = "";
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (this.menu) this.closeMenu();
      else if (this.confirming) this.confirming = "";
      else if (this.adding) this.closeAdd();
      else return;
      e.stopPropagation();
      return;
    }
    if (this.menu && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      const items = [...this.renderRoot.querySelectorAll<HTMLButtonElement>('[role="menu"] button:not(:disabled)')];
      const i = items.indexOf(this.shadowRoot!.activeElement as HTMLButtonElement);
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      e.preventDefault();
    }
  };

  protected async openMenu(id: string) {
    this.menu = this.menu === id ? "" : id;
    if (!this.menu) return;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>('[role="menu"] button[aria-checked="true"], [role="menu"] button:not(:disabled)')?.focus();
  }

  protected closeMenu() {
    const id = this.menu;
    this.menu = "";
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>(`[data-menu="${id}"]`)?.focus());
  }

  protected async askConfirm(id: string) {
    this.menu = "";
    this.confirming = id;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>("li.confirm button.solid-bad")?.focus();
  }

  protected async openAdd() {
    this.adding = true;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>("form.add [autofocus], form.add input, form.add button")?.focus();
  }

  protected closeAdd() {
    this.adding = false;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>("button.open")?.focus());
  }

  protected changed() { this.dispatchEvent(new CustomEvent("changed", { bubbles: true, composed: true })); }

  /** Runs a change, tells the page, and toasts – with Undo when it can be undone. */
  protected async run(fn: () => Promise<unknown>, done?: string, undo?: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn();
      this.changed();
      if (done) toast(done, "ok", undo ? { label: t("doc.undo"), run: () => void this.run(undo) } : undefined);
      return true;
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
      return false;
    }
  }

  // ---- addresses as chips ----

  /** Why an address cannot be added ("" = fine); lists add their own checks. */
  protected problem(e: string): string {
    if (!isEmail(e)) return t("ml.not_email");
    return this.failed[e] ?? "";
  }

  protected take(text = this.draft) {
    const add = splitEmails(text).filter((e) => !this.emails.some((x) => x.toLowerCase() === e.toLowerCase()));
    if (add.length) this.emails = [...this.emails, ...add];
    this.draft = "";
  }

  /** Takes what is still typed in the field (before submitting). */
  protected flushDraft() {
    const input = this.renderRoot.querySelector<HTMLInputElement>("#em");
    if (input?.value.trim()) { this.take(input.value); input.value = ""; }
  }

  private onDraftKey(e: KeyboardEvent) {
    const input = e.target as HTMLInputElement;
    if ((e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === "Tab" && input.value.trim())) && input.value.trim()) {
      e.preventDefault();
      this.take(input.value);
      input.value = "";
    } else if (e.key === "Backspace" && !input.value && this.emails.length) {
      this.emails = this.emails.slice(0, -1);
    }
  }

  /** Several addresses typed or pasted at once; problems show on the chip and below. */
  protected chipsField(label: string): TemplateResult {
    const errs = this.emails.filter((x) => this.problem(x));
    return html`<div><label class="label" for="em">${label}</label>
      <div class="chips" @click=${(e: Event) => { if ((e.target as HTMLElement).classList.contains("chips")) this.renderRoot.querySelector<HTMLInputElement>("#em")?.focus(); }}>
        ${this.emails.map((x, i) => {
          const p = this.problem(x);
          return html`<span class="chip ${p ? "bad" : ""}" title=${p || nothing}>${x}<button type="button" aria-label=${t("ml.remove_address", { email: x })}
            @click=${() => { this.emails = this.emails.filter((_, j) => j !== i); }}>${icon("X", 13)}</button></span>`;
        })}
        <input id="em" type="email" autocomplete="off" .value=${this.draft} placeholder=${this.emails.length ? "" : t("ml.people_placeholder")}
          @keydown=${this.onDraftKey} @input=${(e: Event) => { this.draft = (e.target as HTMLInputElement).value; }}
          @paste=${(e: ClipboardEvent) => { e.preventDefault(); this.take(this.draft + " " + (e.clipboardData?.getData("text") ?? "")); }}
          @blur=${() => this.draft.trim() && this.take()}>
      </div>
      ${errs.map((x) => html`<p class="chiperr">${this.failed[x] ?? `${x}: ${this.problem(x)}`}</p>`)}
    </div>`;
  }

  // ---- building blocks ----

  /** A quiet button that opens a menu of choices with descriptions. */
  protected choiceMenu(id: string, label: string, choices: Choice[], current: string, pick: (v: string) => void, opts: { locked?: string; shown?: string } = {}): TemplateResult {
    const c = choices.find((x) => x.value === current);
    const locked = opts.locked;
    return html`<span class="wrap r"><button type="button" class="role" data-menu=${id} aria-haspopup="menu" aria-expanded=${String(this.menu === id)}
        ?disabled=${!!locked} title=${locked || label} @click=${() => this.openMenu(id)}>
        ${icon(c?.icon ?? "Circle", 14)} ${opts.shown ?? c?.name ?? current}${locked ? nothing : html`<span class="chev">${icon("ChevronDown", 14)}</span>`}</button>
      ${this.menu === id ? html`<div role="menu" aria-label=${label}>${choices.map((x) => html`
        <button type="button" role="menuitemradio" aria-checked=${String(x.value === current)} tabindex="-1" @click=${() => { this.closeMenu(); if (x.value !== current) pick(x.value); }}>
          ${x.value === current ? icon("Check", 16) : icon(x.icon, 16)}<span class="t">${x.name}</span><span class="d">${x.desc}</span></button>`)}</div>` : nothing}</span>`;
  }

  /** The ⋯ button with its menu. */
  protected moreMenu(id: string, label: string, items: TemplateResult): TemplateResult {
    return html`<span class="wrap"><button type="button" class="more" data-menu=${id} aria-haspopup="menu" aria-expanded=${String(this.menu === id)}
        aria-label=${label} title=${label} @click=${() => this.openMenu(id)}>${icon("Ellipsis", 16)}</button>
      ${this.menu === id ? html`<div role="menu" aria-label=${label}>${items}</div>` : nothing}</span>`;
  }

  /** One entry of a ⋯ menu. */
  protected menuItem(ic: string, text: string, run: () => void, opts: { bad?: boolean; disabled?: string } = {}): TemplateResult {
    return html`<button type="button" role="menuitem" tabindex="-1" class=${opts.bad ? "bad" : ""} ?disabled=${!!opts.disabled} title=${opts.disabled || nothing}
      @click=${() => { this.closeMenu(); run(); }}>${icon(ic, 16)}<span class="t">${text}</span></button>`;
  }

  /** The row asking before a destructive action. */
  protected confirmRow(title: string, text: string, action: string, run: () => void): TemplateResult {
    return html`<li class="confirm"><div><b>${title}</b><p>${text}</p></div>
      <button type="button" class="ghost" @click=${() => { this.confirming = ""; }}>${t("doc.cancel")}</button>
      <button type="button" class="solid-bad" @click=${() => { this.confirming = ""; run(); }}>${action}</button></li>`;
  }

  /** Choices as cards with one-line descriptions (a radio group). */
  protected choiceCards(name: string, label: string, choices: Choice[], value: string, set: (v: string) => void, disabled?: (v: string) => boolean): TemplateResult {
    return html`<div><span class="label" id=${`${name}-l`}>${label}</span>
      <div class="roles" role="radiogroup" aria-labelledby=${`${name}-l`}>${choices.map((r) => html`<label>
        <input type="radio" name=${name} .value=${r.value} .checked=${value === r.value} ?disabled=${disabled?.(r.value) ?? false} @change=${() => set(r.value)}>
        ${icon(r.icon, 16)}<b>${r.name}</b><span class="d">${r.desc}</span></label>`)}</div></div>`;
  }

  /** The section header: title with count, optional filter, and the add button. */
  protected head(title: string, count: number, opts: { add?: string; filter?: { value: string; label: string; set: (v: string) => void }; intro?: string } = {}): TemplateResult {
    return html`<header><h2>${title}<span class="n">${count}</span></h2>
      ${opts.filter ? html`<label class="filter">${icon("Search", 14)}<input type="search" .value=${opts.filter.value} placeholder=${opts.filter.label} aria-label=${opts.filter.label}
        @input=${(e: Event) => opts.filter!.set((e.target as HTMLInputElement).value)}></label>` : nothing}
      ${opts.add && !this.adding ? html`<button type="button" class="open" @click=${() => this.openAdd()}>${icon("Plus", 14)} ${opts.add}</button>` : nothing}
      ${opts.intro ? html`<p>${opts.intro}</p>` : nothing}</header>`;
  }
}
