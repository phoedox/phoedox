import { LitElement, css, html, nothing } from "lit";
import { ApiError, api, type Doc, type DraftInfo } from "../api";
import { userColor } from "../collab";
import { connectLiveJson, type Json, type LiveJson, type LivePeer, type Status } from "../live-json";
import { locale, t } from "../i18n";
import { icon } from "../icon";
import { docTypeTexts, loadPluginDocTypes, pluginDocType } from "../plugin-docs";
import { reloadProjectPlugins } from "../plugin-host";
import { currentProject, currentUser } from "../state";
import "./review-actions";
import { base } from "./shared";
import { toast } from "./toasts";

type DocResult = { applied: boolean; document?: Doc; suggestion?: unknown };

/**
 * A document of a plugin's type (ADR-0087): the plugin's element shows it.
 * The element gets project, doc, content (the JSON object), editable and
 * locale; it sends changes as a "phx-change" event with {content}, which
 * is saved after a short pause (the server lets the plugin check it).
 *
 * Types with "drafts" are edited in the shared draft (ADR-0027): "Edit"
 * opens or joins it, several people edit live (live-json.ts), and the
 * element also gets editing and peers (others' name, color and cursor; it
 * shares its own pointer with a "phx-cursor" event {cursor}). Publishing
 * makes the draft the document.
 */
export class PhxPluginDoc extends LitElement {
  static properties = {
    project: {}, doc: { attribute: false }, editable: { type: Boolean }, draft: { attribute: false }, state: { state: true }, moved: { state: true }, busy: { state: true },
    editing: { state: true }, peers: { state: true }, status: { state: true }, liveSaving: { state: true }, error: { state: true },
    // How many plugin document types the page knows: they can arrive after the document.
    types: { attribute: "data-types" },
  };
  static styles = [base, css`
    :host { display: block; }
    .missing { border: 1px dashed var(--line); border-radius: calc(var(--radius) * 1.25); padding: 18px; display: grid; gap: 6px; justify-items: start; background: var(--surface); }
    .saving { font-size: 12.5px; color: var(--muted); margin-top: 6px; min-height: 1.2em; }
    .bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 10px; }
    .bar .spacer { flex: 1; }
    .state { font-size: 12.5px; color: var(--muted); }
    .error { font-size: 12.5px; color: var(--bad); }
    .avatars { display: flex; gap: 3px; }
    .avatars span { width: 24px; height: 24px; border-radius: 50%; color: var(--on-color); font-size: 10.5px; font-weight: 600; display: grid; place-items: center; }
    .notice { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; border: 1px solid var(--line); border-left: 3px solid var(--signal);
      border-radius: var(--radius); padding: 8px 12px; margin-bottom: 10px; background: var(--surface); font-size: 13.5px; }
  `];
  project = "";
  doc?: Doc;
  editable = false;
  /** waiting | ready | missing */
  state = "waiting";
  /** The plugin a moved document type needs (ADR-0088), when it is not active here. */
  moved?: { plugin: string; installed: boolean; store: boolean };
  busy = false;
  /** The open draft (from the page view), for types with drafts. */
  draft?: DraftInfo;
  /** In the live draft session. */
  editing = false;
  peers: LivePeer[] = [];
  status: Status = "connecting";
  liveSaving = false;
  error = "";
  types = "";
  private live?: LiveJson;
  private ended = false;
  private el?: HTMLElement;
  private timer = 0;
  private pending?: Record<string, unknown>;
  private saving = false;

  private get drafts() {
    return !!(this.doc && pluginDocType(this.doc.type)?.drafts);
  }

