// Plugin document types (ADR-0087): types of documents a project's plugins
// add. The plugin's element shows and edits a document; its content is a
// JSON object the server stores and the plugin's backend checks.
import { signal } from "@lit-labs/signals";
import { api } from "./api";
import { locale } from "./i18n";

export interface PluginDocType {
  type: string; label: string; description?: string; icon?: string;
  i18n?: Record<string, { label?: string; description?: string }>;
  plugin: string; version: string; element: string; frontend: string;
  /** The element uses the full width of the page. */
  wide?: boolean;
  /** Edited in a shared draft (live editing, review). */
  drafts?: boolean;
}

/** The document types of the core; every other type comes from a plugin. */
export const coreDocTypes = ["markdown", "adr", "link", "board", "whiteboard", "app", "calendar"];

export const isPluginDocType = (type: string) => !!type && !coreDocTypes.includes(type);

/** type -> info for the current project. */
export const pluginDocTypes = signal<Map<string, PluginDocType>>(new Map());
let loadedFor = "";

export async function loadPluginDocTypes(project: string, force = false) {
  if (!force && loadedFor === project) return;
  loadedFor = project;
  const list = await api<PluginDocType[]>("GET", `/projects/${project}/plugin-doc-types`).catch(() => [] as PluginDocType[]);
  if (loadedFor !== project) return;
  pluginDocTypes.set(new Map((list ?? []).map((d) => [d.type, d])));
}

export function pluginDocType(type: string): PluginDocType | undefined {
  return pluginDocTypes.get().get(type);
}

/** The name of a document type: the core's own, else the plugin's in the reader's language. */
export function docTypeLabel(type: string, core: (key: string) => string): string {
  const d = pluginDocType(type);
  return d ? docTypeTexts(d).label : core(`doc.type.${type}`);
}

/** Label and description in the reader's language. */
export function docTypeTexts(d: PluginDocType): { label: string; description: string } {
  const tx = d.i18n?.[locale()] ?? {};
  return { label: tx.label || d.label, description: tx.description || d.description || "" };
}
