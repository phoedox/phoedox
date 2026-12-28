import { docTypeLabel, isPluginDocType, pluginDocType, pluginDocTypes } from "../plugin-docs";
import { pluginDocActions, uiLabel } from "../plugin-host";
import "./plugin-doc";
import { applyAutoLinks, projectAutoLinks } from "../autolinks";
import { onProjectChange } from "../project-live";
import { cachedGet, docPath, showsDraft } from "../prefetch";
import { withoutColorChip } from "../color-remove";
import { LitElement, css, html, unsafeCSS } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { ApiError, adrRef, api, type Decision, type DecisionOption, type DecisionResponse, type Doc, type DraftInfo } from "../api";
import { diffLines, fold, type Hunk } from "../diff";
import { languageName } from "../languages";
import { formatDate, t } from "../i18n";
import { icon } from "../icon";
import { renderMarkdown, taskCount, withoutTitle } from "../md";
import { toggleTask } from "../task-toggle";
import { pluginBlocks } from "../plugin-blocks";
import { contentLocale, currentProject, docsVersion, favorites, navigate, setWideReading, wideReading } from "../state";
import "./request-block";
import "./board";
import "./calendar";
import { recordView } from "../recent";
import { blockStyles } from "./blocks";
import "./zoom-pane";
import { base } from "./shared";
import "./attachments";
import "./page-rules";
import "./page-skill";
import "./task-docs";
import "./doc-share";
import "./comments";
import type { PhxComments } from "./comments";
import { anchorOf, blockFor, type CommentThread } from "../comments";
import type { PhxDocShare } from "./doc-share";
import { toast } from "./toasts";
import { decideQueue, decideQueueParam, decideQueueValue, queueHref, queueStep } from "../decide-queue";
import { fileURL } from "../files";
import { Watched } from "../watched";
import type { PhxImageExport } from "./image-export";
import { EXPORTABLE } from "../snapshot";
import { highlightBlocks } from "../code-blocks";
import "./page-settings";
import type { PhxPageSettings } from "./page-settings";
import { loadSections, onSections, type Sections } from "../page-sections";

export const prose = `
  .prose { line-height: 1.65; }
  .prose h1, .prose h2, .prose h3 { margin: 1.4em 0 .5em; }
  .prose pre { background: var(--surface2); padding: 12px 14px; border-radius: var(--radius); overflow-x: auto; }
  .prose code { font-family: var(--font-mono); font-size: .9em; }
  /* Code colours (code-highlight.ts): the theme's palette tokens. */
  .prose pre .hl-kw { color: var(--tc-purple); }
  .prose pre .hl-cmd { color: var(--tc-blue); font-weight: 600; }
  .prose pre .hl-str { color: var(--tc-green); }
  .prose pre .hl-num { color: var(--tc-orange); }
  .prose pre .hl-com { color: var(--muted); font-style: italic; }
  .prose pre .hl-tag { color: var(--tc-red); }
  .prose pre .hl-prop { color: var(--tc-blue); }
  .prose pre .hl-type { color: var(--tc-yellow); }
  .prose pre .hl-def { color: var(--tc-pink); }
  .prose pre .hl-meta { color: var(--muted); }
  .prose pre .hl-ins { color: var(--good); }
  .prose pre .hl-del { color: var(--bad); }
  /* Colour codes (ADR-0110): a swatch of the colour on a chip. */
  .prose .color-code { display: inline-flex; align-items: center; gap: .35em; padding: 0 .4em; border-radius: calc(var(--radius) * 0.75);
    background: var(--surface2); white-space: nowrap; line-height: 1.5; vertical-align: baseline; }
  .prose .color-swatch { width: .8em; height: .8em; border-radius: 50%; flex: none;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--fg) 22%, transparent); }
  .prose a[title="mention"] { background: var(--accent-soft); padding: 0 5px; border-radius: calc(var(--radius) * 0.5); text-decoration: none; }
  .prose table { border-collapse: collapse; } .prose td, .prose th { border: 1px solid var(--line); padding: 6px 10px; }
  .prose img, .prose .ed-img img { max-width: 100%; height: auto; border-radius: var(--radius); vertical-align: middle; }
  .prose .ed-img { display: inline-block; max-width: 100%; }
  /* Task lists (- [ ] / - [x]): the form rule input { width: 100% } must not
     stretch their checkboxes; no bullet, the box (18px) in front of the text,
     so that wrapped lines start where the text does. */
  .prose li:has(> input[type="checkbox"]), .prose li:has(> p > input[type="checkbox"]:first-child) { list-style: none; }
  .prose li > input[type="checkbox"], .prose li > p > input[type="checkbox"]:first-child {
    margin: 0 4px 0 -26.5px; vertical-align: -.2em; }
  /* Read-only task lists keep full colour (they are disabled only because the page is not edited here). */
  .prose li > input[type="checkbox"]:disabled, .prose li > p > input[type="checkbox"]:disabled { opacity: 1; cursor: default; }
  .prose li > input[type="checkbox"][data-task]:enabled, .prose li > p > input[type="checkbox"][data-task]:enabled { cursor: pointer; }
  ${blockStyles}
`;

/** Documents that always use the whole width (boards, plans, plugin types that ask for it). */
function fullWidth(d: Doc): boolean {
  return ["board", "whiteboard", "app", "calendar", "variants"].includes(d.type) || !!pluginDocType(d.type)?.wide;
}

