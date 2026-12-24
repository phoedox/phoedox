import { hasKey, t, type Key } from "./i18n";

/** Error returned by the API: translate via key + params, never show `error`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly key: string,
    readonly params: Record<string, unknown> = {},
  ) {
    super(code);
  }

  /** The translated message for the current locale. */
  get text(): string {
    if (hasKey(this.key)) return t(this.key as Key, this.params);
    const generic = `error.${this.code}`;
    return hasKey(generic) ? t(generic as Key) : t("error.unknown");
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Phoedox": "1", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network", "error.network");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.code ?? "unknown", data.key ?? "error.unknown", data.params ?? {});
  return data as T;
}

/** Sends a raw body (pictures). */
export async function apiRaw<T = unknown>(method: string, path: string, body: Blob): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { method, credentials: "same-origin", headers: { "Content-Type": body.type || "application/octet-stream", "X-Phoedox": "1" }, body });
  } catch {
    throw new ApiError(0, "network", "error.network");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.code ?? "unknown", data.key ?? "error.unknown", data.params ?? {});
  return data as T;
}

export interface User {
  /** Version of the profile picture ("" or missing = none). */
  avatar?: string;
  id: string; email: string; name: string; isAdmin: boolean; disabled: boolean;
  locale: "" | "de" | "en"; hasPassword: boolean; secondFactor?: boolean; createdAt: string; lastLoginAt: string | null;
}
export interface Instance { version: string; domain: string; passwordReset: boolean; signup?: boolean; termsUrl?: string; privacyUrl?: string; oidc?: { name: string }; homeassistant?: boolean; org?: { id: string; slug: string; name: string; logo?: string } }
export interface Grant { id: string; clientId: string; clientName: string; clientUri?: string; createdAt: string; lastUsedAt: string | null; access: "read" | "write"; projects: string[] | null; scope?: string }
export interface LinkInfo { purpose: "invite" | "reset"; email: string; name: string; expiresAt: string }
export interface LinkResult { user: User; purpose: "invite" | "reset"; link: string; mailed: boolean; expiresAt: string }
/** Minimum password length, same as the server (auth.MinPasswordLen). */
export const minPasswordLength = 10;
export type ProjectFeature = "decisions" | "graph" | "model" | "files" | "calendar" | "health";
export const projectFeatures: readonly ProjectFeature[] = ["decisions", "graph", "model", "files", "calendar", "health"];
/** Whether a project has an optional tab switched on. */
export const hasFeature = (p: { features?: string[] } | null | undefined, f: ProjectFeature) => !!p?.features?.includes(f);
export interface Project {
  id: string; slug: string; name: string; short: string; description: string;
  primaryColor: string; aiWriteMode: "off" | "read" | "suggest" | "direct";
  /** Main language of the content ("" = not multilingual) and further languages (ADR-0028). */
  mainLocale: string; locales: string[];
  /** Optional tabs switched on (ADR-0032). */
  features: ProjectFeature[];
  /** Version of the project image (missing = none; the short name is shown). */
  image?: string;
  /** Folder path → language → the folder's name in that language. */
  categoryNames?: Record<string, Record<string, string>>;
  /** Folders created without pages (empty folders); folders with pages come from the pages. */
  folders?: string[];
  /** Position of folders among the pages of their parent folder (path -> position). */
  folderOrder?: Record<string, number>;
  /** owner | editor | reader | visitor (public project, not a member, ADR-0100) | doc (only single documents shared) */
  role: string;
  /** private | org | public (ADR-0100); maxVisibility is the organization's cap. */
  visibility?: string; maxVisibility?: string;
  /** Pages hide comments or attachments by default (ADR-0126). */
  commentsOff?: boolean; attachmentsOff?: boolean;
  /** Rights only from being a system admin, not from a membership. */
  adminAccess?: boolean;
  orgId?: string; orgName?: string;
}
export interface Org { id: string; slug: string; name: string; usageType: "commercial" | "noncommercial"; aiEnabled: boolean; quotaMb: number; createdAt: string; role?: "admin" | "member"; discoveryOff?: boolean; appDomainAllowed?: boolean; maxVisibility?: "public" | "org" }
export interface OrgMember { userId: string; email: string; name: string; role: string; avatar?: string }
export interface Group { id: string; orgId: string; name: string; oidcGroup: string; members: OrgMember[] }
export interface OrgDetail extends Org { members: OrgMember[]; groups: Group[] }
/** Who can read a project (ADR-0100). */
export interface VisibilityView { visibility: string; effective: string; choices: string[]; capped?: boolean; publicOff?: boolean }

