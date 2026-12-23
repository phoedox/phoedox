import { LitElement, css, html, nothing } from "lit";
import { ApiError, api } from "../api";
import { t, type Key } from "../i18n";
import { icon } from "../icon";
import { confirmIdentity } from "./confirm-identity";
import { scard, settingsUI, srow, sswitch } from "./settings-ui";
import { base } from "./shared";
import { toast } from "./toasts";

/** A file in the safe storage (never with its content). */
interface SafeFile {
  id: string;
  name: string;
  description?: string;
  mime?: string;
  size: number;
  sha256: string;
  keyKind?: string;
  publicKey?: string;
  org?: boolean;
  canManage: boolean;
  updatedAt: string;
}

/** An AI session's request, or a running approval. */
interface SafeRequest {
  id: string;
  fileId: string;
  fileName: string;
  userName: string;
  client: string;
  project?: string;
  scope: "use" | "read";
  reason?: string;
  status: "pending" | "approved";
  expiresAt?: string;
  createdAt: string;
}

interface SafeListing {
  files: SafeFile[];
  requests: SafeRequest[];
  canApprove: boolean;
  editorsApprove: boolean;
  canSetEditors: boolean;
}

const MAX = 256 * 1024;

function toBase64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function size(n: number) {
  return n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;
}

const err = (e: unknown) => toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");

/**
 * The safe storage of a project or an organization (ADR-0121): secret
 * files sealed on the server. People confirm it is them before they
 * download or delete a file or approve an AI request.
 */
export class PhxSafeStorage extends LitElement {
  static properties = { scope: {}, owner: {}, data: { state: true }, busy: { state: true }, paste: { state: true } };
  scope: "project" | "org" = "project";
  owner = "";
  data?: SafeListing;
  busy = false;
  paste = false;
  private loaded = "";

  static styles = [base, settingsUI, css`
    :host { display: block; }
    .slist > .item { grid-template-columns: auto minmax(0, 1fr) auto; }
    .ico-box { width: 34px; height: 34px; border-radius: var(--radius); display: grid; place-items: center; background: var(--surface2); color: var(--muted); }
    .ico-box.key { color: var(--accent); }
    .acts { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .chip { font-size: 11.5px; padding: 1px 7px; border-radius: 99px; border: 1px solid var(--line); color: var(--muted); margin-left: 6px; }
    .t .why { display: block; color: var(--fg); font-size: 13px; margin-top: 2px; }
    details { margin-top: 4px; }
    details summary { cursor: pointer; color: var(--muted); font-size: 12.5px; }
    details pre { font: 11.5px var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; background: var(--surface2); padding: 8px; border-radius: calc(var(--radius) * 0.75); margin: 6px 0 0; }
    form.up { display: grid; gap: 10px; padding: 14px 18px 16px; }
    form.up .row { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; }
    label.opt { display: inline-flex; gap: 6px; align-items: center; font-size: 13.5px; cursor: pointer; }
    textarea { min-height: 120px; font: 12.5px var(--font-mono); }
    .empty { color: var(--muted); font-size: 13.5px; padding: 0 18px 16px; margin: 0; }
    .pending { border-left: 3px solid var(--signal); }
  `];

  private get base() {
    return this.scope === "org" ? `/orgs/${encodeURIComponent(this.owner)}/safe-storage` : `/projects/${encodeURIComponent(this.owner)}/safe-storage`;
  }

  updated() {
    const key = `${this.scope}:${this.owner}`;
    if (this.owner && key !== this.loaded) {
      this.loaded = key;
      void this.load();
    }
  }

  private async load() {
    try {
      this.data = await api<SafeListing>("GET", this.base);
    } catch (e) {
      err(e);
    }
  }

