import { signal } from "@lit-labs/signals";
import { api, shareURL, type PluginDocActionDef, type PluginUIDef, type ProjectPlugin } from "./api";
import { iconSVG } from "./icon";

/** An icon as a DOM element. */
function iconElement(name: string, size: number): SVGElement {
  const t = document.createElement("template");
  t.innerHTML = iconSVG(name, size);
  return t.content.firstElementChild as SVGElement;
}
import { toast } from "./components/toasts";
import { loadPluginBlocks } from "./plugin-blocks";
import { loadPluginDocTypes } from "./plugin-docs";
import { locale } from "./i18n";
import { currentProject, navigate } from "./state";
import { CLIP_PREFIX } from "./whiteboard";
import { blockState } from "./blocks/util";
import { fileURL, uploadFile } from "./files";
import { attrLabel, findKind, formatValue, groupColor, kindName, loadModel, relLabel, type Attr } from "./model";
import { renderMarkdown } from "./md";
import { onProjectChange, watchProject } from "./project-live";

/**
 * Loads the frontend modules of a project's plugins and gives them the SDK
 * (phoedox-sdk: js/src/index.ts). Plugin code runs in the page with the
 * rights of the signed-in user; the instance admin decides which plugins are
 * installed. Elements are defined once per plugin version; the SDK always
 * acts in the current project.
 */

interface Entity { id: string; kind: string; slug: string; name: string; attrs: Record<string, unknown> }
interface Command { id: string; label: string; run(): void | Promise<void> }
interface PluginDef {
  elements?: Record<string, CustomElementConstructor>;
  blocks?: { id: string; element: string; icon?: string }[];
  /** Elements shown on entries of a kind: kind -> element tag. */
  views?: Record<string, string>;
  onReady?(sdk: unknown): void | Promise<void>;
}

export interface PluginCommand extends Command { plugin: string; project: string }

/** Commands plugins add to the command palette (current project). */
export const pluginCommands = signal<PluginCommand[]>([]);
/** kind -> element tag of the current project's plugins. */
/** Plugin elements per entry kind (several plugins may add one each). */
export const pluginViews = signal<Record<string, string[]>>({});

/** A tab or full-screen view of a plugin (ADR-0087), with the plugin it comes from. */
export interface PluginUI extends PluginUIDef { plugin: string }
export interface PluginDocAction extends PluginDocActionDef { plugin: string }
/** Tabs, full-screen views and document actions of the current project's plugins. */
export const pluginTabs = signal<PluginUI[]>([]);
export const pluginScreens = signal<PluginUI[]>([]);
export const pluginDocActions = signal<PluginDocAction[]>([]);

/** The label of a plugin's tab, view or action in the reader's language. */
export const uiLabel = (x: { label: string; i18n?: Record<string, { label?: string }> }) => x.i18n?.[locale()]?.label || x.label;

const tagRe = /^phx-[a-z0-9]+(-[a-z0-9]+)*$/;
const loaded = new Map<string, Promise<PluginDef | undefined>>();
const sdks = new Map<string, unknown>();

const project = () => {
  const p = currentProject.get();
  if (!p) throw new Error("no project");
  return p.slug;
};

const pascal = (name: string) => name.split("-").filter(Boolean).map((s) => s[0].toUpperCase() + s.slice(1)).join("");