export interface Member { userId: string; email: string; name: string; role: string; expiresAt: string | null; customRole?: string; customRoleName?: string; avatar?: string }
export interface ProjectGroup { groupId: string; name: string; role: string; customRole?: string; customRoleName?: string; avatar?: string }
export interface DocGrant { id: string; userId?: string; groupId?: string; name: string; email?: string; role: "reader" | "editor"; createdAt: string }
export interface DocSharing { restricted: boolean; grants: DocGrant[] }
export interface ShareLink { id: string; projectId: string; documentId?: string; label: string; createdBy: string; createdAt: string; expiresAt: string | null; lastUsedAt: string | null; token?: string }
/** Address of a share link (the token is only known right after creating it). */
export const shareURL = (token: string) => `${location.origin}/s/${token}`;
export interface Doc {
  id: string; projectId: string; type: "markdown" | "adr" | "link" | "board" | "whiteboard" | "app" | "calendar" | "variants" | (string & {}); slug: string; title: string; parentId?: string;
  category: string; position: number; version: number; updatedAt: string; content?: any;
  /** Decisions only: per-project number, never reused. */
  number?: number;
  /** Own number from another system (e.g. "D-640"); links and search find it too. */
  extRef?: string;
  /** Visible only to owners and people or groups it is shared with. */
  restricted?: boolean;
  /** The requesting user's role for this page. */
  role?: string;
  /** Multilingual projects: language shown, the shown translation (none = main language) and all translations. */
  locale?: string;
  translation?: TranslationMeta;
  translations?: TranslationMeta[];
}
/** Task boards (ADR-0030): a board document holds its columns; tasks are its cards. */
export interface BoardColumn { id: string; name: string; done?: boolean }
export interface Board { description?: string; columns: BoardColumn[] }
export interface Task {
  id: string; projectId: string; boardId: string; column: string; position: number; title: string; description: string;
  assigneeId?: string; assigneeName?: string; assigneeText?: string; assigneeAvatar?: string; due?: string; priority: number; labels: string[];
  createdBy: string; createdAt: string; updatedAt: string; doneAt?: string; boardSlug?: string; boardTitle?: string; minutes?: number;
  /** Commits, pull requests and releases of the card (ADR-0063). */
  codeLinks?: CodeLink[];
  /** Pages, decisions and other documents linked to the card (ADR-0064). */
  documents?: TaskDoc[];
  /** The feedback topic behind the card and its new reports since it was linked. */
  feedback?: { topicId: string; title: string; reports: number; new: number };
  /** The card's checklist. */
  subtasks?: Subtask[];
}
export interface Subtask { id: string; title: string; done?: boolean; due?: string }
export interface TaskDoc { id: string; slug: string; title: string; type: Doc["type"]; number?: number }
/** A GitHub or Gitea/Forgejo repository connected to a project. */
export interface CodeRepo { id: string; provider: "github" | "gitea"; webUrl: string; owner: string; name: string; tokenVar?: string; lastCheck?: string; lastError?: string }
export interface CodeLink { id: string; taskId: string; repoId: string; repo: string; kind: "commit" | "release" | "pull"; ref: string; title?: string; url?: string; at?: string; auto?: boolean }
export interface CodeItem { kind: string; ref: string; title: string; url: string; at?: string; prerelease?: boolean }
export interface TranslationMeta { documentId: string; locale: string; title: string; sourceVersion: number; machine: boolean; original?: boolean; updatedAt: string }
export interface TranslationInfo extends TranslationMeta { content?: any; outdated: boolean; mainVersion: number }
/** A draft of a Markdown page (ADR-0027); shared by everyone editing it. */
export interface DraftParticipant { actor: string; name: string; ai?: boolean }
export interface DraftInfo {
  documentId: string; slug?: string; baseVersion: number; title: string; category: string; markdown: string;
  startedAt: string; updatedAt: string; participants: DraftParticipant[]; startedBy: DraftParticipant; updatedBy: DraftParticipant;
  /** The published page changed after the draft started. */
  outdated: boolean;
  /** The caller may publish or cancel. */
  canEnd: boolean;
  /** Approval workflow (ADR-0042): editors request a review, owners publish. */
  approval?: boolean;
  canPublish?: boolean;
  /** Four-eyes approval (ADR-0093): a second person publishes; wroteIt = the caller changed the draft. */
  fourEyes?: boolean;
  wroteIt?: boolean;
  reviewBy?: DraftParticipant;
  reviewAt?: string | null;
  reviewNote?: string;
  /** The pull request (or branch) the draft belongs to. */
  code?: { repo: string; pr?: number; branch?: string; url?: string };
}
export type DecisionStatus = "proposed" | "accepted" | "rejected" | "deprecated" | "partially_superseded" | "superseded";
export const decisionStatuses: readonly DecisionStatus[] = ["proposed", "accepted", "rejected", "deprecated", "partially_superseded", "superseded"];
export interface Decision {
  id: string; ref: string; number: number; extRef?: string; slug: string; title: string; status: DecisionStatus; date?: string;
  category?: string; supersedes?: string; supersedesPartly?: boolean; supersedesScope?: string; supersededBy?: string; partlySupersededBy?: string[];
  version: number; updatedAt: string;
  /** Number of options of an open decision; needsOptions: the last answer was "nothing fits". */
  options?: number; needsOptions?: boolean;
}
/** An option of a proposed decision (ADR-0062). */
export interface DecisionOption { id?: string; title: string; description?: string }
/** An answer to a proposed decision: an option id or "none". */
export interface DecisionResponse { choice: string; choices?: string[]; option?: string; comment?: string; changed?: boolean; by: string; byId?: string; at: string }
/** Formats a decision number like the server: ADR-0007. */
export const adrRef = (n: number) => `ADR-${String(n).padStart(4, "0")}`;
export interface Hit {
  type: "document" | "entity" | "file" | "task"; projectId: string; projectSlug: string; projectName: string;
  id: string; slug: string; title: string; kind: string; snippet?: string;
  /** Set when the match is in a translation (language code). */
  locale?: string;
  /** The query with typos corrected, when the query as typed found nothing. */
  corrected?: string;
}
/** Snippet markers from the server around matches. */
export const MARK_START = "\uE000";
export const MARK_END = "\uE001";
export interface Favorite { documentId: string; personal: boolean; position: number }
export interface Entity { id: string; kind: string; slug: string; name: string; attrs: Record<string, unknown>; source?: string; updatedAt?: string }
export interface Edge {
  id: string; from: string; rel: string; to: string; fromName: string; toName: string;
  fromSlug?: string; toSlug?: string; fromKind?: string; toKind?: string; attrs?: Record<string, unknown>;
}
export interface Suggestion { id: string; actor: string; op: string; summary: string; status: string; createdAt: string }
export interface Token { id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null; access: "read" | "write"; projects: string[] | null }

