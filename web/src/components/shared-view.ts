import { LitElement, css, html, unsafeCSS } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { ApiError, api, type Doc } from "../api";
import { applyProjectColor } from "../color";
import { formatDate, t } from "../i18n";
import { icon } from "../icon";
import { renderMarkdown } from "../md";
import type { Whiteboard } from "../whiteboard";
import { prose } from "./doc-view";
import "./wb-proto";
import { base } from "./shared";
import { loginURL, setWideReading, wideReading } from "../state";

type View = { project: { name: string; primaryColor: string; slug?: string; description?: string }; single?: boolean; documents: Doc[] };

/**
 * Turns rendered Markdown into the read-only shared form: files load through
 * the share link (or the public project), mentions and request blocks become
 * plain content. In a public project, links to its own pages stay.
 */
export function sharedHTML(md: string, token: string, project = ""): string {
  const tpl = document.createElement("template");
  tpl.innerHTML = renderMarkdown(md, project);
  const files = project ? `/api/v1/public/${encodeURIComponent(project)}/files` : `/api/v1/shared/${encodeURIComponent(token)}/files`;
  for (const img of tpl.content.querySelectorAll("img")) {
    const m = img.getAttribute("src")?.match(/^\/api\/v1\/files\/([A-Za-z0-9]+)(\/.*)?$/);
    if (m) img.setAttribute("src", `${files}/${m[1]}${m[2] ?? ""}`);
  }
  for (const a of tpl.content.querySelectorAll('a[href^="/p/"]')) {
    if (project && a.getAttribute("href")?.startsWith(`/p/${project}/d/`)) continue;
    a.replaceWith(...Array.from(a.childNodes));
  }
  for (const rb of tpl.content.querySelectorAll("phx-request-block")) rb.replaceWith(...Array.from(rb.childNodes));
  return tpl.innerHTML;
}

/** Read-only view of a share link (one page, or the pages of a project), or
 * of a public project for people without an account (ADR-0100). */
export class PhxSharedView extends LitElement {
  static properties = { token: {}, project: {}, doc: {}, view: { state: true }, current: { state: true }, error: { state: true }, playing: { state: true }, wide: { state: true } };
  static styles = [base, unsafeCSS(prose), css`
    .prose { max-width: 72ch; }
    :host { display: block; min-height: 100vh; }
    header { display: flex; align-items: center; gap: 10px; padding: 0 16px; height: var(--header-h); border-bottom: 1px solid var(--line); background: var(--surface); }
    header .pi { width: 22px; height: 22px; border-radius: calc(var(--radius) * 0.75); background: var(--accent); }
    header b { font-family: var(--font-display); font-size: 17px; }
    header .ro { margin-left: auto; }
    header .wbtn { padding: 6px; }
    .wrap { display: grid; grid-template-columns: 240px minmax(0, 1fr); max-width: 1180px; margin: 0 auto; min-height: calc(100vh - var(--header-h)); }
    .wrap.single { grid-template-columns: minmax(0, 1fr); max-width: 860px; }
    .wrap.wide { max-width: none; }
    .wrap.wide .prose { max-width: none; }
    nav { padding: 18px 10px; border-right: 1px solid var(--line); display: flex; flex-direction: column; gap: 2px; }
    nav a { display: flex; gap: 8px; align-items: center; padding: 6px 8px; border-radius: calc(var(--radius) * 0.75); color: var(--muted); text-decoration: none; font-size: 14px; }
    nav a.on { background: var(--accent-soft); color: var(--fg); }
    main { padding: 24px 32px 60px; min-width: 0; }
    section h2 { font-size: 15px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-family: var(--font-body); margin: 18px 0 4px; }
    @media (max-width: 760px) { .wrap { grid-template-columns: 1fr; } nav { border-right: 0; border-bottom: 1px solid var(--line); flex-direction: row; overflow-x: auto; } main { padding: 18px 16px 48px; } }
  `];
  token = "";
  /** A public project (instead of a share link). */
  project = "";
  doc = "";
  view?: View;
  current?: Doc;
  error = "";
  /** The prototype of a shared whiteboard that plays (sample data, no comments). */
  playing = "";
  /** Pages use the full width (remembered per browser, like in the app). */
  wide = wideReading.get();
  private loaded = "";