  async updated(changed: Map<string, unknown>): Promise<void> {
    if (this.el && (changed.has("peers") || changed.has("editing"))) Object.assign(this.el, { peers: this.peers, editing: this.editing });
    // The types of the project's plugins arrived after the document: show it now.
    const late = changed.has("types") && this.state === "missing" && !!this.doc && !!pluginDocType(this.doc.type);
    if (!changed.has("doc") && !changed.has("editable") && !late) return;
    if (this.editing) return; // the live session owns the content
    const d = this.doc;
    if (!d) return;
    const info = pluginDocType(d.type);
    if (!info) {
      this.state = "missing";
      this.moved = (await api<{ plugin: string; installed: boolean; store: boolean }>("GET", `/projects/${this.project}/plugin-doc-types/${encodeURIComponent(d.type)}/missing`).catch(() => undefined)) ?? undefined;
      return;
    }
    const ok = await Promise.race([customElements.whenDefined(info.element).then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 8000))]);
    if (!ok) {
      this.state = "missing";
      return;
    }
    const host = this.renderRoot.querySelector(".host");
    if (!host) {
      this.state = "ready";
      await this.updateComplete;
      return this.updated(changed);
    }
    if (!this.el || this.el.localName !== info.element) {
      host.replaceChildren();
      this.el = document.createElement(info.element);
      this.el.addEventListener("phx-change", (e) => this.changed((e as CustomEvent<{ content: Record<string, unknown> }>).detail?.content));
      this.el.addEventListener("phx-cursor", (e) => this.live?.setCursor((e as CustomEvent<{ cursor?: unknown }>).detail?.cursor));
      host.append(this.el);
    }
    // Types with drafts are edited only in the live draft.
    Object.assign(this.el, { project: this.project, doc: d, content: d.content ?? {}, editable: this.editable && !this.drafts, editing: false, peers: [], locale: locale() });
    this.state = "ready";
  }

  private changed(content?: Record<string, unknown>) {
    if (!this.editable || !content || typeof content !== "object") return;
    if (this.drafts) {
      if (this.editing && this.live) {
        this.live.apply(content as Json);
        if (this.el) Object.assign(this.el, { content });
      }
      return;
    }
    this.pending = content;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.save(), 600);
  }

  private async save() {
    if (this.saving || !this.pending || !this.doc) return;
    const content = this.pending;
    this.pending = undefined;
    this.saving = true;
    this.requestUpdate();
    try {
      const r = await api<DocResult>("PATCH", `/projects/${this.project}/documents/${this.doc.id}`, { content, expectVersion: this.doc.version });
      if (r.document) {
        this.doc = r.document;
        if (this.el) Object.assign(this.el, { doc: r.document, content: r.document.content ?? {} });
      } else if (r.suggestion) toast(t("plugindoc.suggested"));
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    } finally {
      this.saving = false;
      this.requestUpdate();
      if (this.pending) void this.save();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.pending) void this.save();
    const live = this.live;
    this.live = undefined;
    void live?.destroy();
  }

  // ---- live draft (types with drafts) -------------------------------------

  /** Opens or joins the shared draft and starts editing. */
  async startEdit() {
    if (!this.doc || this.live) return;
    this.busy = true;
    this.error = "";
    try {
      const d = await api<DraftInfo>("POST", `/projects/${this.project}/documents/${this.doc.id}/draft`);
      this.draft = d;
      let initial: Json = {};
      try { initial = JSON.parse(d.markdown || "{}") as Json; } catch { /* empty */ }
      this.editing = true;
      this.ended = false;
      const el = this.el as (HTMLElement & { liveCollections?: string[] }) | undefined;
      if (el) Object.assign(el, { content: initial, editable: true, editing: true });
      const u = currentUser.get()!;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      this.live = connectLiveJson({
        url: `${proto}//${location.host}/rt/doc/${this.project}`, docId: this.doc.id, initial,
        collections: Array.isArray(el?.liveCollections) ? el!.liveCollections : undefined,
        user: { name: u.name, color: userColor(u.id) },
        onChange: (content) => this.el && Object.assign(this.el, { content }),
        onSave: (content) => this.saveDraft(content),
        onPeers: (p) => (this.peers = p),
        onStatus: (s) => (this.status = s),
        onSaving: (s) => (this.liveSaving = s),
        onReset: (by) => {
          // Changed outside the live session (API, AI, restore): load the draft again.
          if (this.ended || !this.doc) return;
          void api<DraftInfo>("GET", `/projects/${this.project}/documents/${this.doc.id}/draft`).then(() => {
            if (this.ended) return;
            toast(t("editor.reset", { by }));
            void this.restart();
          }, () => this.onEnded("", by));
        },
        onEnded: (reason, by) => this.onEnded(reason, by),
      });
    } catch (e) {
      this.error = e instanceof ApiError ? e.text : t("error.unknown");
      this.editing = false;
    } finally {
      this.busy = false;
    }
  }

  private async restart() {
    const live = this.live;
    this.live = undefined;
    await live?.destroy();
    this.editing = false;
    await this.startEdit();
  }

  private async saveDraft(content: Json) {
    if (this.ended || !this.doc) return;
    try {
      this.draft = await api<DraftInfo>("PUT", `/projects/${this.project}/documents/${this.doc.id}/draft`, { content });
      this.error = "";
    } catch (e) {
      if (e instanceof ApiError && e.key === "validation.draft_ended") {
        this.onEnded("", "");
        return;
      }
      this.error = e instanceof ApiError ? e.text : t("error.unknown");
      throw e;
    }
  }

  /** Leaves the live session; the page shows the published document again. */
  private async close() {
    const live = this.live;
    this.live = undefined;
    await live?.destroy();
    this.editing = false;
    this.peers = [];
    let doc = this.doc;
    if (doc) doc = await api<Doc>("GET", `/projects/${this.project}/documents/${doc.id}`).catch(() => doc);
    this.doc = undefined;
    await this.updateComplete;
    this.doc = doc;
    this.dispatchEvent(new CustomEvent("changed", { bubbles: true, composed: true }));
  }

  private onEnded(reason: string, by: string) {
    if (this.ended) return;
    this.ended = true;
    this.draft = undefined;
    if (by && by !== currentUser.get()?.name) {
      const key = reason === "published" ? "draft.ended_published" : reason === "deleted" ? "draft.ended_deleted" : reason === "cancelled" ? "draft.ended_cancelled" : "draft.ended";
      toast(t(key, { by }));
    }
    void this.close();
  }

  private async publish() {
    if (!this.doc) return;
    if (this.peers.length && !confirm(t("plan.publish_confirm", { names: this.peers.map((p) => p.name).join(", ") }))) return;
    this.busy = true;
    try {
      await this.live?.flush();
      this.ended = true;
      await api("POST", `/projects/${this.project}/documents/${this.doc.id}/draft/publish`);
      this.draft = undefined;
      toast(t("plugindoc.published"));
      await this.close();
    } catch (e) {
      this.ended = false;
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  private async discard() {
    if (!this.doc || !confirm(t("plugindoc.discard_confirm"))) return;
    this.busy = true;
    try {
      this.ended = true;
      await api("DELETE", `/projects/${this.project}/documents/${this.doc.id}/draft`);
      this.draft = undefined;
      toast(t("draft.cancelled_toast"));
      await this.close();
    } catch (e) {
      this.ended = false;
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    } finally {
      this.busy = false;
    }
  }

  /** Ctrl/⌘+Z and +Y (or +Shift+Z) undo and redo in the live draft. */
  private onKey = (e: KeyboardEvent) => {
    if (!this.editing || !this.live || !(e.ctrlKey || e.metaKey)) return;
    const tag = (e.composedPath()[0] as HTMLElement | undefined)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return; // the field's own undo
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) this.live.undo();
    else if (k === "y" || (k === "z" && e.shiftKey)) this.live.redo();
    else return;
    e.preventDefault();
  };

  /** The bar above a document with drafts: edit, or the live session's controls. */
  private draftBar() {
    if (!this.drafts || !this.editable || this.state !== "ready") return nothing;
    if (!this.editing) {
      const d = this.draft;
      if (d) {
        return html`<div class="notice" role="note"><span>${icon("FilePen", 15)} ${t("plan.draft_open", { names: d.participants.map((p) => p.name).join(", ") })}</span>
          <button ?disabled=${this.busy} @click=${() => this.startEdit()}>${icon("PenTool", 14)} ${t("draft.continue")}</button></div>`;
      }
      return html`<div class="bar"><span class="spacer"></span>${this.error ? html`<span class="error" role="alert">${this.error}</span>` : nothing}
        <button class="ghost" ?disabled=${this.busy} @click=${() => this.startEdit()}>${icon("PenTool", 14)} ${t("plugindoc.edit")}</button></div>`;
    }
    const state = this.status !== "connected" ? t(this.status === "connecting" ? "editor.connecting" : "editor.disconnected") : this.liveSaving ? t("editor.saving") : t("editor.saved");
    return html`<div class="bar">
      <button class="ghost icon" title=${t("editor.undo")} aria-label=${t("editor.undo")} @click=${() => this.live?.undo()}>${icon("Undo2", 15)}</button>
      <button class="ghost icon" title=${t("editor.redo")} aria-label=${t("editor.redo")} @click=${() => this.live?.redo()}>${icon("Redo2", 15)}</button>
      <span class="spacer"></span>
      ${this.peers.length ? html`<span class="avatars" title=${t("editor.peers", { names: this.peers.map((p) => p.name).join(", ") })}>
        ${this.peers.map((p) => html`<span style="background:${p.color}">${p.name.slice(0, 2).toUpperCase()}</span>`)}</span>` : nothing}
      <span class="state" role="status">${state}</span>
      ${this.error ? html`<span class="error" role="alert">${this.error}</span>` : nothing}
      <button class="ghost" ?disabled=${this.busy} @click=${() => this.close()} title=${t("plan.leave_hint")}>${t("plan.leave")}</button>
      ${this.draft?.canEnd !== false ? html`<button class="ghost danger" ?disabled=${this.busy} @click=${this.discard}>${t("plan.discard_button")}</button>
        <phx-review-actions .project=${this.project} .doc=${this.doc?.id ?? ""} .draft=${this.draft} @draft-changed=${(e: CustomEvent) => (this.draft = e.detail)}></phx-review-actions>
        ${this.draft?.canPublish ?? true ? html`<button ?disabled=${this.busy} @click=${this.publish}>${icon("Check", 14)} ${this.draft?.reviewBy ? t("review.approve") : t("plan.publish")}</button>` : nothing}` : nothing}
    </div>`;
  }

  /** A document type that moved into a plugin which is not active here: owners enable it, admins install it. */
  private movedView(m: { plugin: string; installed: boolean; store: boolean }) {
    const owner = currentProject.get()?.slug === this.project && currentProject.get()?.role === "owner";
    const admin = !!currentUser.get()?.isAdmin;
    let action = "", hint = "";
    if (m.installed && owner) action = "enable";
    else if (!m.installed && admin && m.store) action = "install";
    else if (!m.installed && admin) hint = t("plugin_block.upload_hint");
    else if (m.installed) hint = t("plugin_block.ask_owner");
    else hint = t("plugin_block.ask_admin");
    const run = async () => {
      this.busy = true;
      try {
        if (action === "install") await api("POST", "/admin/plugins/install", { id: m.plugin });
        await api("PUT", `/projects/${this.project}/plugins/${m.plugin}`, { enabled: true });
        reloadProjectPlugins();
        await loadPluginDocTypes(this.project, true);
        this.moved = undefined;
        this.state = "waiting";
        const d = this.doc;
        this.doc = undefined;
        await this.updateComplete;
        this.doc = d;
      } catch (err) {
        toast(err instanceof ApiError ? err.text : t(action === "install" ? "plugin_block.install_failed" : "plugin_block.failed"), "error");
      } finally {
        this.busy = false;
      }
    };
    return html`<div class="missing" role="note">${icon("Puzzle", 18)}<b>${t("plugin_block.needs", { plugin: m.plugin })}</b>
      ${hint ? html`<span class="muted">${hint}</span>` : nothing}
      ${action ? html`<button ?disabled=${this.busy} @click=${run}>${t(action === "enable" ? "plugin_block.enable" : "plugin_block.install")}</button>` : nothing}
      <span class="muted">${t("plugindoc.moved_kept")}</span></div>`;
  }

  render() {
    const d = this.doc;
    if (!d) return nothing;
    if (this.state === "missing" && this.moved) return this.movedView(this.moved);
    if (this.state === "missing") {
      const info = pluginDocType(d.type);
      return html`<div class="missing">${icon("Puzzle", 18)}<b>${t("plugindoc.missing_title")}</b>
        <span class="muted">${info ? t("plugindoc.not_loaded", { label: docTypeTexts(info).label }) : t("plugindoc.missing", { type: d.type })}</span></div>`;
    }
    return html`${this.draftBar()}<div class="host" @keydown=${this.onKey}></div>${this.editable && !this.drafts ? html`<div class="saving" aria-live="polite">${this.saving ? t("plugindoc.saving") : ""}</div>` : ""}`;
  }
}
customElements.get("phx-plugin-doc") || customElements.define("phx-plugin-doc", PhxPluginDoc);
