import { Routes } from "@lit-labs/router";
import { pluginDocType } from "../plugin-docs";
import { LIST_KINDS, onProjectChange, stopWatching, watchProject } from "../project-live";
import { loadProjectPlugins } from "../plugin-host";
import { LitElement, css, html } from "lit";
import { ApiError, api, hasFeature, type Doc, type ProjectFeature, type DraftInfo, type Favorite, type Project } from "../api";
import { applyProjectColor } from "../color";
import { t } from "../i18n";
import { icon, lucideName } from "../icon";
import { chatTab, contentLocale, currentProject, docsVersion, favorites, focusMode, navigate, projectFolders } from "../state";
import { toast } from "./toasts";
import { languageName, preferredLocale } from "../languages";
import { comboFor, comboLabel, onShortcut } from "../shortcuts";
import { base } from "./shared";
import "./import-dialog";
import type { PhxImportDialog } from "./import-dialog";
import "./folder-perms";
import type { PhxFolderPerms } from "./folder-perms";
import "./topology-view";
import "./locations";
import "./entity-table";
import "./plugin-ui";
import { pluginTabs, uiLabel } from "../plugin-host";

/** Lucide names of plugins ("monitor-play") as the app's icon names ("MonitorPlay"). */
const pascalIcon = (n: string) => n.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
import "./calendar";
import "./ipam";
import "./doc-view";
import "./doc-form";
import "./decisions";
import "./history";
import "./translate";
import "./trash";
import "./project-history";
import "./find-replace";
import "./health";
import "./feedback";
import "./entity-view";
import "./entity-form";
import "./knowledge";
import type { KnowledgeView } from "./knowledge";
import "./project-files";
import "./suggestions";
import "./monitoring";
import "./insights";
import "./project-settings";
import "./create-dialog";
import "./ai-chat";
import type { PhxCreateDialog } from "./create-dialog";
import { Watched } from "../watched";

const typeIcon: Record<Doc["type"], string> = { markdown: "FileText", adr: "Scale", link: "ExternalLink", board: "SquareKanban", floorplan: "LandPlot", whiteboard: "Presentation", app: "AppWindow", calendar: "CalendarDays", variants: "Layers" };
/** Icon of a document type; plugin types bring their own (ADR-0087). */
const docIcon = (type: string) => typeIcon[type] ?? lucideName(pluginDocType(type)?.icon ?? "puzzle");

/** Project layout: sidebar with documents by category + nested routes. */
/** Key of the list of pages without a folder in the sidebar order. */
const ROOT_DOCS = "\u0000pages";

/** A page or a folder in the sidebar's mixed order. */
type SideItem = { kind: "doc" | "folder"; path: string; pos: number; doc?: Doc; node?: any };