  async willUpdate() {
    const key = `${this.token}/${this.project}/${this.doc}`;
    if (key === this.loaded) return;
    this.loaded = key;
    try {
      if (!this.view) {
        this.view = await api<View>("GET", this.base());
        applyProjectColor(document.documentElement, this.view.project.primaryColor);
        document.title = `${this.view.project.name} · Phoedox`;
      }
      const slug = this.doc || this.view.documents[0]?.slug;
      this.current = slug ? await api<Doc>("GET", `${this.base()}/documents/${encodeURIComponent(slug)}`) : undefined;
      const play = new URLSearchParams(location.search).get("play") ?? "";
      if (play && this.protos().some((p) => p.id === play)) this.playing = play;
    } catch (e) {
      this.error = e instanceof ApiError && e.status === 404 ? t("share.invalid") : t("error.unknown");
    }
  }

  private base() {
    return this.project ? `/public/${encodeURIComponent(this.project)}` : `/shared/${this.token}`;
  }

  private href(slug: string) {
    return this.project ? `/p/${this.project}/d/${slug}` : `/s/${this.token}/${slug}`;
  }

  private protos() {
    return this.current?.type === "whiteboard" ? ((this.current.content as Whiteboard | undefined)?.prototypes ?? []) : [];
  }

  private body(d: Doc) {
    const c = d.content ?? {};
    if (d.type === "whiteboard") {
      const list = this.protos();
      return list.length
        ? html`<p class="muted">${t("proto.shared_hint")}</p><div style="display:flex;gap:8px;flex-wrap:wrap">${list.map((p) => html`<button @click=${() => (this.playing = p.id)}>${icon("Play", 15)} ${p.name}</button>`)}</div>`
        : html`<p class="muted">${t("proto.shared_none")}</p>`;
    }
    const md = (s: string) => html`<div class="prose">${unsafeHTML(sharedHTML(s ?? "", this.token, this.project))}</div>`;
    if (d.type === "markdown") return md(c.markdown);
    if (d.type === "link") return html`<p><a class="btn" href=${c.url} target="_blank" rel="noopener external">${icon("ExternalLink", 15)} ${t("doc.open_link")}</a></p>${c.description ? md(c.description) : ""}`;
    const part = (key: "adr.context" | "adr.decision" | "adr.consequences" | "adr.alternatives", s: string) => (s ? html`<section><h2>${t(key)}</h2>${md(s)}</section>` : "");
    return html`${part("adr.context", c.context)}${part("adr.decision", c.decision)}${part("adr.consequences", c.consequences)}${part("adr.alternatives", c.alternatives)}`;
  }

  render() {
    if (this.error) return html`<main style="max-width:600px;margin:60px auto;text-align:center">${icon("Lock", 32)}<h1 style="margin:12px 0">${t("share.invalid_title")}</h1><p class="muted">${this.error}</p></main>`;
    const v = this.view;
    if (!v) return html`<p class="muted" style="padding:24px">${t("app.loading")}</p>`;
    const d = this.current;
    return html`<header><span class="pi"></span><b>${v.project.name}</b><span class="chip ro">${icon("Globe", 12)} ${t(this.project ? "visibility.public_read_only" : "share.read_only")}</span>
      <button class="ghost icon wbtn" aria-pressed=${this.wide ? "true" : "false"} title=${t(this.wide ? "doc.narrow" : "doc.wide")} aria-label=${t(this.wide ? "doc.narrow" : "doc.wide")}
        @click=${() => { this.wide = !this.wide; setWideReading(this.wide); }}>${icon(this.wide ? "Minimize2" : "Maximize2", 15)}</button>
      ${this.project ? html`<a class="btn ghost" href=${loginURL()}>${icon("LogIn", 14)} ${t("visibility.sign_in")}</a>` : ""}</header>
      <div class=${`wrap${v.single ? " single" : ""}${this.wide ? " wide" : ""}`}>
        ${v.single ? "" : html`<nav aria-label=${t("nav.menu")}>${v.documents.map((x) => html`<a href=${this.href(x.slug)} class=${x.id === d?.id ? "on" : ""}>${icon(x.type === "adr" ? "Scale" : x.type === "link" ? "Link" : x.type === "whiteboard" ? "Presentation" : "FileText", 14)} ${x.title}</a>`)}</nav>`}
        <main>${d ? html`<article class="enter"><h1>${d.title}</h1><p class="muted" style="font-size:13px">${t("doc.updated", { date: formatDate(d.updatedAt) })}</p>${this.body(d)}</article>` : html`<p class="muted">${t("share.empty")}</p>`}</main>
      </div>
      ${this.playing && d ? html`<phx-proto-play .token=${this.token} .filesBase=${this.project ? `/api/v1/public/${this.project}/files` : ""} .board=${d.content as Whiteboard} .proto=${this.playing} @close=${() => (this.playing = "")}></phx-proto-play>` : ""}`;
  }
}
customElements.define("phx-shared-view", PhxSharedView);