function makeSdk(pluginId: string) {
  return {
    graph: {
      get: async (id: string) => (await api<{ entity: Entity }>("GET", `/projects/${project()}/entities/${encodeURIComponent(id)}`)).entity,
      // All entries and edges of the project, with the reader's rights.
      all: () => api<{ entities: Entity[]; edges: unknown[] }>("GET", `/projects/${project()}/graph`),
      // A new entry with the user's rights (AI and approval rules apply): the entry, or null for a suggestion.
      create: async (kind: string, name: string, attrs?: Record<string, unknown>) =>
        (await api<{ applied: boolean; entity?: Entity }>("POST", `/projects/${project()}/entities`, { kind, name, attrs })).entity ?? null,
      watch(id: string, cb: (e: Entity) => void) {
        let stopped = false;
        const tick = async () => {
          if (stopped || document.hidden) return;
          try {
            cb((await api<{ entity: Entity }>("GET", `/projects/${project()}/entities/${encodeURIComponent(id)}`)).entity);
          } catch { /* keep the last value */ }
        };
        void tick();
        const timer = window.setInterval(tick, 10_000);
        return () => {
          stopped = true;
          clearInterval(timer);
        };
      },
    },
    docs: {
      // content: further fields of the documents API (markdown, adr …); type and title win.
      create: async (type: string, title?: string, content?: Record<string, unknown>) =>
        (await api<{ document: { id: string; slug: string } }>("POST", `/projects/${project()}/documents`, { ...(content ?? {}), type, title: title ?? "" })).document,
      // With the reader's rights; list has no content, get has it.
      list: async (type?: string) => (await api<unknown[]>("GET", `/projects/${project()}/documents${type ? `?type=${encodeURIComponent(type)}` : ""}`)) ?? [],
      get: (ref: string) => api<unknown>("GET", `/projects/${project()}/documents/${encodeURIComponent(ref)}`),
    },
    // Project files with the reader's rights (ADR-0087: floor plan backgrounds, photos …).
    files: {
      upload: (file: File, attach?: { doc?: string; entity?: string }) =>
        uploadFile(project(), file, { document: attach?.doc, entity: attach?.entity, inline: true }),
      url: (id: string, name = "file") => fileURL({ id: String(id), name: String(name) }),
      // The first page of a PDF as a PNG file (e.g. a plan as background); images come back as they are.
      pageImage: (id: string) => api<unknown>("POST", `/projects/${project()}/files/${encodeURIComponent(id)}/plan-image`),
    },
    // The project's data model with the app's own names (kinds, fields, relations).
    model: {
      get: () => loadModel(project()),
      kindName: (kind: string) => loadModel(project()).then((m) => kindName(findKind(m, kind), kind)),
      relLabel: (rel: string) => relLabel(rel),
      attrLabel: (attr: Attr) => attrLabel(attr),
      formatValue: (attr: Attr | undefined, v: unknown) => formatValue(attr, v),
      groupColor: (group: string) => groupColor[group] ?? "var(--muted)",
    },
    // Read-only helpers with the reader's rights (plugin blocks, ADR-0086).
    tasks: {
      list: (board: string) => api<unknown[]>("GET", `/projects/${project()}/tasks?board=${encodeURIComponent(board)}`),
    },
    blocks: {
      // The reader's state of a block, as core blocks keep it (block_states).
      state(ref: { doc: string; key: string }) {
        const key = String(ref?.key ?? "");
        if (!/^[A-Za-z0-9-]{1,40}$/.test(key)) throw new Error("a block key is 1–40 letters, digits and -");
        let p = "";
        try { p = project(); } catch { /* published or preview: kept in the browser */ }
        return blockState({ project: p, doc: String(ref?.doc ?? ""), key, locale: locale() });
      },
      render: (kind: string, source: string, width = 720) =>
        api<{ svg: string; problems: { line: number; message: string; severity: string }[] }>("POST", `/projects/${project()}/plugin-blocks/${encodeURIComponent(kind)}/render`, { source, width, locale: document.documentElement.lang || "en" }),
    },
    tool: <T>(name: string, input: unknown) => api<T>("POST", `/projects/${project()}/plugins/${pluginId}/tools/${encodeURIComponent(name)}`, input ?? {}),
    // The current project as the reader sees it.
    project: () => {
      const p = currentProject.get();
      return p ? { slug: p.slug, name: p.name, role: p.role, mainLocale: p.mainLocale ?? "" } : null;
    },
    // Read-only links to pages for people without an account (editors), like Share does.
    share: {
      create: async (doc: string, o?: { label?: string; days?: number }) => {
        const l = await api<{ token: string; expiresAt: string | null }>("POST", `/projects/${project()}/share-links`, { document: doc, label: o?.label ?? "", days: o?.days ?? 0 });
        return { url: shareURL(l.token), expiresAt: l.expiresAt };
      },
    },
    // A QR code as SVG (drawn by Phoedox, nothing leaves the instance).
    qr: async (text: string) => (await api<{ svg: string }>("POST", "/qr", { text: String(text) })).svg,
    // Calls fn when something in the project changes (documents, entries, tasks …); returns the stop function.
    live: {
      onChange: (fn: () => void) => {
        watchProject(project());
        return onProjectChange(/.*/, () => fn());
      },
    },
    ui: {
      toast: (message: string, kind?: string) => (kind === "error" ? toast(String(message), "error") : toast(String(message))),
      // Markdown of the project as HTML (sanitized, links and mentions resolved), e.g. to print pages.
      markdown: (md: string, doc = "") => renderMarkdown(String(md), project(), doc),
      // Phoedox's own view of a document; kiosk: without editing, for a wall display. The element has reload().
      documentView: (doc: string, o?: { kiosk?: boolean }) => {
        const el = document.createElement("phx-doc-view") as HTMLElement & { project: string; docSlug: string; kiosk: boolean };
        el.project = project();
        el.docSlug = String(doc);
        el.kiosk = !!o?.kiosk;
        return el;
      },
      locale: () => locale(),
      // Only pages of the current project: "d/<slug>", "e/<entry>", "board" …
      open(path: string) {
        const rest = String(path).replace(/^\/+/, "");
        if (!/^[A-Za-z0-9_\-\/?=&.%]*$/.test(rest) || rest.includes("..")) return;
        navigate(`/p/${project()}/${rest}`);
      },
      // The whiteboard's own clipboard format; pasting checks the elements like any paste.
      copyToWhiteboard: (elements: unknown[]) => navigator.clipboard.writeText(CLIP_PREFIX + JSON.stringify(Array.isArray(elements) ? elements : [])),
    },
    commands: {
      add(cmd: Command) {
        const p = project();
        pluginCommands.set([...pluginCommands.get().filter((c) => !(c.plugin === pluginId && c.id === cmd.id)), { ...cmd, plugin: pluginId, project: p }]);
      },
    },
    // A real SVG element: plugins bundle their own Lit, and templates or
    // directives of the host's Lit do not render there.
    icons: { render: (name: string, size = 16) => iconElement(pascal(name), size) },
  };
}