export class PhxProject extends Watched(LitElement) {
  static properties = { slug: {}, root: {}, docs: { state: true }, sideDrop: { state: true }, drafts: { state: true }, collapsed: { state: true }, newOpen: { state: true }, toolsOpen: { state: true }, counts: { state: true }, error: { state: true }, menuOpen: { state: true }, dropTarget: { state: true }, ctx: { state: true }, sideWidth: { state: true }, sideHidden: { type: Boolean, reflect: true, attribute: "sidehidden" },
    aiChat: { state: true }, chatOpen: { type: Boolean, reflect: true, attribute: "chatopen" } };
  static styles = [base, css`
    :host { display: grid; grid-template-columns: var(--side-w, 260px) minmax(0, 1fr); min-height: calc(100vh - var(--header-h)); }
    /* Collapsed sidebar (desktop): the page uses the full width; a small
       button at the left edge brings the sidebar back. */
    :host([sidehidden]) { grid-template-columns: minmax(0, 1fr); }
    /* AI chat (ADR-0066): a third column on the right. */
    :host([chatopen]) { grid-template-columns: var(--side-w, 260px) minmax(0, 1fr) var(--chat-w, 380px); }
    :host([chatopen][sidehidden]) { grid-template-columns: minmax(0, 1fr) var(--chat-w, 380px); }
    phx-ai-chat { position: sticky; top: var(--header-h); height: calc(100vh - var(--header-h)); }
    .mbar .chatbtn { margin-left: auto; }
    /* Tab at the right screen edge that opens the AI chat (switchable in
       Settings → Appearance). It peeks out a little and slides in on hover. */
    .chattab { position: fixed; right: 0; top: 50%; z-index: 6; display: flex; flex-direction: column; align-items: center; gap: 8px;
      padding: 12px 7px; border: 1px solid var(--line); border-right: 0; border-radius: calc(var(--radius) * 1.25) 0 0 calc(var(--radius) * 1.25); background: var(--surface); color: var(--muted);
      font: 600 12.5px var(--font-body); cursor: pointer; box-shadow: -4px 0 14px color-mix(in srgb, var(--shade) 6%, transparent);
      transform: translate(3px, -50%); transition: transform var(--dur-fast) var(--ease-out), color var(--dur-fast) ease, border-color var(--dur-fast) ease; }
    .chattab span { writing-mode: vertical-rl; letter-spacing: .02em; }
    .chattab:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    @media (hover: hover) and (pointer: fine) { .chattab:hover { transform: translate(0, -50%); color: var(--accent); border-color: var(--accent); } }
    @media (prefers-reduced-motion: reduce) { .chattab { transition: color var(--dur-fast) ease, border-color var(--dur-fast) ease; } }
    :host([focus]) .chattab, :host([insettings]) .chattab { display: none; }
    :host([sidehidden]) aside { display: none; }
    .reopen { display: none; }
    :host([sidehidden]) .reopen { display: grid; place-items: center; position: fixed; left: 0; top: calc(var(--header-h) + 12px); z-index: 6;
      width: 26px; height: 34px; padding: 0; border: 1px solid var(--line); border-left: 0; border-radius: 0 var(--radius) var(--radius) 0; background: var(--surface); color: var(--muted); cursor: pointer; }
    @media (hover: hover) and (pointer: fine) { :host([sidehidden]) .reopen:hover { color: var(--fg); border-color: var(--muted); } }
    /* Drag the right edge to resize; arrow keys work on the focused edge. */
    .resize { position: absolute; top: 0; right: -4px; width: 8px; height: 100%; cursor: col-resize; z-index: 2; touch-action: none; }
    .resize::after { content: ""; position: absolute; top: 0; bottom: 0; left: 3px; width: 2px; background: transparent; transition: background-color var(--dur-fast) ease; }
    .resize:focus-visible { outline: none; }
    /* While a drag would hide the sidebar on release. */
    aside.closing > :not(.resize) { opacity: .35; transition: opacity var(--dur-fast) ease; }
    .resize:focus-visible::after, .resize.dragging::after { background: var(--accent); }
    @media (hover: hover) and (pointer: fine) { .resize:hover::after { background: var(--line); } }
    .collapse { all: unset; display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: calc(var(--radius) * 0.75); color: var(--muted); font-size: 14px; cursor: pointer; }
    .collapse:focus-visible { outline: 2px solid var(--accent); }
    @media (hover: hover) and (pointer: fine) { .collapse:hover { background: var(--surface2); color: var(--fg); } }
    .collapse kbd { margin-left: auto; font: 11px var(--font-mono); opacity: .7; }
    :host([focus]) { grid-template-columns: minmax(0, 1fr); }
    :host([focus]) aside, :host([focus]) .mbar { display: none; }
    /* The sidebar stays in place; only its page tree scrolls, the actions stay visible. */
    aside { border-right: 1px solid var(--line); display: flex; flex-direction: column; background: var(--sidebar-bg, var(--bg));
      position: sticky; top: var(--header-h); height: calc(100dvh - var(--header-h));
      /* A sticky element is its own stacking context: lift it, so its context
         menu stays above positioned content of the page (whiteboard, plan). */
      z-index: 4; }
    .scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 10px; display: flex; flex-direction: column; gap: 14px; scrollbar-width: thin; }
    .lbl { display: flex; align-items: center; gap: 4px; }
    .empty-folder { display: block; padding: 3px 10px 3px 26px; color: var(--muted); font-size: 13px; font-style: italic; }
    .lbl .fold { all: unset; display: flex; align-items: center; gap: 4px; cursor: pointer; flex: 1; min-width: 0; border-radius: calc(var(--radius) * 0.5); }
    .lbl .fold:focus-visible { outline: 2px solid var(--accent); }
    .lbl .fold .ico:first-child { transition: transform var(--dur-fast) var(--ease-out); flex: none; }
    .lbl .fold[aria-expanded="false"] .ico:first-child { transform: rotate(-90deg); }
    .lbl .add { all: unset; display: grid; place-items: center; width: 20px; height: 20px; border-radius: calc(var(--radius) * 0.625); color: var(--muted); cursor: pointer; opacity: 0; }
    .lbl .add:focus-visible { opacity: 1; outline: 2px solid var(--accent); }
    @media (hover: hover) and (pointer: fine) { .grp:hover > .lbl .add { opacity: 1; } .lbl .add:hover { background: var(--surface2); color: var(--fg); } }
    @media (hover: none) { .lbl .add { opacity: 1; } }
    /* Folders (every level): the label stays in line with its sibling pages,
       its content moves in under a guide line that starts below the chevron,
       so a page inside the folder is clearly deeper than the folder itself. */
    .sub > .grp { margin-left: 14px; padding-left: 6px; border-left: 1px solid var(--line); }
    /* Folders are rows with a folder icon in the type of the pages, on every
       level; only Favorites and Uncategorized stay small section headings. */
    .lbl .fold .ico + .ico { flex: none; }
    .sub > .lbl { font-size: 14px; letter-spacing: normal; text-transform: none; font-weight: 500; padding: 5px 8px; border-radius: calc(var(--radius) * 0.75); }
    .sub > .lbl .fold { gap: 6px; }
    @media (hover: hover) and (pointer: fine) { .sub > .lbl:hover { background: var(--surface2); color: var(--fg); } }
    .sub .empty-folder { padding-left: 8px; }
    .grp { display: flex; flex-direction: column; gap: 1px; }
    .lbl { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); font-weight: 600; padding: 0 8px 4px; }
    aside a { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: calc(var(--radius) * 0.75); color: var(--muted); text-decoration: none; font-size: 14px;
      transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease; }
    aside a.on { background: var(--accent-soft); color: var(--fg); }
    @media (hover: hover) and (pointer: fine) { aside a:hover { background: var(--surface2); color: var(--fg); } }
    aside a .ext { margin-left: auto; opacity: .7; }
    aside a .num { margin-left: auto; font-family: var(--font-mono); font-size: 11px; opacity: .8; }
    /* Favorites: a slightly highlighted group at the top. */
    .grp.favs { background: color-mix(in srgb, var(--accent-soft) 45%, transparent); border-radius: var(--radius); padding: 6px 0 4px; }
    aside a .mark { margin-left: auto; opacity: .6; }
    aside a[draggable="true"] { cursor: grab; }
    aside a.drop { box-shadow: inset 0 2px 0 var(--accent); }
    aside .drop-before { box-shadow: inset 0 2px 0 var(--accent); }
    aside .drop-after { box-shadow: inset 0 -2px 0 var(--accent); }
    aside .drop-into { background: color-mix(in srgb, var(--accent) 14%, transparent); border-radius: calc(var(--radius) * 0.75); }
    /* One tool row (ADR-0076): New, then icon buttons and the ⋯ menu. */
    .tools { display: flex; align-items: center; gap: 4px; padding: 8px 10px 10px; border-top: 1px solid var(--line); background: var(--surface); }
    .tools .new { position: relative; flex: 1; min-width: 0; }
    .tools .new > button { width: 100%; justify-content: flex-start; }
    .irow { display: flex; align-items: center; gap: 2px; margin-left: auto; }
    .ib { all: unset; position: relative; display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--radius); color: var(--muted); cursor: pointer; box-sizing: border-box; }
    .ib:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .ib.on, .ib[aria-pressed="true"] { background: var(--accent-soft); color: var(--fg); }
    @media (hover: hover) and (pointer: fine) { .ib:hover:not(.on):not([aria-pressed="true"]) { background: var(--surface2); color: var(--fg); } }
    .ib .badge { position: absolute; top: 1px; right: 0; min-width: 15px; height: 15px; padding: 0 4px; border-radius: 999px; background: var(--accent); color: var(--on-color);
      font: 600 10px/15px var(--font-mono); text-align: center; box-sizing: border-box; }
    .tools .more { position: relative; }
    .tools .menu.right { left: auto; right: 0; min-width: 230px; transform-origin: bottom right; }
    .tools .menu a, .tools .menu .collapse { display: flex; align-items: center; gap: 8px; }
    .tools .menu kbd { margin-left: auto; font: 11px var(--font-mono); opacity: .7; }
    aside a .num.bad { color: var(--bad); font-weight: 600; opacity: 1; }
    .tools .menu { position: absolute; bottom: calc(100% + 4px); left: 0; right: 0; z-index: 10; display: flex; flex-direction: column; gap: 1px; padding: 4px;
      background: var(--bg); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); box-shadow: 0 8px 24px color-mix(in srgb, var(--shade) 12%, transparent);
      transform-origin: bottom left; transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
      @starting-style { opacity: 0; transform: scale(.97); } }
    .ctx { position: fixed; z-index: 50; min-width: 220px; max-width: 280px; display: flex; flex-direction: column; gap: 1px; padding: 4px;
      background: var(--bg); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.25); box-shadow: 0 8px 24px color-mix(in srgb, var(--shade) 14%, transparent);
      transform-origin: top left; transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
      @starting-style { opacity: 0; transform: scale(.97); } }
    .ctx button { justify-content: flex-start; gap: 8px; background: none; border: 0; color: var(--fg); font-weight: 400; padding: 6px 8px; border-radius: calc(var(--radius) * 0.75); text-align: left; }
    .ctx button:hover, .ctx button:focus-visible { background: var(--surface2); outline: none; }
    .ctx button.danger { color: var(--bad); }
    .ctx hr { border: 0; border-top: 1px solid var(--line); margin: 3px 4px; }
    @media (prefers-reduced-motion: reduce) { .ctx { transition: opacity var(--dur-fast) ease; @starting-style { transform: none; } } }
    main { padding: 24px 32px 60px; min-width: 0; }
    .mbar, .scrim { display: none; }

    /* Phones and small tablets: the sidebar becomes a drawer from the left. */
    @media (max-width: 800px) {
      :host, :host([sidehidden]) { grid-template-columns: 1fr; align-content: start; }
      :host([sidehidden]) aside { display: flex; }
      .resize, .collapse, :host([sidehidden]) .reopen, .chattab { display: none; }
      .ib { width: 40px; height: 40px; }
      main { padding: 18px 16px 48px; }
      :host([chatopen]), :host([chatopen][sidehidden]) { grid-template-columns: 1fr; }
      phx-ai-chat { position: fixed; inset: 0; z-index: 40; height: 100dvh; border-left: 0; }
      .mbar { display: flex; align-items: center; gap: 10px; position: sticky; top: var(--header-h); z-index: 5;
        padding: 8px 12px; background: var(--bg); border-bottom: 1px solid var(--line); }
      .mbar button { padding: 6px 10px; }
      .mbar .where { color: var(--muted); font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      aside { position: fixed; inset: 0 auto 0 0; z-index: 30; width: min(300px, 86vw); height: 100dvh; top: 0;
        border-right: 1px solid var(--line); box-shadow: 0 0 40px color-mix(in srgb, var(--shade) 18%, transparent);
        transform: translateX(-100%); visibility: hidden;
        transition: transform var(--dur-drawer) var(--ease-drawer), visibility 0s linear var(--dur-drawer); }
      aside.open { transform: none; visibility: visible; transition: transform var(--dur-drawer) var(--ease-drawer), visibility 0s; }
      .scrim { display: block; position: fixed; inset: 0; z-index: 25; background: color-mix(in srgb, var(--shade) 35%, transparent); opacity: 0; pointer-events: none;
        transition: opacity var(--dur-drawer) var(--ease-out); }
      .scrim.open { opacity: 1; pointer-events: auto; }
    }
    @media (max-width: 800px) and (prefers-reduced-motion: reduce) {
      aside { transform: none; opacity: 0; transition: opacity var(--dur) ease, visibility 0s linear var(--dur); }
      aside.open { opacity: 1; transition: opacity var(--dur) ease, visibility 0s; }
    }
      /* Project settings bring their own rail (ADR-0070): no sidebar. */
    :host([insettings]) { grid-template-columns: minmax(0, 1fr); }
    :host([insettings][chatopen]) { grid-template-columns: minmax(0, 1fr) var(--chat-w, 380px); }
    :host([insettings]) aside, :host([insettings]) .mbar, :host([insettings]) .reopen, :host([insettings]) .scrim { display: none !important; }
    :host([insettings]) main { padding: 0; }
    @media (max-width: 800px) { :host([insettings][chatopen]) { grid-template-columns: 1fr; } }
  `];
  slug = "";
  /** True on /p/:project itself: show the overview. */
  root = false;
  docs: Doc[] = [];
  /** Pages with an open draft (editors only). */
  drafts = new Set<string>();
  /** Collapsed category paths (remembered per browser and project). */
  collapsed = new Set<string>();
  newOpen = false;
  /** The ⋯ menu of the tool row (ADR-0076). */
  toolsOpen = false;
  /** Badges: failing checks, documentation gaps, pending suggestions. */
  counts = { failing: 0, gaps: 0, pending: 0, portals: 0, newTopics: 0 };