export class PhxDocView extends Watched(LitElement) {
  static properties = { project: {}, docSlug: {}, kiosk: { type: Boolean }, zoom: { state: true }, doc: { state: true }, draft: { state: true }, showDiff: { state: true }, lang: { state: true }, mainDiff: { state: true }, related: { state: true }, error: { state: true }, confirming: { state: true }, archiving: { state: true }, choice: { state: true }, picks: { state: true }, changing: { state: true }, deciding: { state: true }, queue: { state: true }, colorMenu: { state: true }, sections: { state: true } };
  static styles = [base, unsafeCSS(prose), css`
    .color-menu { position: fixed; z-index: 50; display: flex; flex-direction: column; padding: 4px; min-width: 200px;
      background: var(--bg); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); box-shadow: 0 8px 24px color-mix(in srgb, var(--shade) 14%, transparent);
      transform-origin: top left; transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
      @starting-style { opacity: 0; transform: scale(.97); } }
    .color-menu button { justify-content: flex-start; gap: 8px; background: none; border: 0; color: var(--fg); font-weight: 400; padding: 6px 8px; border-radius: calc(var(--radius) * 0.75); text-align: left; }
    .color-menu button:hover, .color-menu button:focus-visible { background: var(--surface2); outline: none; }
    @media (prefers-reduced-motion: reduce) { .color-menu { transition: opacity var(--dur-fast) ease; @starting-style { transform: none; } } }
    .decide { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.5); padding: 14px 16px; margin: 18px 0; background: var(--surface); }
    .decide h2 { margin-top: 0; display: flex; gap: 8px; align-items: center; }
    .decide fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: 8px; }
    .decide legend { padding: 0; margin-bottom: 8px; font-size: 14px; color: var(--muted); }
    .decide .opt { display: grid; grid-template-columns: auto 1fr; gap: 4px 10px; align-items: start; padding: 10px 12px; border: 1px solid var(--line);
      border-radius: calc(var(--radius) * 1.25); cursor: pointer; transition: border-color var(--dur-fast) ease, background-color var(--dur-fast) ease; }
    .decide .opt input { margin: 3px 0 0; width: auto; }
    .decide .opt b { font-weight: 600; }
    .decide .opt .prose { grid-column: 2; font-size: 14px; }
    .decide .opt .prose > :first-child { margin-top: 0; }
    .decide .opt .prose > :last-child { margin-bottom: 0; }
    .decide .opt.on { border-color: var(--accent); background: var(--accent-soft); }
    .decide .opt.none { border-style: dashed; }
    .decide textarea { min-height: 72px; margin-top: 10px; }
    .decide .row { margin-top: 10px; }
    .dqueue { position: sticky; top: 0; z-index: 3; display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; margin: 0 0 16px; padding: 8px 12px;
      border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); background: var(--accent-soft); font-size: 14px; }
    .dqueue .what { display: inline-flex; gap: 8px; align-items: center; font-weight: 600; }
    .dqueue .pos { font-variant-numeric: tabular-nums; color: var(--muted); font-weight: 400; }
    .dqueue .row { margin-left: auto; display: flex; gap: 6px; flex-wrap: wrap; }
    .dqueue .row a.btn, .dqueue .row button { padding: 4px 10px; font-size: 13px; }
    .answers { list-style: none; padding: 0; margin: 6px 0 0; display: grid; gap: 6px; font-size: 14px; }
    .answers li { display: grid; gap: 2px; padding: 8px 10px; border-left: 3px solid var(--line); background: var(--surface2); border-radius: 0 var(--radius) var(--radius) 0; }
    .answers li.none { border-left-color: var(--signal); }
    .answers li.chosen { border-left-color: var(--good); }
    .answers .who { color: var(--muted); font-size: 13px; }
    @media (hover: hover) and (pointer: fine) { .decide .opt:hover { border-color: var(--accent); } }
    /* Centred reading column; "full width" lifts the limit. */
    article { max-width: var(--reading-width, 820px); margin-inline: auto; }
    article.wide { max-width: none; }
    header { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; flex-wrap: wrap; margin-bottom: 14px; }
    .meta { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    section { margin-top: 18px; }
    section h2 { font-size: 15px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-family: var(--font-body); margin-bottom: 4px; }
    .prose img, .prose phx-mermaid { cursor: zoom-in; }
    dialog.zoom.diagram { width: 94vw; height: 90vh; background: var(--surface); border-radius: calc(var(--radius) * 1.5); padding: 16px; overflow: hidden; --zoom-max: none; --zoom-height: 100%; --zoom-bar-align: start; }
    dialog.zoom.diagram phx-zoom-pane { height: 100%; grid-template-rows: auto minmax(0, 1fr); }
    dialog.zoom.diagram .close { top: 12px; right: 12px; }
    /* A block with its own pan and zoom fills the dialog below its actions. */
    dialog.zoom.canvas[open] { display: flex; flex-direction: column; gap: 8px; padding-top: 12px; }
    dialog.zoom.canvas .cbar { display: flex; min-height: 32px; align-items: center; padding-right: 44px; }
    dialog.zoom.canvas .cbar .zacts { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); }
    dialog.zoom.canvas > phx-plugin-block { flex: 1; min-height: 0; margin: 0; }
    dialog.zoom .zacts { display: inline-flex; }
    dialog.zoom .zacts button { border: 0; background: transparent; color: var(--muted); padding: 4px 7px; min-height: 0; display: inline-flex; align-items: center; }
    @media (hover: hover) and (pointer: fine) { dialog.zoom .zacts button:hover { color: var(--fg); } }
    dialog.zoom.diagram phx-zoom-pane > :not([slot]) { margin: 0; }
    dialog.zoom { border: none; padding: 0; background: transparent; max-width: 94vw; max-height: 92vh; overflow: visible;
      transition: opacity var(--dur) var(--ease-out), transform var(--dur) var(--ease-out); @starting-style { opacity: 0; transform: scale(.97); } }
    dialog.zoom::backdrop { background: color-mix(in srgb, var(--shade) 70%, transparent); }
    dialog.zoom figure { margin: 0; display: grid; gap: 8px; justify-items: center; }
    dialog.zoom img { max-width: 94vw; max-height: 86vh; border-radius: var(--radius); object-fit: contain; cursor: zoom-out; }
    dialog.zoom figcaption { color: var(--on-color); font-size: 14px; }
    dialog.zoom .close { position: fixed; top: 16px; right: 16px; background: var(--surface); }
    @media (prefers-reduced-motion: reduce) { dialog.zoom { transition: opacity var(--dur) ease; @starting-style { opacity: 0; transform: none; } } }
    .notice.small-note { padding: 6px 12px; font-size: 13px; color: var(--muted); }
    .notice { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 10px 14px; margin: 0 0 16px; border-radius: 0 var(--radius) var(--radius) 0;
      background: var(--surface2); border-left: 3px solid var(--accent); font-size: 14px; }
    .ref { font-family: var(--font-mono); font-size: 13px; }
    button.icon, a.btn.icon { padding: 7px 9px; }
    button.icon[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); }
    button.icon[aria-pressed="true"] .ico { fill: currentColor; }
    .small { font-size: 13px; padding: 3px 9px; }
    .draft { border-left-color: var(--signal); justify-content: space-between; }
    .draft .who { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .diff { font-family: var(--font-mono); font-size: 13px; line-height: 1.55; border: 1px solid var(--line); border-radius: var(--radius); overflow-x: auto; background: var(--surface); margin: -6px 0 18px; }
    .diff div { white-space: pre-wrap; word-break: break-word; padding: 0 12px 0 28px; position: relative; min-height: 1.55em; }
    .diff div::before { position: absolute; left: 10px; color: var(--muted); }
    .diff .add { background: color-mix(in srgb, var(--good) 14%, transparent); } .diff .add::before { content: "+"; color: var(--good); }
    .diff .del { background: color-mix(in srgb, var(--bad) 12%, transparent); } .diff .del::before { content: "−"; color: var(--bad); }
    .diff .fold { color: var(--muted); font-family: var(--font-body); font-size: 12.5px; padding: 4px 12px; background: var(--surface2); }
    /* Comments on blocks: a bar marks commented blocks, buttons appear in the gutter next to the hovered block. */
    article { position: relative; }
    .prose > .commented { position: relative; }
    .prose > .commented::before { content: ""; position: absolute; left: -14px; top: 3px; bottom: 3px; width: 3px; border-radius: calc(var(--radius) * 0.25); background: var(--accent); }
    .prose > phx-request-block.commented { box-shadow: -14px 0 0 -11px var(--accent); }
    .prose > .flash { background: var(--accent-soft); border-radius: calc(var(--radius) * 0.75); transition: background var(--dur) var(--ease-out); }
    .cbtns { position: absolute; left: -38px; display: grid; gap: 4px; opacity: 0; pointer-events: none; transition: opacity var(--dur-fast) ease; }
    /* A bridge to the text, so moving the pointer over to the buttons keeps them. */
    .cbtns::after { content: ""; position: absolute; top: 0; bottom: 0; left: 100%; width: 14px; }
    .cbtns.on { opacity: 1; pointer-events: auto; }
    .cbtns button { padding: 4px 6px; font-size: 12px; gap: 3px; }
    /* Without room left of the text (narrow window, page next to the sidebar) they sit above the block on the right. */
    .cbtns.right { left: auto; right: -6px; grid-auto-flow: column; transform: translateY(-100%); }
    .cbtns.right::after { top: 100%; bottom: auto; left: 0; right: 0; width: auto; height: 10px; }
    @media (max-width: 1100px) { .cbtns { left: auto; right: -6px; grid-auto-flow: column; transform: translateY(-100%); }
      .cbtns::after { top: 100%; bottom: auto; left: 0; right: 0; width: auto; height: 10px; } }
    /* Code blocks: in their top right corner, where the copy button is expected. */
    .cbtns.inside, .cbtns.inside.right { left: auto; right: 6px; grid-auto-flow: column; transform: none; }
    .cbtns.inside::after { display: none; }
    .cbtns.inside button { background: var(--surface); border: 1px solid var(--line); }
    .cbtns .copy.done { color: var(--good); }
    @media (prefers-reduced-motion: reduce) { .prose > .flash { transition: none; } }
  `];
  project = "";
  docSlug = "";
  doc?: Doc;
  /** The open draft, shown to editors (ADR-0027). */
  draft?: DraftInfo;
  archiving = false;
  showDiff = false;
  /** Image shown large (click on a picture in the page). */
  /** A picture (src) or a Mermaid diagram (mermaid: its source) shown large. */
  zoom?: { src: string; alt: string; block?: HTMLElement; copy?: HTMLElement; canvas?: boolean };
  /** Requested language in multilingual projects. */
  lang = "";
  /** Changes of the main language since the shown translation was made. */
  mainDiff?: Hunk[];
  /** Other decisions by slug, to show numbers and titles of linked ones. */
  related = new Map<string, Decision>();
  error = "";
  confirming = false;
  private loaded = "";
  /** Open comment threads, to mark the blocks they are about. */
  private threads: CommentThread[] = [];
  private hovered?: HTMLElement;
  private gutterTimer?: ReturnType<typeof setTimeout>;
  /** Wall display: only title and content, never the live editor. */
  kiosk = false;
  /** Right-click menu on a colour chip (ADR-0110): where, and which chip of the page. */
  colorMenu?: { x: number; y: number; n: number; opener: HTMLElement };