export interface LicenseStatus { required: boolean; valid: boolean; plan?: string; expires?: string; trialEnd?: string; problem?: string; hint?: string }
export interface PluginInfo {
  id: string; version: string; name: string; sha256: string; size: number; source: "store" | "upload"; signedBy: string; signed: boolean;
  enabled: boolean; recall: "" | "warning" | "critical"; recallNote?: string; latest?: string; installedAt: string; updatedAt: string;
  description?: string; permissions: string[]; kinds: string[]; tools: string[]; events: string[]; secrets: string[];
  /** Tile and logo (ADR-0090). */
  icon?: string; category?: string; logo?: string; logoDark?: string;
  frontend: boolean; backend: boolean; criticalPath: boolean; license: LicenseStatus; projects: number; problem?: "manifest" | "incompatible"; needs?: string;
}
export interface CatalogEntry {
  id: string; name: string; version: string; summary: string; author: string; verified: boolean; icon?: string;
  category?: string; logo?: string; logoDark?: string;
  /** Domain a verified author proved to the store. */
  authorDomain?: string;
  /** Average of the store's ratings (1–5) and their number. */
  rating?: number;
  ratings?: number;
  channel?: "stable" | "beta";
  /** When the store approved this version (RFC 3339). */
  published?: string;
  permissions: string[]; sha256: string; recall?: string; recallNote?: string; installed?: string;
}
/** Label and description of a plugin page or importer in another language. */
export interface PluginTexts { label?: string; description?: string }
/** A page template of an active plugin (ADR-0098). */
export interface PluginPageInfo {
  plugin: string; id: string; label: string; description?: string; icon?: string; template: string;
  i18n?: Record<string, PluginTexts>;
  /** Entry kinds the template asks for ({{entity:<kind>}}). */
  kinds?: string[];
  /** Addresses of the plugin's preview pictures (light, dark). */
  preview?: string; previewDark?: string;
}
/** An import dialog entry of an active plugin (ADR-0098). */
export interface PluginImporterInfo {
  plugin: string; pluginName?: string; id: string; label: string; description?: string; icon?: string; accept?: string[]; sources: string[];
  i18n?: Record<string, PluginTexts>;
}
export interface PluginCollection { slug: string; title: string; description: string; plugins: string[] }
export interface ProjectPlugin {
  id: string; name: string; version: string; description?: string; enabled: boolean; permissions?: string[];
  kinds: string[]; tools: string[]; frontend?: string; secrets?: Record<string, boolean>; lastRun: string | null; lastError?: string;
  problem?: string; recall?: string;
  icon?: string; category?: string; logo?: string; logoDark?: string;
  /** Tabs, full-screen views and document actions of the plugin (ADR-0087), when enabled here. */
  tabs?: PluginUIDef[]; screens?: PluginUIDef[]; documentActions?: PluginDocActionDef[];
  /** The plugin's options in this project and their values (owners). */
  settings?: PluginSetting[]; settingValues?: Record<string, unknown>;
}
export interface PluginUIDef { id: string; label: string; description?: string; icon?: string; element: string; i18n?: Record<string, { label?: string; description?: string }> }
export interface PluginDocActionDef { id: string; label: string; icon?: string; screen: string; i18n?: Record<string, { label?: string }> }
export interface PluginSetting {
  name: string; type: "boolean" | "string" | "integer" | "number"; title?: string; description?: string;
  enum?: string[]; default?: unknown; minimum?: number; maximum?: number;
  i18n?: Record<string, { title?: string; description?: string; enum?: Record<string, string> }>;
}
export interface PluginLog { time: string; level: string; msg: string }