  /** Loads the badge numbers of the sidebar (in the background). */
  private async loadCounts() {
    const slug = this.slug;
    const [checks, gaps, sugs, fb] = await Promise.all([
      api<{ lastStatus?: string; enabled?: boolean }[]>("GET", `/projects/${slug}/checks`).catch(() => []),
      api<{ gaps: unknown[] }>("GET", `/projects/${slug}/gaps`).catch(() => ({ gaps: [] })),
      api<unknown[]>("GET", `/projects/${slug}/suggestions?status=pending`).catch(() => []),
      api<{ portals: { id: string; settings: { defaultState: string } }[]; topics: { portalId: string; state: string }[] }>("GET", `/projects/${slug}/feedback/topics`).catch(() => ({ portals: [], topics: [] })),
    ]);
    if (slug !== this.slug) return;
    const fresh = (fb?.topics ?? []).filter((x) => fb.portals.find((p) => p.id === x.portalId)?.settings.defaultState === x.state).length;
    this.counts = { failing: (checks ?? []).filter((c) => c.enabled !== false && c.lastStatus === "fail").length, gaps: gaps?.gaps?.length ?? 0, pending: (sugs ?? []).length,
      portals: fb?.portals?.length ?? 0, newTopics: fresh };
  }

  /** Old addresses of the health area's tabs. */
  private healthAt(tab: string) {
    history.replaceState(history.state, "", `/p/${this.slug}/health?tab=${tab}`);
    return this.gated("health", html`<phx-health .project=${this.slug}></phx-health>`);
  }
  error = "";
  /** Drawer state on small screens; ignored on wide screens. */
  menuOpen = false;
  /** Sidebar width in px (desktop), remembered per browser. */
  sideWidth = readSide("phx.sidebar.width", 260);
  sideHidden = readSide("phx.sidebar.hidden", 0) === 1;
  private unshortcut?: () => void;
  /** Favorite being dragged and the one it hovers. */
  private dragging?: Favorite;
  /** Open context menu of a page or folder in the sidebar. */
  ctx: { x: number; y: number; doc?: Doc; folder?: string; opener?: HTMLElement } | null = null;
  dropTarget = "";
  /** Sidebar tree: the item being dragged and where it would land. */
  private sideDrag?: SideItem;
  sideDrop = "";
  /** Mixed order of each folder as last rendered (path -> items). */
  private sideOrder = new Map<string, SideItem[]>();
  private loadedFor = "";
  private loadedVersion = -1;
  private loadedLang = "";

  private routes = new Routes(this, [
    { path: "d/:doc/edit", render: ({ doc }) => html`<phx-doc-form .project=${this.slug} .docSlug=${doc!}></phx-doc-form>` },
    { path: "d/:doc/app-edit", render: ({ doc }) => { void import("./apps"); return html`<phx-app-editor .project=${this.slug} .docSlug=${doc!}></phx-app-editor>`; } },
    { path: "d/:doc/translate/:lang", render: ({ doc, lang }) => html`<phx-translate .project=${this.slug} .docSlug=${doc!} .lang=${lang!}></phx-translate>` },
    { path: "d/:doc/history", render: ({ doc }) => html`<phx-history .project=${this.slug} .docSlug=${doc!}></phx-history>` },
    { path: "trash", render: () => html`<phx-trash .project=${this.slug}></phx-trash>` },
    { path: "history", render: () => html`<phx-project-history .project=${this.slug}></phx-project-history>` },
    { path: "replace", render: () => html`<phx-find-replace .project=${this.slug}></phx-find-replace>` },
    { path: "apps", render: () => { void import("./app-extras"); return html`<phx-app-gallery .project=${this.slug}></phx-app-gallery>`; } },
    { path: "runs/:run", render: ({ run }) => { void import("./runs"); return html`<phx-run-view .project=${this.slug} .runId=${run!}></phx-run-view>`; } },
    { path: "d/:doc", render: ({ doc }) => html`<phx-doc-view .project=${this.slug} .docSlug=${doc!}></phx-doc-view>` },
    { path: "new/:type", render: ({ type }) => html`<phx-doc-form .project=${this.slug} .type=${type!}></phx-doc-form>` },
    { path: "e/:entity/edit", render: ({ entity }) => html`<phx-entity-form .project=${this.slug} .entity=${entity!}></phx-entity-form>` },
    { path: "new-entity", render: () => html`<phx-entity-form .project=${this.slug}></phx-entity-form>` },
    // The data model moved to the project settings and the table into the knowledge graph area (ADR-0056).
    { path: "model", render: () => this.redirect("settings/model") },
    { path: "table", render: () => this.redirect("graph") },
    { path: "files", render: () => this.gated("files", html`<phx-project-files .project=${this.slug}></phx-project-files>`) },
    { path: "graph", render: () => this.knowledge("entries") },
    { path: "graph/map", render: () => this.knowledge("map") },
    { path: "import", render: () => html`<phx-import-dialog inline .project=${this.slug}></phx-import-dialog>` },
    { path: "topology", render: () => this.knowledge("topology") },
    { path: "ipam", render: () => this.knowledge("ipam") },
    // The household tab moved into the plugin com.phoedox.household (ADR-0087).
    { path: "household", render: () => this.redirect("t/household") },
    { path: "t/:tab", render: ({ tab }) => html`<phx-plugin-tab .project=${this.slug} .tab=${tab!}></phx-plugin-tab>` },
    { path: "calendar", render: () => this.gated("calendar", html`<div class="enter wide" style="padding:24px 28px 60px"><h1 style="margin-bottom:14px">${t("cal.title")}</h1><phx-calendar filters .project=${this.slug}></phx-calendar></div>`) },
    { path: "locations", render: () => this.knowledge("locations") },
    { path: "discovered", render: () => this.knowledge("discovered") },
    { path: "e/:entity", render: ({ entity }) => html`<phx-entity-view .project=${this.slug} .entity=${entity!}></phx-entity-view>` },
    { path: "decisions", render: () => this.gated("decisions", html`<phx-decisions .project=${this.slug}></phx-decisions>`) },
    { path: "suggestions", render: () => html`<phx-suggestions .project=${this.slug}></phx-suggestions>` },
    { path: "health", render: () => this.gated("health", html`<phx-health .project=${this.slug}></phx-health>`) },
    { path: "feedback", render: () => html`<phx-feedback .project=${this.slug}></phx-feedback>` },
    { path: "insights", render: () => this.healthAt("insights") },
    { path: "monitoring", render: () => this.healthAt("checks") },
    // Project settings: pages with their own rail instead of the sidebar (ADR-0070).
    { path: "settings", render: () => html`<phx-project-settings .project=${this.slug} section=""></phx-project-settings>` },
    { path: "settings/:section", render: ({ section }) => html`<phx-project-settings .project=${this.slug} .section=${section!}></phx-project-settings>` },
  ], { fallback: { render: () => this.overview() } });

  async willUpdate(changed: Map<string, unknown>) {
    if (this.root && (changed.has("root") || changed.has("slug"))) await this.routes.goto("");
    const v = docsVersion.get();
    const lang = contentLocale.get();
    if (this.slug && this.slug === this.loadedFor && v === this.loadedVersion && lang !== this.loadedLang) {
      // Another content language: only the titles in the sidebar change.
      this.loadedLang = lang;
      const p = currentProject.get();
      this.docs = (await api<Doc[]>("GET", `/projects/${this.slug}/documents${p?.mainLocale && lang ? `?lang=${lang}` : ""}`).catch(() => this.docs)) ?? this.docs;
    }
    if (this.slug && (this.slug !== this.loadedFor || v !== this.loadedVersion)) {
      this.loadedFor = this.slug;
      this.loadedVersion = v;
      watchProject(this.slug);
      try {
        const p = await api<Project>("GET", `/projects/${this.slug}`);
        currentProject.set(p);
        contentLocale.set(p.mainLocale ? preferredLocale(p) : "");
        try {
          this.collapsed = new Set(JSON.parse(localStorage.getItem(`phx.collapsed.${p.slug}`) ?? "[]"));
        } catch {
          this.collapsed = new Set();
        }
        void loadProjectPlugins(p.slug);
        applyProjectColor(document.documentElement, p.primaryColor);
        this.loadedLang = contentLocale.get();
        this.docs = (await api<Doc[]>("GET", `/projects/${this.slug}/documents${p.mainLocale && this.loadedLang ? `?lang=${this.loadedLang}` : ""}`)) ?? [];
        this.drafts = new Set(((await api<DraftInfo[]>("GET", `/projects/${this.slug}/drafts`).catch(() => [])) ?? []).map((d) => d.documentId));
        favorites.set((await api<Favorite[]>("GET", `/projects/${this.slug}/favorites`).catch(() => [])) ?? []);
        const ai = await api<{ available: boolean; reason?: string }>("GET", `/projects/${this.slug}/ai/status`).catch(() => undefined);
        // Hidden where the chat is switched off; shown with a notice when a budget is used up.
        this.aiChat = !!ai && (ai.available || /budget$/.test(ai.reason ?? ""));
        if (p.role !== "doc" && p.role !== "visitor") void this.loadCounts();
      } catch {
        this.error = t("error.not_found");
      }
    }
  }

  private unlive?: () => void;

  connectedCallback() {
    super.connectedCallback();
    // New, renamed or deleted pages and decisions of others appear at once.
    this.unlive = onProjectChange(LIST_KINDS, () => docsVersion.set(docsVersion.get() + 1));
    this.unshortcut = onShortcut("sidebar", () => this.setSideHidden(!this.sideHidden));
    this.style.setProperty("--side-w", `${this.sideWidth}px`);
    addEventListener("popstate", this.onNavigate);
    addEventListener("keydown", this.onKey);
    addEventListener("click", this.closeNew);
    addEventListener("pointerdown", this.ctxOutside, true);
    addEventListener("resize", this.ctxDismiss);
    addEventListener("blur", this.ctxDismiss);
  }