  /** Loads the page again in place (after its access changed); open dialogs stay. */
  async reload() {
    const doc = await api<Doc>("GET", `/projects/${this.project}/documents/${this.docSlug}${this.lang ? `?lang=${this.lang}` : ""}`).catch(() => undefined);
    if (doc) {
      // A draft may have been opened, published or discarded meanwhile.
      this.draft = !this.kiosk && (doc.type === "markdown" || doc.type === "adr" || !!pluginDocType(doc.type)?.drafts) && ["editor", "owner"].includes(doc.role ?? currentProject.get()?.role ?? "")
        ? await api<DraftInfo>("GET", `/projects/${this.project}/documents/${doc.id}/draft`).catch(() => undefined)
        : undefined;
      this.doc = doc;
    }
    docsVersion.set(docsVersion.get() + 1);
  }

  private unlive?: () => void;
  private unsections?: () => void;
  /** Comments and attachments shown on this page (ADR-0126); unknown until loaded. */
  sections?: Sections;

  connectedCallback() {
    super.connectedCallback();
    this.unsections = onSections((s) => { if (s.doc === this.doc?.id) this.sections = s; });
    // Someone else published, restored or deleted this page: show it at once.
    this.unlive = onProjectChange(/^document\.(update|draft_start|draft_write|draft_publish|restore_version|translation|archive|delete|restrict)$/, (cs) => {
      const mine = cs.filter((c) => c.subject === this.doc?.id);
      if (!mine.length) return;
      if (mine.some((c) => c.kind === "document.delete")) {
        toast(t("live.page_deleted"));
        navigate(`/p/${this.project}`);
        return;
      }
      void this.reload();
    });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    clearTimeout(this.gutterTimer);
    this.unlive?.();
    this.unsections?.();
  }


  async willUpdate() {
    // The project's languages arrive with the project; reload once they are known.
    const proj0 = currentProject.get();
    const key = this.project + "/" + this.docSlug + "/" + (proj0?.slug === this.project ? proj0.mainLocale + proj0.locales.join() : "?") + "/" + contentLocale.get();
    if (key !== this.loaded) {
      this.loaded = key;
      this.doc = undefined;
      this.error = ""; // from a page loaded before (e.g. with the previous project)
      this.confirming = false;
      this.choice = ""; // a choice made on the page before (queue: skipped)
      this.picks = [];
      this.changing = false;
      try {
        const proj = currentProject.get();
        this.lang = proj?.mainLocale ? contentLocale.get() || proj.mainLocale : "";
        this.mainDiff = undefined;
        const doc = await cachedGet<Doc>(docPath(this.project, this.docSlug, this.lang));
        if (doc.type === "adr" && (doc.content?.supersedes || doc.content?.supersededBy || doc.content?.partlySupersededBy?.length)) {
          const all = await api<Decision[]>("GET", `/projects/${this.project}/decisions`).catch(() => []);
          this.related = new Map(all.map((d) => [d.slug, d]));
        }
        this.draft = undefined;
        this.showDiff = false;
        if (!this.kiosk && showsDraft(doc)) {
          this.draft = await cachedGet<DraftInfo>(`/projects/${this.project}/documents/${doc.id}/draft`).catch(() => undefined);
        }
        const queue = doc.type === "adr" && !this.kiosk && this.queueMode() ? await this.loadQueue() : undefined;
        if (this.loaded !== key) return; // a newer load started meanwhile
        this.queue = queue;
        this.doc = doc;
        recordView(this.project, "document", doc.id);
        // Addresses use the id, not the (main-language) slug: old links and
        // [[slug]] links end up at the same address.
        if (!this.kiosk) {
          const prefix = `/p/${this.project}/d/`;
          const here = location.pathname;
          if (here.startsWith(prefix)) {
            const rest = here.slice(prefix.length);
            const ref = decodeURIComponent(rest.split("/")[0]);
            if (ref !== doc.id) history.replaceState(history.state, "", prefix + doc.id + rest.slice(rest.split("/")[0].length) + location.search + location.hash);
          }
        }
      } catch (e) {
        if (this.loaded !== key) return;
        this.error = e instanceof ApiError ? e.text : t("error.unknown");
      }
    }
  }

  /** Top-level blocks of the rendered text (paragraphs, headings, lists, code, request blocks …). */
  private blocks(): HTMLElement[] {
    return [...this.renderRoot.querySelectorAll<HTMLElement>(".prose > *")].filter((b) => (b.textContent ?? "").trim() !== "");
  }

  /** Threads per block index. */
  private threadsByBlock(blocks: HTMLElement[]): Map<number, CommentThread[]> {
    const texts = blocks.map((b) => b.textContent ?? "");
    const by = new Map<number, CommentThread[]>();
    for (const th of this.threads) {
      if (th.resolvedAt || !th.anchor) continue;
      const i = blockFor(th.anchor, texts);
      if (i >= 0) by.set(i, [...(by.get(i) ?? []), th]);
    }
    return by;
  }

  private markBlocks() {
    const blocks = this.blocks();
    const by = this.threadsByBlock(blocks);
    blocks.forEach((b, i) => b.classList.toggle("commented", by.has(i)));
    const c = this.renderRoot.querySelector<PhxComments>("phx-comments");
    if (c) c.blockTexts = blocks.map((b) => b.textContent ?? "");
  }

  updated(changed: Map<string, unknown>) {
    const id = this.doc?.id;
    if (changed.has("doc") && id && this.sections?.doc !== id) {
      void loadSections(this.project, id).then((s) => { if (this.doc?.id === s.doc) this.sections = s; });
    }
    // A wall display (plugin com.phoedox.kiosk) lets a whiteboard fill the screen.
    this.toggleAttribute("fill", this.kiosk && this.doc?.type === "whiteboard");
    this.markBlocks();
    this.enableTasks();
    highlightBlocks(this.renderRoot);
    // References in the text become links (decision numbers, ext refs, §6.4, own rules).
    const prose = [...this.renderRoot.querySelectorAll<HTMLElement>(".prose")];
    if (prose.length && this.project) void projectAutoLinks(this.project).then((al) => prose.forEach((p) => p.isConnected && applyAutoLinks(p, al)));
  }

  private onComments(e: CustomEvent<CommentThread[]>) {
    this.threads = e.detail;
    this.markBlocks();
  }

  /** Shows the gutter buttons next to the block under the pointer. */
  private onHover(e: MouseEvent) {
    const target = e.target as HTMLElement;
    // Back on the buttons or a block: keep them.
    if (target.closest(".cbtns, .prose")) clearTimeout(this.gutterTimer);
    const block = target.closest<HTMLElement>(".prose > *");
    const btns = this.renderRoot.querySelector<HTMLElement>(".cbtns");
    const picture = !!block?.matches(EXPORTABLE);
    if (!btns || !block || (!picture && (block.textContent ?? "").trim() === "")) return;
    if (block === this.hovered) return;
    this.hovered = block;
    const article = this.renderRoot.querySelector("article")!;
    const code = block.matches("pre");
    btns.style.top = `${block.getBoundingClientRect().top - article.getBoundingClientRect().top + (code ? 6 : 0)}px`;
    btns.classList.toggle("inside", code);
    // Room left of the text for the buttons (the sidebar may be right next to it).
    btns.classList.toggle("right", article.getBoundingClientRect().left - this.getBoundingClientRect().left < 44);
    const copy = btns.querySelector<HTMLButtonElement>(".copy")!;
    copy.style.display = code ? "" : "none";
    copy.classList.remove("done");
    const blocks = this.blocks();
    const list = this.threadsByBlock(blocks).get(blocks.indexOf(block)) ?? [];
    const count = btns.querySelector<HTMLButtonElement>(".count")!;
    count.style.display = list.length ? "" : "none";
    count.querySelector("span")!.textContent = String(list.length);
    count.dataset.thread = list[0]?.id ?? "";
    btns.querySelector<HTMLButtonElement>(".img")!.style.display = picture ? "" : "none";
    btns.querySelector<HTMLButtonElement>(".full")!.style.display = picture ? "" : "none";
    btns.classList.add("on");
  }

  /** Copies the text of the code block under the pointer. */
  private copyCode = async (e: Event) => {
    const block = this.hovered;
    if (!block) return;
    const text = (block.querySelector("code") ?? block).textContent ?? "";
    try {
      await navigator.clipboard.writeText(text.replace(/\n$/, ""));
      (e.currentTarget as HTMLElement | null)?.classList.add("done");
      toast(t("code.copied"), "ok");
    } catch {
      toast(t("error.unknown"), "error");
    }
  };

  private hideGutter(e: MouseEvent) {
    const to = e.relatedTarget as HTMLElement | null;
    if (to && (to.closest(".cbtns") || to.closest(".prose"))) return;
    // A moment's grace, so the pointer can cross over to the buttons.
    clearTimeout(this.gutterTimer);
    this.gutterTimer = setTimeout(() => {
      this.hovered = undefined;
      this.renderRoot.querySelector(".cbtns")?.classList.remove("on");
    }, 450);
  }