async function load(p: ProjectPlugin): Promise<PluginDef | undefined> {
  const key = `${p.id}@${p.version}`;
  if (!loaded.has(key)) {
    loaded.set(key, (async () => {
      try {
        const mod = await import(/* @vite-ignore */ p.frontend!);
        const def: PluginDef = mod.default ?? {};
        const sdk = makeSdk(p.id);
        sdks.set(p.id, sdk);
        for (const [tag, ctor] of Object.entries(def.elements ?? {})) {
          if (!tagRe.test(tag) || customElements.get(tag)) continue;
          // Inject the SDK before the element connects.
          customElements.define(tag, class extends (ctor as unknown as { new (): HTMLElement }) {
            constructor() {
              super();
              (this as unknown as { sdk: unknown }).sdk = sdk;
            }
          });
        }
        await def.onReady?.(sdk);
        return def;
      } catch (e) {
        console.warn(`plugin ${p.id} failed to load`, e);
        return undefined;
      }
    })());
  }
  return loaded.get(key)!;
}

let current = "";

/** Loads the plugins of a project (call when the project changes). */
export async function loadProjectPlugins(slug: string) {
  if (slug === current) return;
  current = slug;
  pluginCommands.set([]);
  pluginViews.set({});
  pluginTabs.set([]);
  pluginScreens.set([]);
  pluginDocActions.set([]);
  void loadPluginBlocks(slug, true);
  void loadPluginDocTypes(slug, true);
  const list = await api<ProjectPlugin[]>("GET", `/projects/${slug}/plugins`).catch(() => [] as ProjectPlugin[]);
  const views: Record<string, string[]> = {};
  const enabled = (list ?? []).filter((x) => x.enabled && x.frontend);
  // Ids are unique per project: the first plugin wins.
  const uniq = <T extends { id: string }>(xs: T[]) => xs.filter((x, i) => xs.findIndex((y) => y.id === x.id) === i);
  pluginDocActions.set(uniq(enabled.flatMap((p) => (p.documentActions ?? []).map((a) => ({ ...a, plugin: p.id })))));
  for (const p of enabled) {
    const def = await load(p);
    if (current !== slug) return;
    if (def) {
      // Tabs and screens show once their elements exist.
      pluginTabs.set(uniq([...pluginTabs.get(), ...(p.tabs ?? []).filter((x) => tagRe.test(x.element)).map((x) => ({ ...x, plugin: p.id }))]));
      pluginScreens.set(uniq([...pluginScreens.get(), ...(p.screens ?? []).filter((x) => tagRe.test(x.element)).map((x) => ({ ...x, plugin: p.id }))]));
    }
    for (const [kind, tag] of Object.entries(def?.views ?? {})) {
      // Own kinds and core kinds; the element decides whether an entry is its business.
      // "*": the element shows on every entry's page (e.g. where it is on a floor plan).
      if (tagRe.test(tag) && customElements.get(tag) && (kind === "*" || /^[a-z][a-z0-9_]{0,39}$/.test(kind))) (views[kind] ??= []).push(tag);
    }
  }
  pluginViews.set(views);
}

/** Forget the loaded project (e.g. after enabling a plugin). */
export function reloadProjectPlugins() {
  const slug = current;
  current = "";
  if (slug) void loadProjectPlugins(slug);
}