  private async upload(e: SubmitEvent) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const f = new FormData(form);
    const file = f.get("file");
    let content = "";
    let name = String(f.get("name") ?? "").trim();
    let mime = "";
    if (this.paste) {
      const text = String(f.get("text") ?? "");
      if (!text.trim()) return;
      content = toBase64(new TextEncoder().encode(text).buffer as ArrayBuffer);
    } else if (file instanceof File && file.size) {
      if (file.size > MAX) {
        toast(t("validation.safe_too_large", { max: 256 }), "error");
        return;
      }
      content = toBase64(await file.arrayBuffer());
      name ||= file.name;
      mime = file.type;
    } else return;
    this.busy = true;
    try {
      await api("POST", this.base, { name, description: String(f.get("description") ?? ""), mime, content });
      toast(t("safe.stored"));
      form.reset();
      await this.load();
    } catch (e) {
      err(e);
    } finally {
      this.busy = false;
    }
  }

  private async download(x: SafeFile) {
    if (!(await confirmIdentity())) return;
    try {
      const r = await api<{ name: string; mime: string; content: string }>("POST", `/safe-storage/${x.id}/content`, {});
      const bin = Uint8Array.from(atob(r.content), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bin], { type: r.mime || "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = r.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      err(e);
    }
  }

  private async removeFile(x: SafeFile) {
    if (!confirm(t("safe.delete_confirm", { name: x.name }))) return;
    if (!(await confirmIdentity())) return;
    try {
      await api("DELETE", `/safe-storage/${x.id}`, {});
      toast(t("safe.deleted"));
      await this.load();
    } catch (e) {
      err(e);
    }
  }

  private async decide(r: SafeRequest, action: "approve" | "deny" | "revoke", minutes = 0) {
    if (action === "approve" && !(await confirmIdentity())) return;
    this.busy = true;
    try {
      await api("POST", `/safe-storage/requests/${r.id}/${action}`, action === "approve" ? { minutes } : {});
      toast(t(`safe.done_${action}` as Key));
      await this.load();
    } catch (e) {
      err(e);
    } finally {
      this.busy = false;
    }
  }

  private async setEditors(on: boolean) {
    try {
      await api("PUT", `${this.base}/settings`, { editorsApprove: on });
      await this.load();
    } catch (e) {
      err(e);
    }
  }

  private file(x: SafeFile) {
    return html`<div class="item">
      <span class="ico-box ${x.keyKind ? "key" : ""}">${icon(x.keyKind ? "KeyRound" : "FileKey", 17)}</span>
      <div class="t"><b>${x.name}${x.org && this.scope === "project" ? html`<span class="chip">${t("safe.from_org")}</span>` : nothing}</b>
        <span>${size(x.size)}${x.keyKind ? ` · ${t("safe.key", { kind: x.keyKind })}` : ""} · ${new Date(x.updatedAt).toLocaleDateString()}</span>
        ${x.description ? html`<span class="why">${x.description}</span>` : nothing}
        ${x.publicKey ? html`<details><summary>${t("safe.public_key")}</summary><pre>${x.publicKey}</pre></details>` : nothing}</div>
      <div class="acts">${x.canManage ? html`
        <button class="ghost" @click=${() => this.download(x)}>${icon("Download", 14)} ${t("safe.download")}</button>
        <button class="ghost danger" @click=${() => this.removeFile(x)} aria-label=${t("doc.delete")} title=${t("doc.delete")}>${icon("Trash2", 14)}</button>` : nothing}</div>
    </div>`;
  }

  private request(r: SafeRequest) {
    const until = r.expiresAt ? new Date(r.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    return html`<div class="item ${r.status}">
      <span class="ico-box">${icon(r.client === "chat" ? "BotMessageSquare" : "Bot", 17)}</span>
      <div class="t"><b>${t(r.scope === "read" ? "safe.req_read" : "safe.req_use", { file: r.fileName })}</b>
        <span>${t("safe.req_by", { name: r.userName, client: t(`safe.client_${r.client}` as Key) })}${r.project && this.scope === "org" ? ` · ${r.project}` : ""}${r.status === "approved" ? ` · ${t("safe.until", { time: until })}` : ""}</span>
        ${r.reason ? html`<span class="why"><i>${r.reason}</i></span>` : nothing}</div>
      <div class="acts">${r.status === "pending" ? html`
        <button class="ghost" ?disabled=${this.busy} @click=${() => this.decide(r, "deny")}>${icon("X", 14)} ${t("safe.deny")}</button>
        <button class="ghost" ?disabled=${this.busy} @click=${() => this.decide(r, "approve", 60)}>${t("safe.allow_60")}</button>
        <button ?disabled=${this.busy} @click=${() => this.decide(r, "approve", 15)}>${icon("Check", 14)} ${t("safe.allow_15")}</button>`
        : html`<button class="ghost" ?disabled=${this.busy} @click=${() => this.decide(r, "revoke")}>${icon("Ban", 14)} ${t("safe.revoke")}</button>`}</div>
    </div>`;
  }

  render() {
    const d = this.data;
    if (!d) return nothing;
    return html`
      ${d.canApprove && d.requests.length ? scard(t("safe.requests"), t("safe.requests_help"), html`<div class="slist">${d.requests.map((r) => this.request(r))}</div>`) : nothing}
      ${scard(t("safe.files"), t(this.scope === "org" ? "safe.files_help_org" : "safe.files_help"), html`
        ${d.files.length ? html`<div class="slist">${d.files.map((x) => this.file(x))}</div>` : html`<p class="empty">${t("safe.none")}</p>`}`)}
      ${scard(t("safe.add"), t("safe.add_help"), html`<form class="up" @submit=${this.upload}>
        <div class="row" role="radiogroup">
          <label class="opt"><input type="radio" name="mode" .checked=${!this.paste} @change=${() => (this.paste = false)}> ${t("safe.mode_file")}</label>
          <label class="opt"><input type="radio" name="mode" .checked=${this.paste} @change=${() => (this.paste = true)}> ${t("safe.mode_paste")}</label>
        </div>
        ${this.paste ? html`<label class="field">${t("safe.text")}<textarea name="text" spellcheck="false" autocomplete="off" placeholder="-----BEGIN PRIVATE KEY-----"></textarea></label>`
          : html`<label class="field">${t("safe.file")}<input type="file" name="file"></label>`}
        <label class="field">${t("safe.name")}<input name="name" ?required=${this.paste} placeholder=${this.paste ? "release-signing.pem" : t("safe.name_from_file")}></label>
        <label class="field">${t("safe.description")}<input name="description" placeholder=${t("safe.description_ph")}></label>
        <div class="row"><button ?disabled=${this.busy}>${icon("Lock", 14)} ${t("safe.store")}</button></div>
      </form>`)}
      ${this.scope === "project" ? scard(t("safe.approval"), "", html`
        ${srow(t("safe.editors_approve"), t("safe.editors_approve_help"), sswitch(d.editorsApprove, t("safe.editors_approve"), (on) => this.setEditors(on), !d.canSetEditors))}`) : nothing}`;
  }
}

customElements.get("phx-safe-storage") || customElements.define("phx-safe-storage", PhxSafeStorage);