  private commentBlock() {
    if (!this.hovered) return;
    this.renderRoot.querySelector<PhxComments>("phx-comments")?.startOnBlock(anchorOf(this.hovered.textContent ?? ""));
  }

  /** Opens "Export as image" for the block under the pointer. */
  private async exportBlock(_e?: Event, block = this.hovered) {
    if (!block) return;
    await import("./image-export");
    this.renderRoot.querySelector<PhxImageExport>("phx-image-export")?.open(block, this.doc?.slug ?? "");
  }

  private showThread(e: Event) {
    const id = (e.currentTarget as HTMLElement).dataset.thread;
    if (id) this.renderRoot.querySelector<PhxComments>("phx-comments")?.reveal(id);
  }

  /** Scrolls to the block a thread quotes and highlights it. */
  private showBlock(e: CustomEvent<string>) {
    const blocks = this.blocks();
    const b = blocks[blockFor(e.detail, blocks.map((x) => x.textContent ?? ""))];
    if (!b) return;
    b.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    b.classList.add("flash");
    setTimeout(() => b.classList.remove("flash"), 1600);
  }

  private async deleteDoc() {
    const doc = this.doc;
    try {
      await api("DELETE", `/projects/${this.project}/documents/${this.docSlug}`);
      docsVersion.set(docsVersion.get() + 1);
      navigate(`/p/${this.project}`);
      if (doc) {
        const project = this.project;
        toast(t("doc.trashed", { title: doc.title }), "ok", {
          label: t("doc.undo"),
          run: async () => {
            try {
              await api("POST", `/projects/${project}/trash/${doc.id}/restore`);
              docsVersion.set(docsVersion.get() + 1);
              navigate(`/p/${project}/d/${doc.slug}`);
            } catch (err) {
              toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
            }
          },
        });
      }
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  /** Keeps a copy of the link's target (a manual, a data sheet) as a project file. */
  private async archive(d: Doc) {
    this.archiving = true;
    try {
      await api("POST", `/projects/${this.project}/documents/${d.slug}/archive`);
      toast(t("link.archived"), "ok");
      await this.reload();
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    } finally {
      this.archiving = false;
    }
  }

  private async toggleFavorite(personal: boolean, on: boolean) {
    try {
      await api(on ? "PUT" : "DELETE", `/projects/${this.project}/favorites/${this.doc!.id}?scope=${personal ? "me" : "project"}`);
      docsVersion.set(docsVersion.get() + 1);
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  /** Lines of a version's text for comparing. */
  private static lines(type: Doc["type"], c: any): string[] {
    if (type === "markdown") return (c?.markdown ?? "").replace(/\n$/, "").split("\n");
    if (type === "link") return (c?.description ?? "").split("\n");
    return ["context", "decision", "consequences", "alternatives"].flatMap((k) => [`## ${t(`adr.${k}` as any)}`, ...(c?.[k] ?? "").split("\n"), ""]);
  }

  private async toggleMainDiff(d: Doc) {
    if (this.mainDiff) {
      this.mainDiff = undefined;
      return;
    }
    const base = `/projects/${this.project}/documents/${d.id}/versions`;
    try {
      const [from, to] = await Promise.all([api<any>("GET", `${base}/${d.translation!.sourceVersion}`), api<any>("GET", `${base}/${d.version}`)]);
      this.mainDiff = fold(diffLines(PhxDocView.lines(d.type, from.content), PhxDocView.lines(d.type, to.content)));
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  /** Notes on the shown language (ADR-0028); the switcher sits in the header. */
  private languageNotes(d: Doc) {
    const proj = currentProject.get();
    if (!proj?.mainLocale) return "";
    const main = proj.mainLocale;
    const tr = d.translation;
    const wanted = this.lang || main;
    const outdated = tr && tr.sourceVersion < d.version;
    return html`
      ${wanted !== main && !tr ? html`<p class="notice small-note" role="note">${icon("Globe", 14)} ${t("lang.not_translated", { lang: languageName(wanted), main: languageName(main) })}</p>` : ""}
      ${outdated ? html`<div class="notice" role="note">${icon("TriangleAlert", 14)} <span>${t("lang.outdated", { main: languageName(main) })}</span>
          <button class="ghost small" aria-expanded=${this.mainDiff ? "true" : "false"} @click=${() => this.toggleMainDiff(d)}>${t(this.mainDiff ? "lang.hide_main_changes" : "lang.show_main_changes")}</button></div>
        ${this.mainDiff ? html`<div class="diff" role="region" aria-label=${t("lang.show_main_changes")}>${this.mainDiff.map((h) =>
          h.op === "…" ? html`<div class="fold">${h.count === 1 ? t("history.unchanged_one") : t("history.unchanged", { count: h.count })}</div>`
          : html`<div class=${h.op === "+" ? "add" : h.op === "-" ? "del" : ""}>${h.text}</div>`)}</div>` : ""}` : ""}
      ${tr?.machine ? html`<p class="notice" role="note">${icon("Bot", 14)} ${t("lang.machine")}</p>` : ""}
      ${tr?.original ? html`<p class="notice small-note" role="note">${icon("Languages", 14)} ${t("lang.original", { lang: languageName(wanted) })}</p>` : ""}`;
  }

  /** "Translate" next to "Edit" when a further language is chosen. */
  private translateButton(d: Doc) {
    const proj = currentProject.get();
    if (!proj?.mainLocale || !this.lang || this.lang === proj.mainLocale) return "";
    const label = d.translation ? t("lang.edit_translation") : t("lang.translate");
    return html`<a class="btn ghost icon" href="/p/${this.project}/d/${d.id}/translate/${this.lang}" title=${label} aria-label=${label}>${icon("Languages", 15)}</a>`;
  }

  /** Pictures in the text open large. */
  private onClick = (e: Event) => {
    // Links to sections of this page (§6.4) scroll inside the page.
    const a = e.composedPath().find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement);
    const hash = a?.getAttribute("href") ?? "";
    if (hash.startsWith("#") && hash.length > 1) {
      const target = this.renderRoot.querySelector<HTMLElement>(`[id="${CSS.escape(hash.slice(1))}"]`);
      if (target) {
        e.preventDefault();
        history.replaceState(history.state, "", hash);
        target.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        return;
      }
    }
    const diagram = e.composedPath().find((n): n is HTMLElement => n instanceof HTMLElement && n.localName === "phx-mermaid");
    if (diagram?.closest(".prose") && !diagram.closest("a") && !diagram.closest("dialog")) {
      this.openBlock(diagram);
      return;
    }
    const img = e.composedPath().find((n): n is HTMLImageElement => n instanceof HTMLImageElement);
    if (!img || !img.closest(".prose") || img.closest("a")) return;
    this.zoom = { src: img.currentSrc || img.src, alt: img.alt };
    this.updateComplete.then(() => this.renderRoot.querySelector<HTMLDialogElement>("dialog.zoom")?.showModal());
  };

  /** Shows a block of the page large, zoomable, with its actions. */
  private openBlock(block: HTMLElement) {
    const copy = block.cloneNode(true) as HTMLElement;
    copy.classList.remove("commented", "flash");
    // A plugin element that pans and zooms by itself (attribute "canvas", e.g.
    // the family tree) gets the whole dialog instead of being scaled.
    const canvas = !!block.shadowRoot?.querySelector("[canvas]");
    if (canvas) copy.setAttribute("data-board", "");
    this.zoom = { src: "", alt: t("picture.zoom"), block, copy, canvas };
    this.updateComplete.then(() => this.renderRoot.querySelector<HTMLDialogElement>("dialog.zoom")?.showModal());
  }

  private zoomDialog() {
    const z = this.zoom;
    if (!z) return "";
    const close = () => { this.renderRoot.querySelector<HTMLDialogElement>("dialog.zoom")?.close(); };
    if (z.block && z.copy) {
      const block = z.block;
      const commentable = this.doc?.type !== "link" && currentProject.get()?.role !== "visitor";
      const acts = html`<span slot="actions" class="zacts">
            ${commentable ? html`<button title=${t("comment.on_block")} aria-label=${t("comment.on_block")} @click=${() => { close(); this.hovered = block; this.commentBlock(); }}>${icon("MessageSquarePlus", 14)}</button>` : ""}
            ${block.matches(EXPORTABLE) ? html`<button title=${t("imgexp.button")} aria-label=${t("imgexp.button")} @click=${() => void this.exportBlock(undefined, block)}>${icon("ImageDown", 14)}</button>` : ""}
          </span>`;
      return html`<dialog class="zoom diagram ${z.canvas ? "canvas" : ""}" aria-label=${z.alt} @close=${() => (this.zoom = undefined)} @click=${(e: Event) => { if (e.target === e.currentTarget) close(); }}>
        ${z.canvas ? html`<div class="cbar">${commentable || block.matches(EXPORTABLE) ? acts : ""}</div>${z.copy}` : html`<phx-zoom-pane>${z.copy}${acts}</phx-zoom-pane>`}
        <button class="ghost icon close" aria-label=${t("board.close")} @click=${close}>${icon("X", 16)}</button>
      </dialog>`;
    }
    return html`<dialog class="zoom" aria-label=${z.alt || t("picture.zoom")} @close=${() => (this.zoom = undefined)} @click=${close}>
      <figure><img src=${z.src} alt=${z.alt}>${z.alt ? html`<figcaption>${z.alt}</figcaption>` : ""}</figure>
      <button class="ghost icon close" aria-label=${t("board.close")} @click=${close}>${icon("X", 16)}</button>
    </dialog>`;
  }

  private draftNotice(d: Doc) {
    const dr = this.draft;
    // Drafts belong to the main language; floor plans show their own note.
    if (!dr || d.translation || pluginDocType(d.type)) return "";
    const names = dr.participants.map((p) => (p.ai ? t("draft.ai_participant", { name: p.name }) : p.name)).join(", ");
    const code = dr.code ? html`<br>${icon("GitPullRequest", 14)} ${dr.code.pr
      ? html`<a href=${dr.code.url ?? "#"} target="_blank" rel="noopener external">${dr.code.repo}#${dr.code.pr}</a>`
      : html`<code>${dr.code.repo}@${dr.code.branch}</code>`} · ${t("draft.code_hint")}` : "";
    // Decisions have drafts only for pull requests: a note, no editor.
    if (d.type === "adr") {
      return html`<div class="notice draft" role="note"><span class="who">${icon("FilePen", 15)} ${t("draft.open_notice", { names, date: formatDate(dr.updatedAt) })}${code}</span></div>`;
    }
    let hunks: Hunk[] = [];
    if (this.showDiff) {
      const lines = (title: string, md: string) => [`${t("history.title_label")}: ${title}`, "", ...md.replace(/\n$/, "").split("\n")];
      hunks = fold(diffLines(lines(d.title, d.content?.markdown ?? ""), lines(dr.title, dr.markdown)));
    }
    return html`<div class="notice draft" role="note">
        <span class="who">${icon("FilePen", 15)} ${t("draft.open_notice", { names, date: formatDate(dr.updatedAt) })}${code}</span>
        <span class="row">
          <button class="ghost" aria-expanded=${this.showDiff ? "true" : "false"} @click=${() => (this.showDiff = !this.showDiff)}>${t(this.showDiff ? "draft.hide_changes" : "draft.show_changes")}</button>
          <a class="btn" href="/p/${this.project}/d/${d.id}/edit">${icon("Pencil", 14)} ${t("draft.continue")}</a>
        </span>
      </div>
      ${this.showDiff ? html`<div class="diff" role="region" aria-label=${t("draft.changes")}>${hunks.some((h) => h.op === "+" || h.op === "-") ? hunks.map((h) =>
        h.op === "…" ? html`<div class="fold">${h.count === 1 ? t("history.unchanged_one") : t("history.unchanged", { count: h.count })}</div>`
        : html`<div class=${h.op === "+" ? "add" : h.op === "-" ? "del" : ""}>${h.text}</div>`) : html`<div class="fold">${t("history.no_changes")}</div>`}</div>` : ""}`;
  }

  /** Adds a variant (a copy) of an app or whiteboard; it becomes a group first (ADR-0122). */
  private async addVariant(d: Doc) {
    const { addVariant } = await import("./variants");
    const group = await addVariant(this.project, d.id, d.id);
    if (group) navigate(`/p/${this.project}/d/${group}`);
  }

  private body(d: Doc) {
    const c = d.content ?? {};
    if (d.type === "board") return html`${c.description ? html`<div class="prose">${unsafeHTML(renderMarkdown(c.description, this.project, d.id))}</div>` : ""}
      <phx-board .project=${this.project} .doc=${d} @changed=${() => this.reload()}></phx-board>`;
    if (d.type === "whiteboard") {
      // The editor (with Rough.js) loads only when a whiteboard is opened.
      void import("./whiteboard");
      // On a wall display the board fills the screen (as a page of its own).
      if (d.parentId && !this.kiosk) void import("./variants");
      return html`${d.parentId && !this.kiosk ? html`<phx-variant-note .project=${this.project} .doc=${d}></phx-variant-note>` : ""}<phx-whiteboard ?standalone=${this.kiosk} .project=${this.project} .doc=${d} ?canEdit=${!this.kiosk && ["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "")}></phx-whiteboard>`;
    }
    if (d.type === "calendar") return html`<phx-calendar-doc .project=${this.project} .doc=${d} ?canEdit=${!this.kiosk && ["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "")} @changed=${() => this.reload()}></phx-calendar-doc>`;
    if (d.type === "app") {
      void import("./apps");
      return html`${d.parentId ? html`<phx-variant-note .project=${this.project} .doc=${d}></phx-variant-note>` : ""}<phx-app-view .project=${this.project} .doc=${d}></phx-app-view>`;
    }
    if (d.type === "variants") {
      // A group of app or whiteboard variants (ADR-0122).
      void import("./variants");
      return html`<phx-variants .project=${this.project} .doc=${d}></phx-variants>`;
    }
    // Reading the plugin blocks re-renders once a project's plugins are known (ADR-0086).
    if (d.type === "markdown") return html`<div class="prose page-md" data-plugin-blocks=${pluginBlocks.get().size} @change=${this.onTask}>${unsafeHTML(renderMarkdown(withoutTitle(c.markdown ?? "", d.title), this.project, d.id))}</div>`;
    if (d.type === "link") return html`<p><a class="btn" href=${c.url} target="_blank" rel="noopener external">${icon("ExternalLink", 15)} ${t("doc.open_link")}</a></p>
      <p class="mono muted">${c.url}</p>
      <p class="row">${c.archive ? html`<a class="btn ghost" href=${fileURL({ id: c.archive.file, name: d.title })} target="_blank">${icon("Archive", 15)} ${t("link.archived_copy", { date: formatDate(c.archive.at) })}</a>` : ""}
        ${["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "") ? html`<button class="ghost" ?disabled=${this.archiving} @click=${() => this.archive(d)}>${icon("Download", 15)} ${c.archive ? t("link.archive_again") : t("link.archive")}</button>` : ""}</p>
      ${c.description ? html`<div class="prose">${unsafeHTML(renderMarkdown(c.description, this.project))}</div>` : ""}`;
    if (isPluginDocType(d.type)) {
      // A plugin's document type (ADR-0087): its element shows and edits it.
      return html`${typeof c.description === "string" && c.description ? html`<div class="prose">${unsafeHTML(renderMarkdown(c.description, this.project, d.id))}</div>` : ""}<phx-plugin-doc .project=${this.project} .doc=${d} .draft=${this.draft} @changed=${() => this.reload()} ?editable=${!this.kiosk && ["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "")} data-types=${pluginDocTypes.get().size}></phx-plugin-doc>`;
    }
    const part = (key: "adr.context" | "adr.decision" | "adr.consequences" | "adr.alternatives", md: string) =>
      md ? html`<section><h2>${t(key)}</h2><div class="prose">${unsafeHTML(renderMarkdown(md, this.project))}</div></section>` : "";
    return html`
      ${part("adr.context", c.context)}${this.decidePanel(d)}${part("adr.decision", c.decision)}${part("adr.consequences", c.consequences)}${part("adr.alternatives", c.alternatives)}
      ${this.proposalPanel(d)}${this.answers(d)}
      ${c.supersedes ? html`<p class="muted">${t(c.supersedesPartly ? "adr.supersedes_partly_label" : "adr.supersedes")}: ${this.decisionLink(c.supersedes)}${c.supersedesPartly && c.supersedesScope ? html` – ${c.supersedesScope}` : ""}</p>` : ""}`;
  }

  /** Link to another decision as "ADR-0003 Title" (slug if unknown). */
  private decisionLink(slug: string) {
    const d = this.related.get(slug);
    return html`<a href="/p/${this.project}/d/${slug}">${d ? html`<span class="ref">${d.ref}</span> ${d.title}` : slug}</a>`;
  }

  /** Open decisions when the page is a step of "decide one after another". */
  queue?: Decision[];

  private queueMode() {
    return new URLSearchParams(location.search).get(decideQueueParam) === decideQueueValue;
  }

  private async loadQueue() {
    return decideQueue(await api<Decision[]>("GET", `/projects/${this.project}/decisions`).catch(() => []));
  }

  /** After a choice in the queue: on to the next open decision, or back to the list when none is left. */
  private async queueOn(d: Doc) {
    const q = await this.loadQueue();
    const next = queueStep(q, d.number ?? 0).next;
    if (next) {
      navigate(queueHref(this.project, next));
      return;
    }
    toast(t("dq.all_done"));
    navigate(`/p/${this.project}/decisions`);
  }

  /** Bar above a decision opened from "decide one after another". */
  private queueBar(d: Doc) {
    const q = this.queue;
    if (!q || d.type !== "adr") return "";
    const s = queueStep(q, d.number ?? 0);
    const exit = `/p/${this.project}/d/${d.id}`;
    return html`<nav class="dqueue" aria-label=${t("dq.label")}>
      <span class="what">${icon("ListChecks", 16)} ${t("dq.label")}
        <span class="pos">${s.pos ? t("dq.pos", { pos: s.pos, total: s.total }) : s.total ? t("dq.left", { count: s.total }) : t("dq.none_left")}</span></span>
      <span class="row">
        ${s.prev ? html`<a class="btn ghost" href=${queueHref(this.project, s.prev)} title=${s.prev.title}>${icon("ArrowLeft", 14)} ${t("dq.prev")}</a>` : ""}
        ${s.next ? html`<a class="btn ${s.pos ? "ghost" : ""}" href=${queueHref(this.project, s.next)} title=${s.next.title}>${t(s.pos ? "dq.skip" : "dq.next")} ${icon("ArrowRight", 14)}</a>` : ""}
        <a class="btn ghost" href=${exit} title=${t("dq.exit")} aria-label=${t("dq.exit")}>${icon("X", 14)}</a>
      </span>
    </nav>`;
  }

  /** Chosen option id (or "none") in the decide form. */
  choice = "";
  /** Chosen option ids when several can be picked (select many). */
  picks: string[] = [];
  /** The decide form is open again to change an accepted choice. */
  changing = false;
  deciding = false;

  private async decide(e: SubmitEvent, d: Doc) {
    e.preventDefault();
    const many = d.content?.select === "many" && this.choice !== "none";
    if (many ? !this.picks.length : !this.choice) return;
    const form = e.target as HTMLFormElement;
    const comment = String(new FormData(form).get("comment") ?? "").trim();
    this.deciding = true;
    try {
      await api("POST", `/projects/${this.project}/documents/${d.slug}/decide`, many
        ? { choices: this.picks, comment, expectVersion: d.version }
        : { choice: this.choice, comment, expectVersion: d.version });
      const proposal = !(d.content?.options ?? []).length;
      toast(t(this.choice === "none" ? (proposal ? "decide.done_changes" : "decide.done_none") : "decide.done"));
      this.choice = "";
      this.picks = [];
      this.changing = false;
      form.reset();
      docsVersion.set(docsVersion.get() + 1);
      if (this.queue) {
        await this.queueOn(d);
        return;
      }
      await this.reload();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    } finally {
      this.deciding = false;
    }
  }

  /** Picks or unpicks an option of a decision with select many; "none" stands alone. */
  private togglePick(id: string, on: boolean) {
    if (id === "none") {
      this.choice = on ? "none" : "";
      if (on) this.picks = [];
      return;
    }
    this.choice = "";
    this.picks = on ? [...this.picks.filter((x) => x !== id), id] : this.picks.filter((x) => x !== id);
  }

  /** Open decision with options: choose one (or several with select many), or answer that nothing fits (ADR-0062). */
  private decidePanel(d: Doc) {
    const c = d.content ?? {};
    const opts: DecisionOption[] = c.options ?? [];
    const canDecide = ["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "");
    if (!opts.length || (c.status !== "proposed" && !(this.changing && canDecide && this.changeable(d)))) return "";
    const many = c.select === "many";
    const on = (id: string) => (many && id !== "none" ? this.picks.includes(id) : this.choice === id);
    const ready = many ? this.picks.length > 0 || this.choice === "none" : !!this.choice;
    const opt = (id: string, title: string, desc: string, cls = "") => canDecide
      ? html`<label class=${`opt ${cls} ${on(id) ? "on" : ""}`}>
          ${many
            ? html`<input type="checkbox" name="choice" .value=${id} .checked=${on(id)} @change=${(e: Event) => this.togglePick(id, (e.target as HTMLInputElement).checked)}>`
            : html`<input type="radio" name="choice" .value=${id} .checked=${this.choice === id} @change=${() => (this.choice = id)}>`}
          <b>${title}</b>${desc ? html`<div class="prose">${unsafeHTML(renderMarkdown(desc, this.project))}</div>` : ""}</label>`
      : html`<div class=${`opt ${cls}`}><span aria-hidden="true">•</span><b>${title}</b>${desc ? html`<div class="prose">${unsafeHTML(renderMarkdown(desc, this.project))}</div>` : ""}</div>`;
    const changing = c.status !== "proposed";
    return html`<section class="decide" aria-labelledby="decide-h">
      <h2 id="decide-h">${icon("Scale", 18)} ${t(changing ? "decide.change_title" : "decide.title")}</h2>
      ${changing ? html`<p class="muted" style="margin:0 0 8px;font-size:14px">${t("decide.change_hint")}</p>` : ""}
      <form @submit=${(e: SubmitEvent) => this.decide(e, d)}>
        <fieldset>
          <legend>${t(canDecide ? (many ? "decide.lead_many" : "decide.lead") : (many ? "decide.lead_read_many" : "decide.lead_read"))}</legend>
          ${opts.map((o) => opt(o.id ?? "", o.title, o.description ?? ""))}
          ${canDecide ? opt("none", t("decide.none"), t("decide.none_hint"), "none") : ""}
        </fieldset>
        ${canDecide ? html`
          <label class="field">${t("decide.comment")}<textarea name="comment" maxlength="4000"
            placeholder=${t(this.choice === "none" ? "decide.comment_ph_none" : many ? "decide.comment_ph_many" : "decide.comment_ph")}></textarea></label>
          <div class="row"><button type="submit" ?disabled=${!ready || this.deciding}>${icon("Check", 15)} ${t(this.choice === "none" ? "decide.submit_none" : "decide.submit")}</button>
            ${changing ? html`<button type="button" class="ghost" @click=${() => { this.changing = false; this.choice = ""; this.picks = []; }}>${t("doc.cancel")}</button>` : ""}</div>` : ""}
      </form>
    </section>`;
  }

  /** A decision accepted through its options, or a proposal accepted or rejected
   * on the page, can be decided again. */
  private changeable(d: Doc) {
    const c = d.content ?? {};
    if (d.type !== "adr") return false;
    if ((c.options ?? []).length) return c.status === "accepted" && !!c.chosen;
    const last = (c.responses ?? []).at(-1)?.choice;
    return (c.status === "accepted" && last === "accept") || (c.status === "rejected" && last === "reject");
  }

  /** Proposal without options (ADR-0108): accept it, reject it or ask for changes. */
  private proposalPanel(d: Doc) {
    const c = d.content ?? {};
    const canDecide = ["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "");
    if (d.type !== "adr" || (c.options ?? []).length || !canDecide || !(c.decision ?? "").trim()) return "";
    const changing = c.status !== "proposed";
    if (changing && !(this.changing && this.changeable(d))) return "";
    const opt = (id: string, title: string, hint: string, cls = "") => html`<label class=${`opt ${cls} ${this.choice === id ? "on" : ""}`}>
      <input type="radio" name="choice" .value=${id} .checked=${this.choice === id} @change=${() => (this.choice = id)}>
      <b>${title}</b><div class="prose">${hint}</div></label>`;
    const ph = { accept: "decide.comment_ph_accept", reject: "decide.comment_ph_reject", none: "decide.comment_ph_changes" }[this.choice as "accept"] ?? "decide.comment_ph";
    const submit = { accept: "decide.accept", reject: "decide.reject", none: "decide.submit_none" }[this.choice as "accept"] ?? "decide.submit";
    return html`<section class="decide" aria-labelledby="decide-h">
      <h2 id="decide-h">${icon("Scale", 18)} ${t(changing ? "decide.change_title" : "decide.proposal_title")}</h2>
      <form @submit=${(e: SubmitEvent) => this.decide(e, d)}>
        <fieldset>
          <legend>${t("decide.proposal_lead")}</legend>
          ${opt("accept", t("decide.accept"), t("decide.accept_hint"))}
          ${opt("reject", t("decide.reject"), t("decide.reject_hint"))}
          ${opt("none", t("decide.changes"), t("decide.changes_hint"), "none")}
        </fieldset>
        <label class="field">${t("decide.comment")}<textarea name="comment" maxlength="4000" placeholder=${t(ph as "decide.comment_ph")}></textarea></label>
        <div class="row"><button type="submit" ?disabled=${!this.choice || this.deciding}>${icon("Check", 15)} ${t(submit as "decide.submit")}</button>
          ${changing ? html`<button type="button" class="ghost" @click=${() => { this.changing = false; this.choice = ""; }}>${t("doc.cancel")}</button>` : ""}</div>
      </form>
    </section>`;
  }

  /** Opens the decide form again with the current choice ticked. */
  private startChange(d: Doc) {
    const c = d.content ?? {};
    this.changing = true;
    if (!(c.options ?? []).length) {
      this.choice = c.status === "accepted" ? "accept" : "reject";
      void this.updateComplete.then(() => this.renderRoot.querySelector("section.decide")?.scrollIntoView({ block: "start", behavior: "smooth" }));
      return;
    }
    this.choice = c.select === "many" ? "" : c.chosen;
    this.picks = c.chosenOptions?.length ? [...c.chosenOptions] : [c.chosen];
    void this.updateComplete.then(() => this.renderRoot.querySelector("section.decide")?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }

  /** Earlier answers: who chose what, or that nothing fitted, with comments. */
  private answers(d: Doc) {
    const rs: DecisionResponse[] = d.content?.responses ?? [];
    const canDecide = ["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "");
    const change = canDecide && this.changeable(d) && !this.changing;
    if (!rs.length && !change) return "";
    const proposal = !(d.content?.options ?? []).length;
    const said = (r: DecisionResponse) => r.choice === "accept" || r.choice === "reject"
      ? (r.changed ? t("decide.answer_changed", { option: t(r.choice === "accept" ? "decide.accepted" : "decide.rejected") }) : t(r.choice === "accept" ? "decide.accepted" : "decide.rejected"))
      : r.choice === "none"
        ? t(proposal ? "decide.answer_changes" : r.changed ? "decide.answer_reopened" : "decide.answer_none")
        : t(r.changed ? "decide.answer_changed" : "decide.answer_chose", { option: r.option ?? r.choice });
    return html`<section><h2 class="row" style="justify-content:space-between">${t("decide.answers")}
        ${change ? html`<button class="ghost" @click=${() => this.startChange(d)}>${icon("Pencil", 14)} ${t("decide.change")}</button>` : ""}</h2><ul class="answers">
      ${rs.map((r) => html`<li class=${r.choice === "none" || r.choice === "reject" ? "none" : "chosen"}>
        <span>${said(r)}</span>
        ${r.comment ? html`<span>${r.comment}</span>` : ""}
        <span class="who">${r.by} · ${formatDate(r.at)}</span></li>`)}
    </ul></section>`;
  }

  private favoriteButtons(d: Doc) {
    const favs = favorites.get();
    const mine = favs.some((f) => f.documentId === d.id && f.personal);
    const pinned = favs.some((f) => f.documentId === d.id && !f.personal);
    const canEdit = ["editor", "owner"].includes(currentProject.get()?.role ?? "");
    return html`
      <button class="ghost icon" aria-pressed=${mine ? "true" : "false"} title=${t(mine ? "fav.remove_me" : "fav.add_me")} aria-label=${t(mine ? "fav.remove_me" : "fav.add_me")}
        @click=${() => this.toggleFavorite(true, !mine)}>${icon("Star", 15)}</button>
      ${canEdit ? html`<button class="ghost icon" aria-pressed=${pinned ? "true" : "false"} title=${t(pinned ? "fav.remove_project" : "fav.add_project")} aria-label=${t(pinned ? "fav.remove_project" : "fav.add_project")}
        @click=${() => this.toggleFavorite(false, !pinned)}>${icon("Pin", 15)}</button>` : ""}`;
  }

  /** The page's own text (a markdown page in its main language, no open draft) can be changed here. */
  private colorChips(): HTMLElement[] | undefined {
    const d = this.doc;
    if (!d || d.type !== "markdown" || this.kiosk || this.draft || d.translation) return undefined;
    if (!["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "")) return undefined;
    return [...this.renderRoot.querySelectorAll<HTMLElement>(".prose.page-md .color-code")];
  }

  private onColorMenu = (e: MouseEvent) => {
    const chip = e.composedPath().find((n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains("color-code"));
    const n = chip ? this.colorChips()?.indexOf(chip) ?? -1 : -1;
    if (!chip || n < 0) return; // the browser's own menu
    e.preventDefault();
    this.colorMenu = { x: e.clientX, y: e.clientY, n, opener: chip };
    void this.updateComplete.then(() => {
      this.renderRoot.querySelector<HTMLElement>(".color-menu button")?.focus();
      setTimeout(() => window.addEventListener("pointerdown", this.closeColorMenu, { once: true }));
    });
  };

  private closeColorMenu = (e?: Event) => {
    if (e && e.composedPath().some((n) => n instanceof HTMLElement && n.classList.contains("color-menu"))) {
      window.addEventListener("pointerdown", this.closeColorMenu, { once: true });
      return;
    }
    this.colorMenu = undefined;
  };

  /** Whether people tick off task list items here: editors, on the published
   * main-language text (not a draft, translation or wall display). */
  private canTick(d: Doc): boolean {
    return d.type === "markdown" && !this.kiosk && !this.draft && !d.translation && ["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "");
  }

  /** The page's own task boxes (not those of included pages or steps). */
  private taskBoxes(): HTMLInputElement[] {
    return [...this.renderRoot.querySelectorAll<HTMLInputElement>(".page-md input[type=checkbox][data-task]")]
      .filter((b) => !b.closest("phx-include, phx-steps"));
  }

  /** Task boxes become clickable when every box matches a marker in the text. */
  private enableTasks() {
    const d = this.doc;
    const boxes = this.taskBoxes();
    if (!d || !boxes.length || !this.canTick(d)) return;
    const md = String(d.content?.markdown ?? "");
    const n = taskCount(md);
    if (toggleTask(md, 0, false, n) === null) return;
    for (const b of boxes) {
      b.disabled = false;
      b.title = t("doc.task_toggle");
    }
  }

  /** A task box was ticked or unticked: saved as a new version of the page. */
  private onTask = async (e: Event) => {
    const box = e.target as HTMLInputElement;
    const d = this.doc;
    if (!(box instanceof HTMLInputElement) || box.dataset.task === undefined || !d || !this.canTick(d)) return;
    const md = String(d.content?.markdown ?? "");
    const next = toggleTask(md, Number(box.dataset.task), box.checked, taskCount(md));
    if (next === null) {
      box.checked = !box.checked;
      toast(t("doc.task_failed"), "error");
      return;
    }
    for (const b of this.taskBoxes()) b.disabled = true;
    try {
      await api("PATCH", `/projects/${this.project}/documents/${d.id}`, { markdown: next, expectVersion: d.version });
      await this.reload();
    } catch (err) {
      box.checked = !box.checked;
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
      await this.reload();
    } finally {
      this.enableTasks();
    }
  };

  /** "Not a colour": the page's Markdown keeps the text but no longer shows this chip. */
  private async notAColor() {
    const m = this.colorMenu;
    const d = this.doc;
    this.colorMenu = undefined;
    if (!m || !d) return;
    const md = withoutColorChip(String(d.content?.markdown ?? ""), d.title, m.n);
    if (md === undefined) {
      toast(t("color.not_found"), "error");
      return;
    }
    try {
      await api("PATCH", `/projects/${this.project}/documents/${d.id}`, { markdown: md, expectVersion: d.version });
      toast(t("color.removed"), "ok");
      await this.reload();
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  private colorMenuView() {
    const m = this.colorMenu;
    if (!m) return "";
    const x = Math.min(m.x, innerWidth - 220), y = Math.min(m.y, innerHeight - 60);
    return html`<div class="color-menu" role="menu" style=${`left:${x}px;top:${y}px`}
      @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); this.colorMenu = undefined; m.opener.focus?.(); } }}>
      <button role="menuitem" @click=${() => this.notAColor()}>${icon("Eraser", 15)} ${t("color.not_color")}</button>
    </div>`;
  }

  render() {
    if (this.error) return html`<p class="error">${this.error}</p>`;
    const d = this.doc;
    if (!d) return html`<p class="muted">${t("app.loading")}</p>`;
    const c = d.content ?? {};
    // The role for this page can differ from the project role (restricted or shared pages).
    const canEdit = ["editor", "owner"].includes(d.role ?? currentProject.get()?.role ?? "");
    const wide = wideReading.get();
    const visitor = currentProject.get()?.role === "visitor";
    const sec = this.sections?.doc === d.id ? this.sections : undefined;
    if (this.kiosk && d.type === "whiteboard") return this.body(d); // the board names itself
    if (this.kiosk) return html`<article class="enter wide kiosk"><header><div><h1>${d.title}</h1></div></header>${this.body(d)}${this.zoomDialog()}</article>`;
    // Boards need the room of the whole page.
    return html`<article class=${wide || fullWidth(d) ? "enter wide" : "enter"} @click=${this.onClick}
      @mouseover=${this.onHover} @mouseout=${this.hideGutter} @comments-changed=${this.onComments} @show-block=${this.showBlock}
      @contextmenu=${this.onColorMenu}>
      ${d.type === "link" || d.type === "whiteboard" || d.type === "app" || d.type === "variants" ? "" : html`<div class="cbtns" role="group" aria-label=${t("comment.block")}>
        ${sec?.comments === false ? "" : html`<button class="ghost" title=${t("comment.on_block")} aria-label=${t("comment.on_block")} @click=${this.commentBlock}>${icon("MessageSquarePlus", 15)}</button>
        <button class="ghost count" style="display:none" title=${t("comment.show_threads")} @click=${this.showThread}>${icon("MessageSquare", 13)}<span></span></button>`}
        <button class="ghost copy" style="display:none" title=${t("code.copy")} aria-label=${t("code.copy")} @click=${this.copyCode}>${icon("Copy", 15)}</button>
        <button class="ghost img" style="display:none" title=${t("imgexp.button")} aria-label=${t("imgexp.button")} @click=${this.exportBlock}>${icon("ImageDown", 15)}</button>
        <button class="ghost full" style="display:none" title=${t("zoom.fullscreen")} aria-label=${t("zoom.fullscreen")} @click=${() => this.hovered && this.openBlock(this.hovered)}>${icon("Maximize", 15)}</button>
      </div>`}
      ${this.queueBar(d)}
      <header>
        <div>
          <h1>${d.title}</h1>
          <div class="meta">
            ${d.number ? html`<span class="chip ref">${adrRef(d.number)}</span>` : ""}
            ${d.extRef ? html`<span class="chip ref" title=${t("doc.ext_ref_hint")}>${d.extRef}</span>` : ""}
            <span class="chip">${docTypeLabel(d.type, (k) => t(k as any))}</span>
            ${d.type === "adr" ? html`<span class="chip status-${c.status}">${t(`adr.status.${c.status}` as any)}</span>${c.date ? html`<span class="chip">${c.date}</span>` : ""}` : ""}
            <span class="chip">${t("doc.version", { version: d.version })}</span>
            <span class="chip">${t("doc.updated", { date: formatDate(d.updatedAt) })}</span>
            ${d.restricted ? html`<span class="chip" title=${t("share.restrict_hint")}>${icon("Lock", 11)} ${t("share.restricted")}</span>` : ""}
          </div>
        </div>
        <div class="row">
          ${this.favoriteButtons(d)}
          ${fullWidth(d) ? "" : html`<button class="ghost icon" aria-pressed=${wide ? "true" : "false"} title=${t(wide ? "doc.narrow" : "doc.wide")} aria-label=${t(wide ? "doc.narrow" : "doc.wide")}
            @click=${() => setWideReading(!wide)}>${icon(wide ? "Minimize2" : "Maximize2", 15)}</button>`}
          ${visitor ? "" : html`<a class="btn ghost" href="/p/${this.project}/d/${d.id}/history">${icon("History", 14)} ${t("doc.history")}</a>`}
          ${pluginDocActions.get().map((pa) => html`<a class="btn ghost icon" href="/x/${this.project}/${pa.screen}/${d.slug}" target="_blank" rel="noopener" title=${uiLabel(pa)} aria-label=${uiLabel(pa)}>${icon((pa.icon || "puzzle").split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(""), 15)}</a>`)}
          ${["markdown", "adr", "link"].includes(d.type) ? html`<a class="btn ghost icon" href="/p/${this.project}/replace?doc=${encodeURIComponent(d.id)}" title=${t("replace.in_page")} aria-label=${t("replace.in_page")}>${icon("TextSearch", 15)}</a>` : ""}
          <a class="btn ghost icon" href="/print/${this.project}?doc=${encodeURIComponent(d.id)}" target="_blank" rel="noopener" title=${t("print.page")} aria-label=${t("print.page")}>${icon("FileDown", 15)}</a>
          ${canEdit ? html`<button class="ghost icon" title=${t("rules.title")} aria-label=${t("rules.title")} @click=${() => this.renderRoot.querySelector<PhxPageSettings>("phx-page-settings")!.open()}>${icon("Settings2", 15)}</button>
          <button class="ghost" @click=${() => this.renderRoot.querySelector<PhxDocShare>("phx-doc-share")!.open()}>${icon("Share2", 14)} ${t("share.button")}</button>
          ${this.translateButton(d)}
          ${(d.type === "app" || d.type === "whiteboard") && !this.kiosk ? html`<button class="ghost" title=${t("variants.add_help")} @click=${() => this.addVariant(d)}>${icon("CopyPlus", 14)} ${t("variants.add")}</button>` : ""}
          ${(this.draft && !pluginDocType(d.type)) || d.type === "variants" ? "" : html`<a class="btn ghost" href="/p/${this.project}/d/${d.id}/edit">${icon("Pencil", 14)} ${t("doc.edit")}</a>`}
          ${this.confirming
            ? html`<span class="muted">${t("doc.delete_confirm")}</span><button class="danger" @click=${this.deleteDoc}>${t("doc.delete")}</button><button class="ghost" @click=${() => (this.confirming = false)}>${t("doc.cancel")}</button>`
            : html`<button class="danger" @click=${() => (this.confirming = true)}>${icon("Trash2", 14)} ${t("doc.delete")}</button>`}` : ""}
        </div>
      </header>
      ${d.type === "adr" && c.status === "superseded" && c.supersededBy
        ? html`<p class="notice" role="note">${t("adr.superseded_notice")} ${t("adr.superseded_by")}: ${this.decisionLink(c.supersededBy)}</p>` : ""}
      ${d.type === "adr" && c.status === "partially_superseded" && c.partlySupersededBy?.length
        ? html`<p class="notice" role="note">${t("adr.partly_notice")} ${t("adr.partly_by")}: ${(c.partlySupersededBy as string[]).map((sl, i) => html`${i ? ", " : ""}${this.decisionLink(sl)}`)}</p>` : ""}
      ${this.languageNotes(d)}
      ${this.draftNotice(d)}
      <phx-page-rules .project=${this.project} .doc=${d.id} .version=${d.version} ?canEdit=${canEdit}></phx-page-rules>
      ${this.body(d)}
      ${canEdit ? html`<phx-page-settings .project=${this.project} .doc=${d.id} .version=${d.version} .pageTitle=${d.title} .type=${d.type}></phx-page-settings>` : html`
        <phx-page-rules mode="settings" .project=${this.project} .doc=${d.id} .version=${d.version}></phx-page-rules>
        ${d.type === "markdown" ? html`<phx-page-skill .project=${this.project} .doc=${d.id} .pageTitle=${d.title}></phx-page-skill>` : ""}`}
      ${canEdit ? html`<phx-doc-share .project=${currentProject.get()} .doc=${d} @changed=${() => this.reload()}></phx-doc-share>` : ""}
      ${d.type !== "board" ? html`<phx-doc-tasks .project=${this.project} .document=${d.id}></phx-doc-tasks>` : ""}
      ${d.type !== "link" && !visitor && sec?.comments ? html`<phx-comments .project=${this.project} .document=${d.id}></phx-comments>` : ""}
      ${d.type !== "link" && sec?.attachments ? html`<phx-attachments style="margin-top:28px" .project=${this.project} .document=${d.id} .editable=${canEdit}></phx-attachments>` : ""}
      ${this.zoomDialog()}${this.colorMenuView()}
      <phx-image-export></phx-image-export>
    </article>`;
  }
}
customElements.define("phx-doc-view", PhxDocView);