  private ctxOutside = (e: Event) => {
    if (this.ctx && !e.composedPath().some((n) => n instanceof HTMLElement && n.classList.contains("ctx"))) this.closeCtx();
  };
  private ctxDismiss = () => this.closeCtx();

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unlive?.();
    this.unshortcut?.();
    stopWatching();
    removeEventListener("popstate", this.onNavigate);
    removeEventListener("keydown", this.onKey);
    removeEventListener("click", this.closeNew);
    removeEventListener("pointerdown", this.ctxOutside, true);
    removeEventListener("resize", this.ctxDismiss);
    removeEventListener("blur", this.ctxDismiss);
    this.setMenu(false);
    delete document.documentElement.dataset.pc;
  }

  private setSideHidden(hidden: boolean) {
    this.sideHidden = hidden;
    writeSide("phx.sidebar.hidden", hidden ? 1 : 0);
  }

  private setSideWidth(w: number, save = true) {
    this.sideWidth = Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, w)));
    this.style.setProperty("--side-w", `${this.sideWidth}px`);
    if (save) writeSide("phx.sidebar.width", this.sideWidth);
  }

  private startResize = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const handle = e.currentTarget as HTMLElement;
    const aside = handle.parentElement as HTMLElement;
    const left = aside.getBoundingClientRect().left;
    const startWidth = this.sideWidth;
    let collapse = false;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("dragging");
    document.documentElement.style.cursor = "col-resize";
    const move = (ev: PointerEvent) => {
      // Dragged well past the smallest width on purpose: letting go hides the sidebar.
      collapse = ev.clientX - left < SIDE_MIN - SIDE_COLLAPSE;
      aside.classList.toggle("closing", collapse);
      this.setSideWidth(ev.clientX - left, false);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.classList.remove("dragging");
      aside.classList.remove("closing");
      document.documentElement.style.cursor = "";
      if (collapse) {
        // Opening it again brings back the width it had.
        this.setSideWidth(startWidth);
        this.setSideHidden(true);
        return;
      }
      writeSide("phx.sidebar.width", this.sideWidth);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end, { once: true });
    handle.addEventListener("pointercancel", end, { once: true });
    e.preventDefault();
  };

  private resizeKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 48 : 16;
    if (e.key === "ArrowLeft") this.setSideWidth(this.sideWidth - step);
    else if (e.key === "ArrowRight") this.setSideWidth(this.sideWidth + step);
    else if (e.key === "Home") this.setSideWidth(260);
    else if (e.key === "Enter") this.setSideHidden(true);
    else return;
    e.preventDefault();
  };

  private onNavigate = () => this.setMenu(false);
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.menuOpen) this.setMenu(false, true);
  };

  /** Following a link inside the drawer closes it. */
  private onAsideClick = (e: Event) => {
    if ((e.target as HTMLElement).closest("a")) this.setMenu(false);
  };

  /** Opens or closes the drawer; locks page scroll while it is open. */
  private async setMenu(open: boolean, restoreFocus = false) {
    if (open === this.menuOpen) return;
    this.menuOpen = open;
    document.documentElement.style.overflow = open ? "hidden" : "";
    await this.updateComplete;
    if (open) this.renderRoot.querySelector<HTMLElement>("aside a")?.focus();
    else if (restoreFocus) this.renderRoot.querySelector<HTMLElement>(".mbar button")?.focus();
  }

  /** Saves a new order of one scope (project or personal). */
  private async reorder(personal: boolean, ids: string[]) {
    const others = favorites.get().filter((f) => f.personal !== personal);
    const mine = ids.map((documentId, i) => ({ documentId, personal, position: i + 1 }));
    favorites.set(personal ? [...others, ...mine] : [...mine, ...others]);
    await api("PUT", `/projects/${this.slug}/favorites?scope=${personal ? "me" : "project"}`, { documents: ids }).catch(() => {});
  }

  private move(f: Favorite, to: Favorite) {
    const ids = favorites.get().filter((x) => x.personal === f.personal).map((x) => x.documentId).filter((id) => id !== f.documentId);
    ids.splice(ids.indexOf(to.documentId), 0, f.documentId);
    return this.reorder(f.personal, ids);
  }

  /** Alt+Arrow moves a favorite with the keyboard. */
  private onFavKey(e: KeyboardEvent, f: Favorite) {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const ids = favorites.get().filter((x) => x.personal === f.personal).map((x) => x.documentId);
    const i = ids.indexOf(f.documentId);
    const j = e.key === "ArrowUp" ? i - 1 : i + 1;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    this.reorder(f.personal, ids).then(() => this.updateComplete).then(() =>
      this.renderRoot.querySelector<HTMLElement>(`a[data-fav="${f.personal ? "me" : "p"}-${f.documentId}"]`)?.focus());
  }

  private favoritesGroup(here: string) {
    const byId = new Map(this.docs.map((d) => [d.id, d]));
    const canEdit = ["editor", "owner"].includes(currentProject.get()?.role ?? "");
    const favs = favorites.get().filter((f) => byId.has(f.documentId));
    if (!favs.length) return "";
    return html`<div class="grp favs">
      <div class="lbl">${t("nav.favorites")}</div>
      ${favs.map((f) => {
        const d = byId.get(f.documentId)!;
        const movable = f.personal || canEdit;
        return html`<a href="/p/${this.slug}/d/${d.id}" data-fav="${f.personal ? "me" : "p"}-${d.id}"
          class=${[this.isOpen(d, here) ? "on" : "", this.dropTarget === `${f.personal}-${d.id}` ? "drop" : ""].join(" ")}
          draggable=${movable ? "true" : "false"} title=${movable ? t("fav.reorder_hint") : ""}
          @keydown=${(e: KeyboardEvent) => { if (movable) this.onFavKey(e, f); this.openCtx(e, { doc: d }); }}
          @contextmenu=${(e: MouseEvent) => this.openCtx(e, { doc: d })}
          @dragstart=${(e: DragEvent) => { this.dragging = f; e.dataTransfer!.effectAllowed = "move"; }}
          @dragover=${(e: DragEvent) => { if (this.dragging && this.dragging.personal === f.personal && this.dragging !== f) { e.preventDefault(); this.dropTarget = `${f.personal}-${d.id}`; } }}
          @dragleave=${() => (this.dropTarget = "")}
          @drop=${(e: DragEvent) => { e.preventDefault(); this.dropTarget = ""; if (this.dragging) this.move(this.dragging, f); this.dragging = undefined; }}
          @dragend=${() => { this.dragging = undefined; this.dropTarget = ""; }}>
          ${icon(docIcon(d.type), 15)} ${d.title}
          <span class="mark" title=${t(f.personal ? "fav.personal" : "fav.project")}>${icon(f.personal ? "Star" : "Pin", 12)}</span></a>`;
      })}
    </div>`;
  }

  /** The knowledge graph area: its views and the entry pages. */
  private inKnowledge(here: string) {
    const p = `/p/${this.slug}/`;
    return ["graph", "graph/map", "topology", "ipam", "locations", "new-entity"].some((x) => here === p + x) || here.startsWith(`${p}e/`);
  }

  private knowledge(view: KnowledgeView) {
    return this.gated("graph", html`<phx-knowledge .project=${this.slug} .view=${view}></phx-knowledge>`);
  }

  /** Replaces an old address by its new place, keeping the query. */
  private redirect(path: string) {
    const to = `/p/${this.slug}/${path}${location.search}`;
    queueMicrotask(() => {
      history.replaceState(history.state, "", to);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    return html``;
  }

  /** Label of the current page for the mobile bar. */
  private where(here: string) {
    const doc = this.docs.find((d) => this.isOpen(d, here));
    if (doc) return doc.title;
    if (here.endsWith("/decisions")) return t("nav.decisions");
    if (here.endsWith("/trash")) return t("nav.trash");
    if (here.endsWith(`/p/${this.slug}/history`)) return t("phist.title");
    if (here.endsWith(`/p/${this.slug}/replace`)) return t("replace.nav");
    if (this.inKnowledge(here)) return t("nav.graph");
    if (here.endsWith("/files")) return t("nav.files");
    if (here.endsWith("/new-entity")) return t("entity.new");
    if (here.endsWith("/suggestions")) return t("nav.suggestions");
    if (here.endsWith("/health") || here.endsWith("/monitoring") || here.endsWith("/insights")) return t("health.title");
    if (here.endsWith("/locations")) return t("loc.title");
    if (here.endsWith("/table")) return t("table.title");
    if (here.endsWith("/feedback")) return t("fb.nav");
    if (here.endsWith("/ipam")) return t("ipam.title");
    if (here.endsWith("/settings")) return t("nav.settings");
    return t("project.overview");
  }

  private overview() {
    const p = currentProject.get();
    if (!p) return "";
    return html`<div class="enter">
      <h1>${p.name}</h1>
      ${p.description ? html`<p class="muted">${p.description}</p>` : ""}
      <p class="row"><span class="chip">${t("project.documents", { count: this.docs.length })}</span>
        ${p.aiWriteMode === "suggest" && p.role !== "visitor" ? html`<span class="chip">${icon("Bot", 12)} ${t("project.suggest_hint")}</span>` : ""}
        ${p.role === "visitor" ? html`<span class="chip">${icon("Globe", 12)} ${t("visibility.visitor")}</span>` : ""}</p>
      ${this.docs.length === 0 ? html`<p class="muted">${t("project.empty")}</p>` : ""}
    </div>`;
  }

  /** Optional tabs (ADR-0032): switched off shows a note instead of the page. */
  private gated(f: ProjectFeature, page: unknown) {
    const p = currentProject.get();
    if (!p || hasFeature(p, f)) return page;
    return html`<div class="enter"><h1>${t(`feature.${f}` as any)}</h1>
      <p class="muted">${t("feature.off")}</p>
      ${p.role === "owner" ? html`<a class="btn" href="/p/${this.slug}/settings">${icon("Settings", 14)} ${t("feature.enable")}</a>` : ""}</div>`;
  }

  private closeNew = () => {
    if (this.newOpen) this.newOpen = false;
    if (this.toolsOpen) this.toolsOpen = false;
  };

  private toggleCategory(path: string) {
    const c = new Set(this.collapsed);
    if (c.has(path)) c.delete(path);
    else c.add(path);
    this.collapsed = c;
    try {
      localStorage.setItem(`phx.collapsed.${this.slug}`, JSON.stringify([...c]));
    } catch {
      /* not remembered */
    }
  }

  private create(category: string, step: "what" | "type" | "folder" = "what") {
    this.newOpen = false;
    this.renderRoot.querySelector<PhxCreateDialog>("phx-create-dialog")!.open(category, step);
  }


  /** Right-click (or the context-menu key / Shift+F10) on a page or folder. */
  private openCtx(e: MouseEvent | KeyboardEvent, target: { doc?: Doc; folder?: string }) {
    if (e instanceof KeyboardEvent && !(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    let x: number, y: number;
    if (e instanceof MouseEvent && (e.clientX || e.clientY)) {
      x = e.clientX;
      y = e.clientY;
    } else {
      const r = el.getBoundingClientRect();
      x = r.left + 16;
      y = r.bottom;
    }
    this.ctx = { x, y, ...target, opener: el };
    this.updateComplete.then(() => {
      const m = this.renderRoot.querySelector<HTMLElement>(".ctx");
      if (!m) return;
      // Keep the menu inside the window.
      const r = m.getBoundingClientRect();
      if (r.right > innerWidth - 8) m.style.left = `${Math.max(8, innerWidth - r.width - 8)}px`;
      if (r.bottom > innerHeight - 8) m.style.top = `${Math.max(8, innerHeight - r.height - 8)}px`;
      m.querySelector<HTMLElement>("button")?.focus();
    });
  }

  private closeCtx = (restoreFocus = false) => {
    if (!this.ctx) return;
    const opener = this.ctx.opener;
    this.ctx = null;
    if (restoreFocus) opener?.focus();
  };

  private onCtxKey(e: KeyboardEvent) {
    const items = [...this.renderRoot.querySelectorAll<HTMLElement>(".ctx button")];
    const i = items.indexOf((this.renderRoot as ShadowRoot).activeElement as HTMLElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      this.closeCtx(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    }
  }

  private async ctxRun(fn: () => Promise<unknown>, done?: string) {
    this.closeCtx(true);
    try {
      await fn();
      docsVersion.set(docsVersion.get() + 1);
      if (done) toast(done);
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  private renameDoc(d: Doc) {
    const title = prompt(t("ctx.rename_prompt"), d.title)?.trim();
    if (!title || title === d.title) return this.closeCtx(true);
    this.ctxRun(() => api("PATCH", `/projects/${this.slug}/documents/${d.slug}`, { title }), t("settings.saved"));
  }

  private moveDoc(d: Doc) {
    const v = prompt(t("ctx.move_prompt"), d.category ?? "");
    if (v === null) return this.closeCtx(true);
    const category = v.split("/").map((x) => x.trim()).filter(Boolean).join("/");
    if (category === (d.category ?? "")) return this.closeCtx(true);
    this.ctxRun(() => api("PATCH", `/projects/${this.slug}/documents/${d.slug}`, { category }), t("settings.saved"));
  }

  /** Whether the address shows this document (by id, or by slug for old links). */
  private isOpen(d: Doc, here: string) {
    const prefix = `/p/${this.slug}/d/`;
    if (!here.startsWith(prefix)) return false;
    const ref = decodeURIComponent(here.slice(prefix.length).split("/")[0]);
    return ref === d.id || ref === d.slug;
  }

  /** A folder's name in the chosen content language (falls back to its own). */
  private folderName(path: string) {
    const p = currentProject.get();
    const lang = contentLocale.get();
    const own = path.slice(path.lastIndexOf("/") + 1);
    return lang && p && lang !== p.mainLocale ? p.categoryNames?.[path]?.[lang] || own : own;
  }

  /** Names of a folder in the further languages, one prompt per language. */
  private async folderNames(path: string) {
    const p = currentProject.get();
    if (!p) return;
    const own = path.slice(path.lastIndexOf("/") + 1);
    this.closeCtx(true);
    let changed = false;
    for (const lang of p.locales) {
      const cur = p.categoryNames?.[path]?.[lang] ?? "";
      const v = prompt(t("ctx.folder_name_prompt", { name: own, lang: languageName(lang) }), cur);
      if (v === null) break;
      if (v.trim() === cur) continue;
      try {
        currentProject.set({ ...p, ...(await api<Project>("PUT", `/projects/${this.slug}/category-names`, { category: path, lang, name: v.trim() })), role: p.role });
        changed = true;
      } catch (e) {
        toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
        return;
      }
    }
    if (changed) toast(t("settings.saved"));
  }

  private renameFolder(path: string) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const v = prompt(t("ctx.rename_folder_prompt"), name)?.trim().replaceAll("/", "-");
    if (!v || v === name) return this.closeCtx(true);
    const to = path.includes("/") ? `${path.slice(0, path.lastIndexOf("/"))}/${v}` : v;
    const affected = this.docs.filter((d) => d.type !== "adr" && d.category && (d.category === path || d.category.startsWith(`${path}/`)));
    this.ctxRun(async () => {
      for (const d of affected) await api("PATCH", `/projects/${this.slug}/documents/${d.slug}`, { category: to + d.category!.slice(path.length) });
      // The folder keeps its names in other languages; empty folders move along.
      await api("POST", `/projects/${this.slug}/category-names/rename`, { from: path, to }).catch(() => {});
      const p = currentProject.get();
      if (p) currentProject.set({ ...p, ...(await api<Project>("GET", `/projects/${this.slug}`)), role: p.role });
    }, t("settings.saved"));
  }

  /** A folder without pages (in it or below it) that was created empty. */
  private emptyFolder(path: string) {
    const listed = (currentProject.get()?.folders ?? []).some((f) => f === path || f.startsWith(`${path}/`));
    return listed && !this.docs.some((d) => d.type !== "adr" && d.category && (d.category === path || d.category.startsWith(`${path}/`)));
  }

  private removeFolder(path: string) {
    const p = currentProject.get();
    this.ctxRun(async () => {
      const r = await api<Project>("DELETE", `/projects/${this.slug}/folders?path=${encodeURIComponent(path)}`);
      if (p) currentProject.set({ ...p, folders: r.folders ?? [] });
    }, t("folder.deleted"));
  }

  private async trashDoc(d: Doc) {
    if (!confirm(`${d.title}: ${t("doc.delete_confirm")}`)) return this.closeCtx(true);
    const open = this.isOpen(d, location.pathname);
    const slug = this.slug;
    await this.ctxRun(() => api("DELETE", `/projects/${slug}/documents/${d.slug}`));
    if (open) navigate(`/p/${slug}`);
    toast(t("doc.trashed", { title: d.title }), "ok", {
      label: t("doc.undo"),
      run: () => this.ctxRun(() => api("POST", `/projects/${slug}/trash/${d.id}/restore`)),
    });
  }

  private copyLink(d: Doc) {
    this.closeCtx(true);
    const url = `${location.origin}/p/${this.slug}/d/${d.id}`;
    navigator.clipboard?.writeText(url).then(() => toast(t("ctx.link_copied")), () => toast(url));
  }

  private ctxMenu() {
    const c = this.ctx;
    if (!c) return "";
    const canEdit = ["editor", "owner"].includes(currentProject.get()?.role ?? "");
    const item = (ic: string, label: string, run: () => void, cls = "") =>
      html`<button role="menuitem" class=${cls} @click=${run}>${icon(ic as any, 15)} ${label}</button>`;
    let items: unknown;
    if (c.doc) {
      const d = c.doc;
      const favs = favorites.get();
      const mine = favs.some((f) => f.personal && f.documentId === d.id);
      const pinned = favs.some((f) => !f.personal && f.documentId === d.id);
      const fav = (personal: boolean, on: boolean) =>
        this.ctxRun(() => api(on ? "PUT" : "DELETE", `/projects/${this.slug}/favorites/${d.id}?scope=${personal ? "me" : "project"}`));
      const external = d.type === "link" && d.content?.url;
      items = html`
        ${item("ExternalLink", t("ctx.open_tab"), () => { this.closeCtx(); open(external ? d.content.url : `/p/${this.slug}/d/${d.id}`, "_blank", "noopener"); })}
        ${external ? "" : item("Link", t("ctx.copy_link"), () => this.copyLink(d))}
        <hr>
        ${item("Star", t(mine ? "fav.remove_me" : "fav.add_me"), () => fav(true, !mine))}
        ${canEdit ? item("Pin", t(pinned ? "fav.remove_project" : "fav.add_project"), () => fav(false, !pinned)) : ""}
        ${canEdit ? html`<hr>
          ${item("Pencil", t("ctx.rename"), () => this.renameDoc(d))}
          ${external ? "" : item("SquarePen", t("ctx.edit"), () => { this.closeCtx(); navigate(`/p/${this.slug}/d/${d.id}/edit`); })}
          ${item("FolderInput", t("ctx.move"), () => this.moveDoc(d))}
          <hr>
          ${item("Trash2", t("ctx.delete"), () => this.trashDoc(d), "danger")}` : ""}`;
    } else {
      const path = c.folder ?? "";
      const open = !this.collapsed.has(path);
      items = html`
        ${canEdit ? html`${item("FilePlus", t("ctx.new_page"), () => { this.closeCtx(); this.create(path, "type"); })}
          ${item("FolderPlus", t("ctx.new_folder"), () => { this.closeCtx(); this.create(path, "folder"); })}` : ""}
        ${path ? item(open ? "ChevronsDownUp" : "ChevronsUpDown", t(open ? "ctx.collapse" : "ctx.expand"), () => { this.closeCtx(true); this.toggleCategory(path); }) : ""}
        ${path && currentProject.get()?.role === "owner" ? html`<hr>${item("FolderLock", t("ctx.folder_perms"), () => { this.closeCtx(); void this.renderRoot.querySelector<PhxFolderPerms>("phx-folder-perms")?.open(path); })}` : ""}
        ${canEdit && path ? html`<hr>${item("Pencil", t("ctx.rename_folder"), () => this.renameFolder(path))}
          ${currentProject.get()?.locales?.length ? item("Languages", t("ctx.folder_names"), () => void this.folderNames(path)) : ""}
          ${this.emptyFolder(path) ? html`<hr>${item("FolderMinus", t("ctx.delete_folder"), () => this.removeFolder(path), "danger")}` : ""}` : ""}`;
    }
    return html`<div class="ctx" role="menu" aria-label=${c.doc ? c.doc.title : c.folder || t("nav.uncategorized")}
      style="left:${c.x}px;top:${c.y}px" @keydown=${this.onCtxKey} @contextmenu=${(e: Event) => e.preventDefault()}>${items}</div>`;
  }

  /** Pages without a folder: their own list below the top-level folders. */
  private rootDocs(docs: Doc[]): SideItem[] {
    const items = docs.map((d) => ({ kind: "doc" as const, path: "", pos: d.position ?? 0, doc: d }));
    this.sideOrder.set(ROOT_DOCS, items);
    return items;
  }

  private sideKey(it: SideItem) {
    return it.kind === "doc" ? `d:${it.doc!.id}` : `f:${it.path}`;
  }

  private dropClass(it: SideItem) {
    const [key, where] = this.sideDrop.split("|");
    return key === this.sideKey(it) ? `drop-${where}` : "";
  }

  private sideDragStart(e: DragEvent, it: SideItem, canEdit: boolean) {
    if (!canEdit) return;
    e.stopPropagation();
    this.sideDrag = it;
    e.dataTransfer?.setData("text/plain", it.kind === "doc" ? it.doc!.title : it.path);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }

  /** Before, after, or (on a folder's middle) into it. */
  private sideWhere(e: DragEvent, it: SideItem): "before" | "after" | "into" {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - r.top) / Math.max(1, r.height);
    if (it.kind === "folder") return y < 0.25 ? "before" : y > 0.75 ? "after" : "into";
    return y < 0.5 ? "before" : "after";
  }

  private sideDragOver(e: DragEvent, it: SideItem) {
    const d = this.sideDrag;
    if (!d || this.sideKey(d) === this.sideKey(it)) return;
    // A folder never goes into itself or one of its sub-folders.
    if (d.kind === "folder" && (it.path === d.path || it.path.startsWith(`${d.path}/`))) return;
    e.preventDefault();
    e.stopPropagation();
    let where = this.sideWhere(e, it);
    // Top-level folders and pages without a folder are separate lists.
    if (where !== "into" && it.kind === "folder" && !it.path.includes("/") && d.kind === "doc") where = "into";
    if (d.kind === "folder" && it.kind === "doc" && it.path === "") return;
    this.sideDrop = `${this.sideKey(it)}|${where}`;
  }

  private async sideDropOn(e: DragEvent, it: SideItem) {
    e.preventDefault();
    e.stopPropagation();
    const d = this.sideDrag, where = this.sideDrop.split("|")[1] as "before" | "after" | "into" | undefined;
    this.sideDrag = undefined;
    this.sideDrop = "";
    if (!d || !where) return;
    const parentOf = (x: SideItem) => (x.kind === "doc" ? x.path : x.path.includes("/") ? x.path.slice(0, x.path.lastIndexOf("/")) : "");
    const target = where === "into" ? it.path : parentOf(it);
    await this.ctxRun(async () => {
      // 1. Move into the target folder when it is another one.
      let moved: SideItem = d;
      if (parentOf(d) !== target) moved = await this.moveInto(d, target);
      // 2. Place it before or after the item it was dropped on; dropped on a
      //    folder, it goes to the end of that folder (when its list is known).
      const known = this.sideOrder.get(target === "" && moved.kind === "doc" ? ROOT_DOCS : target);
      if (!known) return;
      const list = known.filter((x) => this.sideKey(x) !== this.sideKey(d) && this.sideKey(x) !== this.sideKey(moved));
      const at = where === "into" ? -1 : list.findIndex((x) => this.sideKey(x) === this.sideKey(it));
      list.splice(at < 0 ? list.length : where === "after" ? at + 1 : at, 0, moved);
      const r = await api<Project>("PUT", `/projects/${this.slug}/order`, {
        folder: target, items: list.map((x) => (x.kind === "doc" ? { doc: x.doc!.id } : { folder: x.path })),
      });
      const p = currentProject.get();
      if (p) currentProject.set({ ...p, folderOrder: r.folderOrder ?? {} });
    });
  }

  /** Moves a page or a folder (with everything in it) into another folder. */
  private async moveInto(it: SideItem, folder: string): Promise<SideItem> {
    if (it.kind === "doc") {
      await api("PATCH", `/projects/${this.slug}/documents/${it.doc!.slug}`, { category: folder });
      return { ...it, path: folder, doc: { ...it.doc!, category: folder } };
    }
    const name = it.path.slice(it.path.lastIndexOf("/") + 1);
    const to = folder ? `${folder}/${name}` : name;
    if (this.sideOrder.has(to) || (currentProject.get()?.folders ?? []).includes(to)) throw new ApiError(409, "conflict", "sidebar.folder_exists", { name });
    const affected = this.docs.filter((x) => x.type !== "adr" && x.category && (x.category === it.path || x.category.startsWith(`${it.path}/`)));
    for (const x of affected) await api("PATCH", `/projects/${this.slug}/documents/${x.slug}`, { category: to + x.category!.slice(it.path.length) });
    // Names in other languages, empty folders, positions and permissions move along.
    await api("POST", `/projects/${this.slug}/category-names/rename`, { from: it.path, to });
    const p = currentProject.get();
    if (p) currentProject.set({ ...p, ...(await api<Project>("GET", `/projects/${this.slug}`)), role: p.role });
    return { ...it, path: to };
  }

  private docLink(d: Doc, here: string, it?: SideItem, canEdit = false) {
    const dc = it ? this.dropClass(it) : "";
    const x = it ?? { kind: "doc" as const, path: d.category ?? "", pos: 0, doc: d };
    return d.type === "link" && d.content?.url
      ? html`<a href=${d.content.url} class=${dc} draggable=${it && canEdit ? "true" : "false"} @dragstart=${(e: DragEvent) => this.sideDragStart(e, x, !!it && canEdit)} @dragover=${(e: DragEvent) => this.sideDragOver(e, x)} @dragleave=${() => (this.sideDrop = "")} @drop=${(e: DragEvent) => this.sideDropOn(e, x)} @dragend=${() => { this.sideDrag = undefined; this.sideDrop = ""; }} target="_blank" rel="noopener external" title=${t("nav.external")} @contextmenu=${(e: MouseEvent) => this.openCtx(e, { doc: d })} @keydown=${(e: KeyboardEvent) => this.openCtx(e, { doc: d })}>${icon("Link", 15)} ${d.title}<span class="ext">${icon("ExternalLink", 13)}</span></a>`
      : html`<a href="/p/${this.slug}/d/${d.id}" class="${this.isOpen(d, here) ? "on" : ""} ${dc}" draggable=${it && canEdit ? "true" : "false"} @dragstart=${(e: DragEvent) => this.sideDragStart(e, x, !!it && canEdit)} @dragover=${(e: DragEvent) => this.sideDragOver(e, x)} @dragleave=${() => (this.sideDrop = "")} @drop=${(e: DragEvent) => this.sideDropOn(e, x)} @dragend=${() => { this.sideDrag = undefined; this.sideDrop = ""; }} @contextmenu=${(e: MouseEvent) => this.openCtx(e, { doc: d })} @keydown=${(e: KeyboardEvent) => this.openCtx(e, { doc: d })}>${icon(docIcon(d.type), 15)} ${d.title}${this.drafts.has(d.id) ? html`<span class="ext" title=${t("draft.sidebar")} aria-label=${t("draft.sidebar")}>${icon("FilePen", 11)}</span>` : ""}${d.restricted ? html`<span class="ext" title=${t("share.restricted")}>${icon("Lock", 11)}</span>` : ""}</a>`;
  }

  /**
   * Pages by category as a tree: "Betrieb/Server" is the folder "Server"
   * inside "Betrieb". Decisions are not listed here; they have their own page.
   */
  private tree(here: string, canEdit: boolean) {
    type Node = { path: string; name: string; docs: Doc[]; children: Node[] };
    const root: Node = { path: "", name: "", docs: [], children: [] };
    const nodes = new Map<string, Node>([["", root]]);
    const node = (path: string): Node => {
      let n = nodes.get(path);
      if (n) return n;
      const i = path.lastIndexOf("/");
      const parent = node(i < 0 ? "" : path.slice(0, i));
      n = { path, name: this.folderName(path), docs: [], children: [] };
      parent.children.push(n);
      nodes.set(path, n);
      return n;
    };
    const uncategorized: Doc[] = [];
    for (const d of this.docs) {
      if (d.type === "adr" || d.parentId) continue; // boards made inside a page live in that page
      const c = (d.category || "").split("/").map((x) => x.trim()).filter(Boolean).join("/");
      if (!c) uncategorized.push(d);
      else node(c).docs.push(d);
    }
    // Empty folders people created; they sort in with the others.
    for (const f of currentProject.get()?.folders ?? []) {
      const c = f.split("/").map((x) => x.trim()).filter(Boolean).join("/");
      if (c) node(c);
    }
    const sortTree = (n: Node) => {
      n.children.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      n.children.forEach(sortTree);
    };
    sortTree(root);
    // One order per folder for its pages and sub-folders (Jan, 2026-12-02):
    // folders without a position come first, as in a file explorer.
    const fo = currentProject.get()?.folderOrder ?? {};
    const mixed = (n: Node): SideItem[] => {
      const items: SideItem[] = [
        ...n.children.map((c) => ({ kind: "folder" as const, path: c.path, pos: fo[c.path] ?? 0, node: c })),
        ...n.docs.map((d) => ({ kind: "doc" as const, path: n.path, pos: d.position ?? 0, doc: d })),
      ];
      // Stable: equal positions keep folders (alphabetical) before pages.
      items.sort((a, b) => a.pos - b.pos);
      this.sideOrder.set(n.path, items);
      return items;
    };
    // Folder pickers (new page, editor) offer every folder of the project.
    const paths = [...nodes.keys()].filter(Boolean);
    // Only the view on the page writes them: a removed view of another
    // project must never answer the new one (they would take turns forever).
    if (paths.join("\n") !== projectFolders.get().join("\n")) {
      queueMicrotask(() => {
        if (this.isConnected && currentProject.get()?.slug === this.slug) projectFolders.set(paths);
      });
    }
    const group = (n: Node, depth: number): unknown => {
      const open = !this.collapsed.has(n.path);
      const id = `cat-${n.path.replace(/[^a-z0-9]+/gi, "-")}`;
      const me: SideItem = { kind: "folder", path: n.path, pos: 0, node: n };
      return html`<div class="grp sub">
        <div class="lbl ${this.dropClass(me)}" draggable=${canEdit ? "true" : "false"} @dragstart=${(e: DragEvent) => this.sideDragStart(e, me, canEdit)} @dragover=${(e: DragEvent) => this.sideDragOver(e, me)} @dragleave=${() => (this.sideDrop = "")} @drop=${(e: DragEvent) => this.sideDropOn(e, me)} @dragend=${() => { this.sideDrag = undefined; this.sideDrop = ""; }}>
          <button class="fold" aria-expanded=${open ? "true" : "false"} aria-controls=${id} @click=${() => this.toggleCategory(n.path)}
            @contextmenu=${(e: MouseEvent) => this.openCtx(e, { folder: n.path })} @keydown=${(e: KeyboardEvent) => this.openCtx(e, { folder: n.path })}>${icon("ChevronDown", 12)}${icon(open ? "FolderOpen" : "Folder", 15)}<span>${n.name}</span></button>
          ${canEdit ? html`<button class="add" title=${t("create.here", { category: n.name })} aria-label=${t("create.here", { category: n.name })} @click=${() => this.create(n.path)}>${icon("Plus", 13)}</button>` : ""}
        </div>
        ${open ? html`<div id=${id} class="grp">${mixed(n).map((it) => (it.kind === "folder" ? group(it.node!, depth + 1) : this.docLink(it.doc!, here, it, canEdit)))}
          ${!n.docs.length && !n.children.length ? html`<span class="empty-folder">${t("folder.empty")}</span>` : ""}</div>` : ""}
      </div>`;
    };
    return html`${mixed({ ...root, docs: [] }).map((it) => group(it.node!, 0))}
      ${uncategorized.length ? html`<div class="grp">
        <div class="lbl" @contextmenu=${(e: MouseEvent) => this.openCtx(e, { folder: "" })}><span style="flex:1">${t("nav.uncategorized")}</span>
          ${canEdit ? html`<button class="add" title=${t("create.here", { category: t("nav.uncategorized") })} aria-label=${t("create.here", { category: t("nav.uncategorized") })} @click=${() => this.create("")}>${icon("Plus", 13)}</button>` : ""}</div>
        ${this.rootDocs(uncategorized).map((it) => this.docLink(it.doc!, here, it, canEdit))}</div>` : ""}`;
  }

  aiChat = false;
  chatOpen = readSide("phx.aichat", 0) === 1;

  private setChat(open: boolean) {
    this.chatOpen = open;
    writeSide("phx.aichat", open ? 1 : 0);
  }

  /** Slug of the page that is open (context for the AI chat). */
  private openDoc(here: string): string {
    const prefix = `/p/${this.slug}/d/`;
    return here.startsWith(prefix) ? decodeURIComponent(here.slice(prefix.length).split("/")[0]) : "";
  }

  render() {
    this.toggleAttribute("focus", focusMode.get());
    this.toggleAttribute("insettings", location.pathname.startsWith(`/p/${this.slug}/settings`));
    if (this.error) return html`<main><p class="error">${this.error}</p></main>`;
    const decisions = this.docs.filter((d) => d.type === "adr").length;
    const proj = currentProject.get();
    const here = location.pathname;
    const canEdit = ["editor", "owner"].includes(currentProject.get()?.role ?? "");
    // Only single pages are shared with this person: no project-wide views.
    const docOnly = currentProject.get()?.role === "doc";
    // Visitors of a public project (ADR-0100) read; tools for members stay hidden.
    const visitor = currentProject.get()?.role === "visitor";
    const member = !docOnly && !visitor;
    const at = (r: string) => here === `/p/${this.slug}/${r}` || here.startsWith(`/p/${this.slug}/${r}/`);
    const { failing, gaps, pending, portals, newTopics } = this.counts;
    return html`
      <div class="mbar">
        <button class="ghost" aria-expanded=${this.menuOpen} aria-controls="nav" @click=${() => this.setMenu(!this.menuOpen)}>${icon("Menu", 16)} ${t("nav.menu")}</button>
        <span class="where">${this.where(here)}</span>
        ${this.aiChat && member ? html`<button class="ghost chatbtn" aria-label=${t("ai_chat.title")} aria-pressed=${this.chatOpen ? "true" : "false"} @click=${() => this.setChat(!this.chatOpen)}>${icon("BotMessageSquare", 16)}</button>` : ""}
      </div>
      <div class=${this.menuOpen ? "scrim open" : "scrim"} @click=${() => this.setMenu(false, true)}></div>
      <button class="reopen" aria-controls="nav" aria-expanded="false" title=${`${t("nav.sidebar_show")}${comboFor("sidebar") ? ` (${comboLabel(comboFor("sidebar"))})` : ""}`}
        aria-label=${t("nav.sidebar_show")} @click=${() => this.setSideHidden(false)}>${icon("PanelLeftOpen", 16)}</button>
      <aside id="nav" class=${this.menuOpen ? "open" : ""} aria-label=${t("nav.menu")} @click=${this.onAsideClick}>
        <div class="resize" role="separator" aria-orientation="vertical" tabindex="0" aria-label=${t("nav.sidebar_resize")}
          aria-valuemin=${SIDE_MIN} aria-valuemax=${SIDE_MAX} aria-valuenow=${this.sideWidth}
          @pointerdown=${this.startResize} @keydown=${this.resizeKey} @dblclick=${() => this.setSideWidth(260)}></div>
        <div class="scroll" @scroll=${this.ctxDismiss}>
          ${this.favoritesGroup(here)}
          <div class="grp"><a href="/p/${this.slug}" class=${here === `/p/${this.slug}` ? "on" : ""}>${icon("House", 15)} ${t("project.overview")}</a>
            ${!hasFeature(proj, "decisions") ? "" : html`<a href="/p/${this.slug}/decisions" class=${here === `/p/${this.slug}/decisions` || this.docs.some((d) => d.type === "adr" && this.isOpen(d, here)) ? "on" : ""}>${icon("ListChecks", 15)} ${t("nav.decisions")}
              ${decisions ? html`<span class="num">${decisions}</span>` : ""}</a>`}
            ${docOnly || !hasFeature(proj, "graph") ? "" : html`<a href="/p/${this.slug}/graph" class=${this.inKnowledge(here) ? "on" : ""}>${icon("Waypoints", 15)} ${t("nav.graph")}</a>`}
            ${docOnly || !hasFeature(proj, "files") ? "" : html`<a href="/p/${this.slug}/files" class=${here === `/p/${this.slug}/files` ? "on" : ""}>${icon("Paperclip", 15)} ${t("nav.files")}</a>`}
            ${!member || !hasFeature(proj, "health") ? "" : html`<a href="/p/${this.slug}/health" class=${at("health") || at("monitoring") || at("insights") ? "on" : ""}>${icon("HeartPulse", 15)} ${t("health.title")}
              ${failing ? html`<span class="num bad" title=${t("health.failing", { count: failing })}>${failing}</span>` : gaps ? html`<span class="num" title=${t("health.gaps", { count: gaps })}>${gaps}</span>` : ""}</a>`}
            ${docOnly || !hasFeature(proj, "calendar") ? "" : html`<a href="/p/${this.slug}/calendar" class=${at("calendar") ? "on" : ""}>${icon("CalendarDays", 15)} ${t("cal.title")}</a>`}
            ${!member ? "" : pluginTabs.get().map((tb) => html`<a href="/p/${this.slug}/t/${tb.id}" class=${at(`t/${tb.id}`) ? "on" : ""}>${icon(pascalIcon(tb.icon || "puzzle"), 15)} ${uiLabel(tb)}</a>`)}
            ${!member || !portals ? "" : html`<a href="/p/${this.slug}/feedback" class=${at("feedback") ? "on" : ""}>${icon("MessageSquareText", 15)} ${t("fb.nav")}
              ${newTopics ? html`<span class="num" title=${t("fb.new_topics", { n: newTopics })}>${newTopics}</span>` : ""}</a>`}</div>
          ${this.tree(here, canEdit)}
        </div>
        <div class="tools">
          ${canEdit ? html`<div class="new">
            <button class="ghost" aria-expanded=${this.newOpen ? "true" : "false"} aria-haspopup="menu" @click=${(e: Event) => { e.stopPropagation(); this.newOpen = !this.newOpen; }}>${icon("Plus", 15)} ${t("create.new")}</button>
            ${this.newOpen ? html`<div class="menu" role="menu" @keydown=${(e: KeyboardEvent) => e.key === "Escape" && (this.newOpen = false)}>
              <a role="menuitem" href="#" @click=${(e: Event) => { e.preventDefault(); this.create("", "type"); }}>${icon("FilePlus", 15)} ${t("create.page")}</a>
              <a role="menuitem" href="#" @click=${(e: Event) => { e.preventDefault(); this.create("", "folder"); }}>${icon("FolderPlus", 15)} ${t("create.folder")}</a>
              <a role="menuitem" href="/p/${this.slug}/import" @click=${(e: Event) => { e.preventDefault(); this.newOpen = false; void this.renderRoot.querySelector<PhxImportDialog>("phx-import-dialog:not([inline])")?.open(); }}>${icon("Upload", 15)} ${t("import.title")}</a>
              ${hasFeature(proj, "decisions") ? html`<a role="menuitem" href="/p/${this.slug}/new/adr" @click=${() => (this.newOpen = false)}>${icon("Scale", 15)} ${t("doc.type.adr")}</a>` : ""}
              ${hasFeature(proj, "graph") || hasFeature(proj, "model") ? html`<a role="menuitem" href="/p/${this.slug}/new-entity" @click=${() => (this.newOpen = false)}>${icon("Plus", 15)} ${t("entity.new")}</a>` : ""}
            </div>` : ""}
          </div>` : ""}
          ${!member ? "" : html`<div class="irow">
            ${this.aiChat && !chatTab.get() ? html`<button class="ib" aria-pressed=${this.chatOpen ? "true" : "false"} title=${t("ai_chat.title")} aria-label=${t("ai_chat.title")}
              @click=${() => this.setChat(!this.chatOpen)}>${icon("BotMessageSquare", 16)}</button>` : ""}
            <a class=${at("suggestions") ? "ib on" : "ib"} href="/p/${this.slug}/suggestions" title=${pending ? t("nav.suggestions_n", { count: pending }) : t("nav.suggestions")}
              aria-label=${pending ? t("nav.suggestions_n", { count: pending }) : t("nav.suggestions")}>${icon("Bot", 16)}${pending ? html`<span class="badge">${pending > 99 ? "99+" : pending}</span>` : ""}</a>
            <a class=${at("settings") ? "ib on" : "ib"} href="/p/${this.slug}/settings" title=${t("nav.settings")} aria-label=${t("nav.settings")}>${icon("Settings", 16)}</a>
            <span class="more">
              <button class=${this.toolsOpen || at("replace") || at("history") || at("trash") ? "ib on" : "ib"} aria-haspopup="menu" aria-expanded=${this.toolsOpen ? "true" : "false"}
                title=${t("nav.more_tools")} aria-label=${t("nav.more_tools")} @click=${(e: Event) => { e.stopPropagation(); this.newOpen = false; this.toolsOpen = !this.toolsOpen; }}>${icon("Ellipsis", 16)}</button>
              ${this.toolsOpen ? html`<div class="menu right" role="menu" @keydown=${(e: KeyboardEvent) => e.key === "Escape" && (this.toolsOpen = false)} @click=${() => (this.toolsOpen = false)}>
                <a role="menuitem" href="/p/${this.slug}/apps" class=${at("apps") ? "on" : ""}>${icon("LayoutGrid", 15)} ${t("appgal.nav")}</a>
                <a role="menuitem" href="/p/${this.slug}/replace" class=${at("replace") ? "on" : ""}>${icon(canEdit ? "Replace" : "TextSearch", 15)} ${t(canEdit ? "replace.nav" : "replace.nav_find")}</a>
                ${canEdit ? html`<a role="menuitem" href="/p/${this.slug}/history" class=${at("history") ? "on" : ""}>${icon("History", 15)} ${t("phist.nav")}
                  ${comboFor("history") ? html`<kbd>${comboLabel(comboFor("history"))}</kbd>` : ""}</a>
                <a role="menuitem" href="/p/${this.slug}/trash" class=${at("trash") ? "on" : ""}>${icon("Trash2", 15)} ${t("nav.trash")}</a>` : ""}
                <button role="menuitem" class="collapse" aria-controls="nav" @click=${() => this.setSideHidden(true)}>${icon("PanelLeftClose", 15)} ${t("nav.sidebar_hide")}
                  ${comboFor("sidebar") ? html`<kbd>${comboLabel(comboFor("sidebar"))}</kbd>` : ""}</button>
              </div>` : ""}
            </span>
          </div>`}
        </div>
        <phx-create-dialog .project=${this.slug}></phx-create-dialog>
        <phx-import-dialog .project=${this.slug}></phx-import-dialog>
        <phx-folder-perms .project=${currentProject.get()}></phx-folder-perms>
        ${this.ctxMenu()}
      </aside>
      <main>${this.routes.outlet()}</main>
      ${this.aiChat && !this.chatOpen && member && chatTab.get() ? html`<button class="chattab" aria-label=${t("ai_chat.open")} title=${t("ai_chat.open")}
        @click=${() => this.setChat(true)}>${icon("BotMessageSquare", 16)}<span>${t("ai_chat.title")}</span></button>` : ""}
      ${this.aiChat && this.chatOpen && member ? html`<phx-ai-chat .project=${this.slug} .doc=${this.openDoc(here)} @close=${() => this.setChat(false)}></phx-ai-chat>` : ""}
    `;
  }
}
customElements.define("phx-project", PhxProject);

const SIDE_MIN = 200;
const SIDE_MAX = 520;
/** How far past the smallest width a drag must go to hide the sidebar. */
const SIDE_COLLAPSE = 90;

function readSide(key: string, fallback: number): number {
  try {
    const n = Number(localStorage.getItem(key));
    return localStorage.getItem(key) !== null && Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

function writeSide(key: string, value: number) {
  try {
    localStorage.setItem(key, String(value));
  } catch { /* only for this page then */ }
}
