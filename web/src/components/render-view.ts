// Pages the server-side browser draws (ADR-0095): only a whiteboard or an
// app, filling the window, without the app's frame. When everything is
// drawn, <html data-ready="1"> tells the browser to take the picture.
// /render/wb/<project>/<doc>?frame=…&theme=dark, /render/app/<project>/<doc>.
// /render/block/<project>/<doc>?n=|match=&format=&bg=&scale= draws one block of
// a page (or, with doc "_", the block in #src=<base64url Markdown>) and leaves
// its picture in window.__phxPicture (block_picture for AI clients).
import { LitElement, css, html, nothing, unsafeCSS } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { renderMarkdown, withoutTitle } from "../md";
import { loadPluginBlocks } from "../plugin-blocks";
import { EXPORTABLE, blockKind, snapshot, type ImageFormat } from "../snapshot";
import { prose } from "./doc-view";
import { base } from "./shared";
import { api, type Doc, type Project } from "../api";
import { currentProject } from "../state";
import type { AppFrameInfo } from "./apps";
import "./whiteboard";
import "./apps";

export class PhxRenderView extends LitElement {
  static properties = { kind: {}, project: {}, doc: {}, d: { state: true }, info: { state: true }, error: { state: true } };
  static styles = [base, css`${unsafeCSS(prose)}`, css`
    :host { display: block; width: 100vw; height: 100vh; overflow: hidden; background: var(--bg); color: var(--fg); }
    :host([block]) { height: auto; overflow: visible; }
    .page { width: 820px; padding: 24px; box-sizing: content-box; }
    phx-whiteboard { display: block; width: 100%; height: 100%; }
    phx-app-frame { display: block; width: 100%; height: 100%; }
    p.err { margin: 0; padding: 24px; color: var(--bad); }
  `];
  kind = "";
  project = "";
  doc = "";
  d?: Doc;
  info?: AppFrameInfo;
  error = "";
  private started = false;

  connectedCallback() {
    super.connectedCallback();
    const theme = new URLSearchParams(location.search).get("theme");
    document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
  }

  willUpdate() {
    if (this.started || !this.kind || !this.project || !this.doc) return;
    this.started = true;
    void this.load();
  }

  /** Markdown of a block drawn without a page (block_picture with source). */
  private source = "";

  private async load() {
    try {
      if (this.kind === "block") this.toggleAttribute("block", true);
      const src = new URLSearchParams(location.hash.slice(1)).get("src");
      if (this.kind === "block" && this.doc === "_" && src) {
        const bin = atob(src.replace(/-/g, "+").replace(/_/g, "/"));
        this.source = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
      }
      const [proj, d] = await Promise.all([
        api<Project>("GET", `/projects/${this.project}`),
        this.source ? Promise.resolve({ id: "", title: "", type: "markdown", content: { markdown: this.source } } as unknown as Doc)
          : api<Doc>("GET", `/projects/${this.project}/documents/${encodeURIComponent(this.doc)}`),
      ]);
      currentProject.set(proj);
      // Plugin blocks (gantt, tree …) render only once the project's kinds are known.
      if (this.kind === "block") await loadPluginBlocks(this.project, true);
      this.d = d;
      if (this.kind === "app") this.info = await api<AppFrameInfo>("POST", `/projects/${this.project}/apps/${d.id}/open`);
      await this.updateComplete;
      await this.settle();
      if (this.kind === "block") await this.picture();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      document.documentElement.dataset.error = `${(e as { status?: number }).status ?? ""} ${this.error}`.trim();
      await this.updateComplete;
    }
    document.documentElement.dataset.ready = "1";
  }

  /** Picks the block (?n= or ?match=) and leaves its picture in window.__phxPicture. */
  private async picture() {
    const q = new URLSearchParams(location.search);
    const blocks = [...this.renderRoot.querySelectorAll<HTMLElement>(".prose > *")].filter((b) => b.matches(EXPORTABLE));
    const kinds = blocks.map(blockKind);
    const match = (q.get("match") ?? "").toLowerCase();
    const n = Number(q.get("n") || 0);
    const block = match ? blocks.find((b) => (b.textContent ?? "").toLowerCase().includes(match) || (b.shadowRoot?.textContent ?? "").toLowerCase().includes(match))
      : blocks[(n || 1) - 1];
    if (!block) {
      const list = kinds.map((k, i) => `${i + 1} ${k}`).join(", ") || "none";
      throw new Error(match ? `no block contains "${q.get("match")}" (blocks: ${list})` : `there is no block ${n} (blocks: ${list})`);
    }
    const bg = q.get("bg") ?? "transparent";
    const format = (q.get("format") ?? "png") as ImageFormat;
    const shot = await snapshot(block, { format, background: bg === "transparent" ? null : getComputedStyle(document.body).backgroundColor,
      scale: Number(q.get("scale") || 2), padding: bg === "transparent" ? 0 : 16 });
    const data = await new Promise<string>((ok, bad) => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result));
      fr.onerror = () => bad(fr.error);
      fr.readAsDataURL(shot.blob);
    });
    (window as unknown as { __phxPicture: string }).__phxPicture = JSON.stringify({ data, mime: shot.blob.type, w: shot.width, h: shot.height, kind: blockKind(block), blocks: kinds, vector: shot.vector });
  }

  /** Waits until fonts, blocks, diagrams and frames are drawn. */
  private async settle() {
    await document.fonts.ready;
    if (this.kind === "app") {
      const frame = await this.find<HTMLIFrameElement>("phx-app-frame", "iframe");
      if (frame) await new Promise((ok) => { frame.addEventListener("load", ok, { once: true }); setTimeout(ok, 8000); });
      await new Promise((ok) => setTimeout(ok, 1200)); // the app draws its first screen
      return;
    }
    await new Promise((ok) => setTimeout(ok, 1500)); // diagrams and blocks render on their own
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
  }

  private async find<T extends Element>(host: string, sel: string): Promise<T | null> {
    for (let i = 0; i < 50; i++) {
      const h = this.renderRoot.querySelector(host);
      const el = h?.shadowRoot?.querySelector<T>(sel);
      if (el) return el;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    return null;
  }

  render() {
    if (this.error) return html`<p class="err">${this.error}</p>`;
    if (!this.d) return nothing;
    if (this.kind === "block") {
      const md = this.source || withoutTitle(String(this.d.content?.markdown ?? ""), this.d.title);
      return html`<div class="page"><div class="prose">${unsafeHTML(renderMarkdown(md, this.project, this.d.id || undefined))}</div></div>`;
    }
    if (this.kind === "app") return this.info ? html`<phx-app-frame .project=${this.project} .doc=${this.d.id} .info=${this.info}
      .dark=${document.documentElement.dataset.theme === "dark"}></phx-app-frame>` : nothing;
    const frame = new URLSearchParams(location.search).get("frame") || "all";
    return html`<phx-whiteboard still .fitTo=${frame} .project=${this.project} .doc=${this.d}></phx-whiteboard>`;
  }
}
customElements.get("phx-render-view") || customElements.define("phx-render-view", PhxRenderView);
