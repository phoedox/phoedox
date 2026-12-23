import { LitElement, css, html, nothing } from "lit";
import { icon } from "../icon";
import { base } from "./shared";

/** One entry of a context menu; `sep` draws a line before it. */
export interface MenuItem {
  icon: string;
  label: string;
  run: () => unknown;
  danger?: boolean;
  sep?: boolean;
}

/**
 * Opens a context menu at the pointer (right click) or below the element
 * (ContextMenu key or Shift+F10), in the same look as the sidebar's menu.
 * The menu lives in document.body, so no shadow root or overflow cuts it;
 * it closes on Escape, Tab, a click outside, scrolling or resizing, and
 * gives the focus back to the element it was opened from.
 *
 * For keydown events it only acts on ContextMenu or Shift+F10, so it can be
 * wired to @keydown directly. Returns whether a menu was opened.
 */
export function openMenu(e: MouseEvent | KeyboardEvent, items: MenuItem[]): boolean {
  if (e instanceof KeyboardEvent && !(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) return false;
  if (!items.length) return false;
  e.preventDefault();
  const opener = e.currentTarget as HTMLElement | null;
  let x: number, y: number;
  if (e instanceof MouseEvent && (e.clientX || e.clientY)) {
    x = e.clientX;
    y = e.clientY;
  } else {
    const r = opener?.getBoundingClientRect();
    x = (r?.left ?? 0) + 16;
    y = r?.bottom ?? 0;
  }
  document.querySelector("phx-context-menu")?.remove();
  const m = document.createElement("phx-context-menu") as PhxContextMenu;
  m.items = items;
  m.x = x;
  m.y = y;
  m.opener = opener;
  document.body.append(m);
  return true;
}

export class PhxContextMenu extends LitElement {
  static properties = { items: { attribute: false } };
  items: MenuItem[] = [];
  x = 0;
  y = 0;
  opener: HTMLElement | null = null;

  static styles = [base, css`
    .ctx { position: fixed; z-index: 1000; min-width: 200px; max-width: 280px; display: flex; flex-direction: column; gap: 1px; padding: 4px;
      background: var(--bg); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); box-shadow: 0 8px 24px color-mix(in srgb, var(--shade) 14%, transparent);
      transform-origin: top left; transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
      @starting-style { opacity: 0; transform: scale(.97); } }
    button { justify-content: flex-start; gap: 8px; background: none; border: 0; color: var(--fg); font-weight: 400; padding: 6px 8px; border-radius: calc(var(--radius) * 0.75); text-align: left; }
    button:hover, button:focus-visible { background: var(--surface2); outline: none; }
    button.danger { color: var(--bad); }
    hr { border: 0; border-top: 1px solid var(--line); margin: 3px 4px; }
    @media (prefers-reduced-motion: reduce) { .ctx { transition: opacity var(--dur-fast) ease; @starting-style { transform: none; } } }
  `];

  private outside = (e: Event) => {
    if (!e.composedPath().includes(this)) this.close(false);
  };
  private dismiss = () => this.close(false);

  connectedCallback() {
    super.connectedCallback();
    addEventListener("pointerdown", this.outside, true);
    addEventListener("resize", this.dismiss);
    addEventListener("blur", this.dismiss);
    addEventListener("scroll", this.dismiss, true);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    removeEventListener("pointerdown", this.outside, true);
    removeEventListener("resize", this.dismiss);
    removeEventListener("blur", this.dismiss);
    removeEventListener("scroll", this.dismiss, true);
  }

  firstUpdated() {
    const m = this.renderRoot.querySelector<HTMLElement>(".ctx");
    if (!m) return;
    // Keep the menu inside the window.
    const r = m.getBoundingClientRect();
    if (r.right > innerWidth - 8) m.style.left = `${Math.max(8, innerWidth - r.width - 8)}px`;
    if (r.bottom > innerHeight - 8) m.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`;
    m.querySelector<HTMLElement>("button")?.focus();
  }

  private close(refocus: boolean) {
    if (refocus) this.opener?.focus();
    this.remove();
  }

  private onKey(e: KeyboardEvent) {
    const items = [...this.renderRoot.querySelectorAll<HTMLElement>("button")];
    const i = items.indexOf((this.renderRoot as ShadowRoot).activeElement as HTMLElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      this.close(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    }
  }

  render() {
    return html`<div class="ctx" role="menu" style="left:${this.x}px;top:${this.y}px" @keydown=${this.onKey} @contextmenu=${(e: Event) => e.preventDefault()}>
      ${this.items.map((it) => html`${it.sep ? html`<hr>` : nothing}<button role="menuitem" class=${it.danger ? "danger" : ""}
        @click=${() => { this.close(true); void it.run(); }}>${icon(it.icon, 15)} ${it.label}</button>`)}</div>`;
  }
}

customElements.get("phx-context-menu") || customElements.define("phx-context-menu", PhxContextMenu);
