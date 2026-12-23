import { LitElement, css, html, nothing } from "lit";
import { ApiError, api } from "../api";
import { locale, setLocale, t } from "../i18n";
import { icon } from "../icon";
import { currentUser } from "../state";
import "./botcheck";
import "./shot-editor";
import type { PhxBotcheck } from "./botcheck";
import { base } from "./shared";
import { toast } from "./toasts";
import { saveSortPref, sortPref } from "../sortpref";

export interface PortalField { id: string; label: Record<string, string>; type: string; options?: string[]; required: boolean; reportTypes?: string[] }
/** Messages between the widget frame and the loader on the host page
 * (src/widget/feedback-widget.ts). */
interface HostMsg { phx?: string; t?: string; context?: Record<string, string>; playerToken?: string; hostShot?: boolean; type?: string; title?: string; screenshot?: Blob | null; blob?: Blob | null }

function toHost(msg: Record<string, unknown>) {
  window.parent.postMessage({ phx: "fb", ...msg }, "*");
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface AttachRules { images: boolean; videos: boolean; logs: boolean; other: boolean; endings: Record<string, string[]>; maxMb: Record<string, number>; textOnly: boolean; maxFiles: number }
interface Portal {
  handle: string; name: string; project: string; intro: string; privacy: string; types: string[]; fields: PortalField[]; attachments: AttachRules;
  anonymous: boolean; accounts: boolean; askEmail: boolean; theme: { accent?: string; accentDark?: string; logo?: string }; accepting: boolean; filesFull: boolean;
  publicView: boolean; publicComments: boolean;
  login?: { label: string; required: boolean }; reporter?: { sub: string; name: string; email?: string };
}
interface Comment { id: string; authorName: string; body: string; team: boolean; createdAt: string }
interface PublicTopic {
  id: string; title: string; summary: string; type: string; category?: string; state: string; answer?: string; fixedIn?: string;
  votes: number; reportCount: number; createdAt: string; updatedAt: string; voted: boolean; subscribed?: boolean; comments?: Comment[];
}

/** The visitor's key for anonymous votes, kept in this browser only. */
function voterKey(): string {
  try {
    let k = localStorage.getItem("phx.voter") ?? "";
    if (k.length < 16) {
      k = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("phx.voter", k);
    }
    return k;
  } catch {
    return "";
  }
}
interface Status { portal: string; handle: string; type: string; title: string; body: string; createdAt: string; state: string; finished: boolean; answer?: string; fixedIn?: string; answerAuto?: boolean; question?: string; replies?: { id: string; body: string; createdAt: string }[]; reports: number; deleted: boolean; files: number }

export const label = (m: Record<string, string> | undefined) => (m ? m[locale()] || m.en || m.de || Object.values(m)[0] || "" : "");

/** The portal's colours as custom properties; the component's styles pick
 * the light or dark one. */
function themeStyle(th: Portal["theme"]) {
  return `${th.accent ? `--pl:${th.accent};` : ""}${th.accentDark || th.accent ? `--pd:${th.accentDark || th.accent};` : ""}`;
}

/** Public page of a feedback portal: /feedback/<handle>. */
export class PhxFeedbackPortal extends LitElement {
  static properties = { handle: {}, portal: { state: true }, type: { state: true }, files: { state: true }, busy: { state: true }, error: { state: true }, done: { state: true }, missing: { state: true },
    tab: { state: true }, topics: { state: true }, topic: { state: true }, sort: { state: true }, query: { state: true },
    embed: { type: Boolean, reflect: true }, editing: { state: true }, shotBusy: { state: true }, hostShot: { state: true } };
  static styles = [base, css`
    :host { display: block; min-height: 100vh; background: var(--bg); }
    .wrap { max-width: 680px; margin: 0 auto; padding: 32px 16px 64px; }
    header { display: flex; gap: 12px; align-items: center; margin-bottom: 18px; }
    header img { width: 44px; height: 44px; border-radius: calc(var(--radius) * 1.25); object-fit: contain; background: var(--surface); }
    h1 { margin: 0; font-size: 24px; }
    .sub { color: var(--muted); font-size: 14px; }
    .card { background: var(--surface); border: 1px solid var(--line); border-radius: calc(var(--radius) * 2); padding: 18px; display: grid; gap: 14px; }
    .types { display: flex; gap: 8px; flex-wrap: wrap; }
    .types button { border-radius: 99px; }
    .types button[aria-pressed=true] { background: var(--accent); color: var(--on-color); border-color: var(--accent); }
    .intro { white-space: pre-wrap; color: var(--fg); }
    .files { display: grid; gap: 6px; grid-template-columns: minmax(0, 1fr); }
    .card > * { min-width: 0; }
    .file > button { flex: none; }
    .file { display: flex; gap: 8px; align-items: center; font-size: 14px; border: 1px solid var(--line); border-radius: var(--radius); padding: 6px 10px; }
    .file span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .privacy { font-size: 12.5px; color: var(--muted); white-space: pre-wrap; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .ok { display: grid; gap: 10px; text-align: left; }
    .ok code { word-break: break-all; }
    label.check { display: flex; gap: 8px; align-items: center; }
    label.check input { width: auto; }
    .powered { text-align: center; color: var(--muted); font-size: 12px; margin-top: 18px; }
    .wrap.themed { --accent: var(--pl); --accent-soft: color-mix(in srgb, var(--pl) 14%, var(--surface)); }
    @media (prefers-color-scheme: dark) { :host-context(html:not([data-theme=light])) .wrap.themed { --accent: var(--pd); --accent-soft: color-mix(in srgb, var(--pd) 20%, var(--surface)); } }
    :host-context(html[data-theme=dark]) .wrap.themed { --accent: var(--pd); --accent-soft: color-mix(in srgb, var(--pd) 20%, var(--surface)); }
    .powered a { color: inherit; }
    .tabs { display: flex; gap: 6px; margin-bottom: 12px; }
    .tabs button[aria-pressed=true] { background: var(--accent); color: var(--on-color); border-color: var(--accent); }
    .topics { display: grid; gap: 8px; }
    .topic { display: grid; grid-template-columns: auto 1fr; gap: 12px; align-items: start; background: var(--surface); border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.75); padding: 12px 14px; }
    .vote { display: grid; justify-items: center; min-width: 52px; padding: 6px 4px; border-radius: calc(var(--radius) * 1.25); }
    .vote[aria-pressed=true] { background: var(--accent); color: var(--on-color); border-color: var(--accent); }
    .vote b { font-size: 16px; }
    .topic h3 { margin: 0 0 4px; font-size: 16px; }
    .topic h3 a { color: inherit; text-decoration: none; }
    .meta { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; color: var(--muted); font-size: 12.5px; }
    .state { border-radius: 99px; padding: 1px 9px; background: var(--accent-soft); color: var(--accent); font-weight: 600; font-size: 12px; }
    .summary { color: var(--fg); font-size: 14px; white-space: pre-wrap; }
    .answer { border-left: 3px solid var(--accent); padding: 6px 12px; white-space: pre-wrap; }
    .comment { border-top: 1px solid var(--line); padding-top: 10px; }
    .comment .who { font-weight: 600; font-size: 13.5px; }
    .comment .who .team { color: var(--accent); }
    .comment p { margin: 4px 0 0; white-space: pre-wrap; }
    :host([embed]) { min-height: 100vh; }
    .wrap.embed { max-width: none; padding: 14px 14px 20px; }
    .wrap.embed header { margin-bottom: 12px; }
    .wrap.embed header img { width: 32px; height: 32px; }
    .wrap.embed h1 { font-size: 18px; }
    .wrap.embed header > div { flex: 1; min-width: 0; }
    .wrap.embed .card { padding: 14px; border-radius: calc(var(--radius) * 1.5); }
    .file img { width: 40px; height: 28px; object-fit: cover; border-radius: calc(var(--radius) * 0.5); }
    .linkish { background: none; border: 0; padding: 0; color: var(--accent); text-decoration: underline; cursor: pointer; font: inherit; }
  `];

  handle = "";
  portal?: Portal;
  type = "";
  files: File[] = [];
  busy = false;
  error = "";
  done?: { statusToken: string };
  missing = false;
  tab: "report" | "topics" = "report";
  topics: PublicTopic[] = [];
  topic?: PublicTopic;
  sort: "votes" | "new" = sortPref("feedback", ["votes", "new"] as const) ?? "votes";
  query = "";
  private voter = voterKey();
  /** Shown inside a website or game (the feedback widget). */
  embed = false;
  editing?: { file: Blob; index: number };
  shotBusy = false;
  hostShot = false;
  private hostCtx: Record<string, string> = {};
  private playerToken = "";
  private prefillTitle = "";
  private waiters: Partial<Record<"hidden" | "shot", (m: HostMsg) => void>> = {};
  private thumbs = new Map<File, string>();

  private onHost = (e: MessageEvent) => {
    if (!this.embed || e.source !== window.parent) return;
    const m = e.data as HostMsg;
    if (m?.phx !== "fb") return;
    if (m.t === "init" || m.t === "context") {
      if (m.context) this.hostCtx = m.context;
      if (typeof m.playerToken === "string") this.playerToken = m.playerToken;
      if (typeof m.hostShot === "boolean") this.hostShot = m.hostShot;
      if (m.t === "init") {
        if (m.type && this.portal?.types.includes(m.type)) this.type = m.type;
        if (m.title) {
          this.prefillTitle = String(m.title).slice(0, 200);
          this.requestUpdate();
        }
        if (m.screenshot instanceof Blob) this.openEditor(m.screenshot, -1);
      }
    } else if (m.t === "hidden" || m.t === "shot") {
      this.waiters[m.t]?.(m);
      delete this.waiters[m.t];
    }
  };

  private waitFor(kind: "hidden" | "shot", ms: number) {
    return Promise.race([new Promise<HostMsg>((r) => (this.waiters[kind] = r)), wait(ms).then(() => ({}) as HostMsg)]);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    removeEventListener("message", this.onHost);
    for (const u of this.thumbs.values()) URL.revokeObjectURL(u);
  }

  private openEditor(file: Blob, index: number) {
    this.editing = { file, index };
    if (this.embed) toHost({ t: "size", big: true });
  }

  private closeEditor(file?: File) {
    const ed = this.editing;
    this.editing = undefined;
    if (this.embed) toHost({ t: "size", big: false });
    if (!ed || !file) return;
    const max = this.portal!.attachments.maxFiles;
    if (ed.index >= 0) this.files = this.files.map((f, i) => (i === ed.index ? file : f));
    else if (this.files.length < max) this.files = [...this.files, file];
  }

  /** Takes a screenshot of the host page: the game's canvas when the host
   * offers one, otherwise the browser's tab capture (the frame hides while
   * the picture is taken). */
  private async takeShot() {
    this.shotBusy = true;
    try {
      let blob: Blob | null | undefined;
      if (this.hostShot) {
        const p = this.waitFor("shot", 5000);
        toHost({ t: "shot" });
        blob = (await p).blob;
      } else {
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "browser" }, audio: false, preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude", monitorTypeSurfaces: "exclude" } as DisplayMediaStreamOptions);
        try {
          const hidden = this.waitFor("hidden", 800);
          toHost({ t: "hide" });
          await hidden;
          const video = document.createElement("video");
          video.muted = true;
          video.srcObject = stream;
          await video.play();
          await wait(250);
          const c = document.createElement("canvas");
          c.width = video.videoWidth;
          c.height = video.videoHeight;
          c.getContext("2d")!.drawImage(video, 0, 0);
          blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
        } finally {
          stream.getTracks().forEach((tr) => tr.stop());
          toHost({ t: "show" });
        }
      }
      if (!blob) throw new Error("no picture");
      this.openEditor(blob, -1);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "NotAllowedError")) toast(t("fbw.shot_failed"), "error");
    } finally {
      this.shotBusy = false;
    }
  }

  private thumb(f: File) {
    let u = this.thumbs.get(f);
    if (!u) {
      u = URL.createObjectURL(f);
      this.thumbs.set(f, u);
    }
    return u;
  }

  /** Sign-in with the product's own login: a full page navigation (the
   * identity provider comes back to the portal). In the widget frame it
   * opens the portal in a new tab, because the frame cannot keep the
   * sign-in. */
  private loginButton(p: Portal, inline = false) {
    const href = this.embed ? `/feedback/${p.handle}` : `/api/v1/feedback/${p.handle}/login`;
    return html`<a class=${inline ? "" : "btn"} href=${href} target=${this.embed ? "_blank" : nothing} rel="noopener">${inline ? nothing : icon("LogIn", 14)} ${t("fbl.signin", { label: p.login!.label })}</a>`;
  }

  private logout = async () => {
    try {
      await api("DELETE", `/feedback/${this.handle}/login`);
    } catch {
      /* signed out anyway */
    }
    this.portal = { ...this.portal!, reporter: undefined };
  };

  private get canShot() {
    return this.embed && (this.hostShot || !!navigator.mediaDevices?.getDisplayMedia);
  }

  async connectedCallback() {
    super.connectedCallback();
    try {
      if (this.embed) {
        // The host page's language (the widget passes it on).
        const lang = new URLSearchParams(location.search).get("lang");
        if (lang === "de" || lang === "en") setLocale(lang);
        addEventListener("message", this.onHost);
      }
      this.portal = await api<Portal>("GET", `/feedback/${this.handle}?lang=${locale()}`);
      this.type = this.portal.types[0] ?? "bug";
      document.title = this.portal.name;
      if (this.embed) toHost({ t: "ready" });
      if (new URLSearchParams(location.search).get("login") === "failed") toast(t("fbl.failed"), "error");
      const open = new URLSearchParams(location.search).get("topic");
      if (this.portal.publicView && (open || new URLSearchParams(location.search).get("tab") === "topics")) {
        this.tab = "topics";
        await this.loadTopics();
        if (open) await this.openTopic(open);
      }
    } catch {
      this.missing = true;
    }
  }

  private get vh() {
    return this.voter ? { "X-Phoedox-Voter": this.voter } : undefined;
  }

  private async loadTopics() {
    const q = new URLSearchParams({ sort: this.sort, q: this.query });
    this.topics = (await api<PublicTopic[]>("GET", `/feedback/${this.handle}/topics?${q}`, undefined, this.vh).catch(() => [])) ?? [];
  }

  private async openTopic(id: string) {
    try {
      this.topic = await api<PublicTopic>("GET", `/feedback/${this.handle}/topics/${id}`, undefined, this.vh);
      history.replaceState(null, "", `?topic=${id}`);
    } catch {
      this.topic = undefined;
    }
  }

  private async vote(tp: PublicTopic) {
    try {
      const r = await api<{ voted: boolean; votes: number }>("POST", `/feedback/${this.handle}/topics/${tp.id}/vote`, {}, this.vh);
      this.topics = this.topics.map((x) => (x.id === tp.id ? { ...x, voted: r.voted, votes: r.votes } : x));
      if (this.topic?.id === tp.id) this.topic = { ...this.topic, voted: r.voted, votes: r.votes };
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  private async follow(e: Event) {
    e.preventDefault();
    const tp = this.topic!;
    const user = currentUser.get();
    try {
      if (user && tp.subscribed) {
        await api("DELETE", `/feedback/${this.handle}/topics/${tp.id}/follow`);
        this.topic = { ...tp, subscribed: false };
        return;
      }
      const form = (e.target as HTMLElement).closest("form");
      const email = form ? String(new FormData(form).get("email") ?? "") : "";
      const botToken = user ? undefined : await this.renderRoot.querySelector<PhxBotcheck>("#follow-check")?.token();
      await api("POST", `/feedback/${this.handle}/topics/${tp.id}/follow`, { email: email || undefined, lang: locale(), botToken });
      if (user) this.topic = { ...tp, subscribed: true };
      toast(t(user ? "fbpub.following" : "fbpub.following_mail"));
      form?.reset();
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  }

  private async comment(e: SubmitEvent) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const fd = new FormData(form);
    const user = currentUser.get();
    try {
      const botToken = user ? undefined : await this.renderRoot.querySelector<PhxBotcheck>("#comment-check")?.token();
      await api("POST", `/feedback/${this.handle}/topics/${this.topic!.id}/comments`, { name: String(fd.get("name") ?? ""), body: String(fd.get("body") ?? ""), botToken });
      form.reset();
      toast(t("fbpub.comment_pending"));
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  }

  private voteButton(tp: PublicTopic) {
    return html`<button class="ghost vote" aria-pressed=${tp.voted} aria-label=${t(tp.voted ? "fbpub.unvote" : "fbpub.vote", { title: tp.title })} @click=${() => void this.vote(tp)}>
      ${icon("ChevronUp", 16)}<b>${tp.votes}</b></button>`;
  }

  private topicsView() {
    const p = this.portal!;
    const user = currentUser.get();
    const tp = this.topic;
    if (tp) {
      return html`<div class="card">
        <div><button class="ghost" @click=${() => { this.topic = undefined; history.replaceState(null, "", location.pathname + "?tab=topics"); void this.loadTopics(); }}>${icon("ChevronLeft", 14)} ${t("fbpub.all")}</button></div>
        <div class="topic" style="border:0;padding:0">${this.voteButton(tp)}<div>
          <h2 style="margin:0 0 6px;font-size:20px">${tp.title}</h2>
          <div class="meta"><span class="state">${stateLabel(tp.state)}</span>${icon(TYPE_ICON[tp.type] ?? "MessageSquare", 13)} ${t(`fb.type.${tp.type}` as any)}
            <span>${t("fbpub.reports", { n: tp.reportCount })}</span>${tp.fixedIn ? html`<span>${t("fbpub.fixed_in", { v: tp.fixedIn })}</span>` : nothing}</div></div></div>
        ${tp.summary ? html`<p class="summary">${tp.summary}</p>` : nothing}
        ${tp.answer ? html`<div><b>${t("fbpub.answer")}</b><div class="answer">${tp.answer}</div></div>` : nothing}
        ${user ? html`<div><button class="ghost" @click=${this.follow}>${icon(tp.subscribed ? "BellOff" : "Bell", 14)} ${t(tp.subscribed ? "fbpub.unfollow" : "fbpub.follow")}</button></div>`
          : p.anonymous ? html`<form class="row" @submit=${this.follow}><input name="email" type="email" required placeholder=${t("fb.email_ph")} aria-label=${t("fb.email")} style="flex:1;min-width:200px">
              <button>${icon("Bell", 14)} ${t("fbpub.follow")}</button><phx-botcheck id="follow-check" place="feedback"></phx-botcheck></form>` : nothing}
        ${p.publicComments ? html`<div style="display:grid;gap:10px">
          <b>${t("fbpub.comments", { n: tp.comments?.length ?? 0 })}</b>
          ${(tp.comments ?? []).map((c) => html`<div class="comment"><div class="who">${c.authorName}${c.team ? html` <span class="team">· ${t("fbpub.team")}</span>` : nothing}
            <span class="sub"> · ${new Date(c.createdAt).toLocaleDateString(locale())}</span></div><p>${c.body}</p></div>`)}
          ${user || p.anonymous ? html`<form style="display:grid;gap:8px" @submit=${this.comment}>
            ${user ? nothing : html`<label class="field">${t("fbpub.name")}<input name="name" maxlength="60" autocomplete="nickname"></label>`}
            <label class="field">${t("fbpub.your_comment")}<textarea name="body" rows="3" maxlength="4000" required></textarea></label>
            ${user ? nothing : html`<phx-botcheck id="comment-check" place="feedback"></phx-botcheck>`}
            <div class="row"><button>${icon("Send", 14)} ${t("fbpub.send_comment")}</button><span class="sub">${t("fbpub.moderated")}</span></div></form>` : nothing}
        </div>` : nothing}
      </div>`;
    }
    return html`<div class="row" style="margin-bottom:10px">
        <input type="search" placeholder=${t("fbpub.search")} aria-label=${t("fbpub.search")} .value=${this.query} style="flex:1;min-width:180px"
          @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; void this.loadTopics(); }}>
        <select aria-label=${t("fbpub.sort")} style="width:auto" @change=${(e: Event) => { this.sort = (e.target as HTMLSelectElement).value as "votes" | "new"; saveSortPref("feedback", this.sort); void this.loadTopics(); }}>
          <option value="votes" ?selected=${this.sort === "votes"}>${t("fbpub.sort_votes")}</option><option value="new" ?selected=${this.sort === "new"}>${t("fbpub.sort_new")}</option></select>
      </div>
      <div class="topics">${this.topics.length ? this.topics.map((tp) => html`<div class="topic">${this.voteButton(tp)}<div>
          <h3><a href=${`?topic=${tp.id}`} @click=${(e: Event) => { e.preventDefault(); void this.openTopic(tp.id); }}>${tp.title}</a></h3>
          <div class="meta"><span class="state">${stateLabel(tp.state)}</span>${icon(TYPE_ICON[tp.type] ?? "MessageSquare", 13)} ${t(`fb.type.${tp.type}` as any)}
            <span>${t("fbpub.reports", { n: tp.reportCount })}</span></div>
          ${tp.summary ? html`<p class="summary" style="margin:6px 0 0">${tp.summary.length > 220 ? tp.summary.slice(0, 220) + " …" : tp.summary}</p>` : nothing}</div></div>`)
        : html`<div class="card"><p class="sub" style="margin:0">${t("fbpub.none")}</p></div>`}</div>`;
  }

  private accept() {
    const a = this.portal!.attachments;
    const kinds = (["images", "videos", "logs", "other"] as const).filter((k) => a[k]);
    return kinds.flatMap((k) => (a.endings[k] ?? []).map((e) => "." + e)).join(",");
  }

  private addFiles(list: FileList | null) {
    if (!list) return;
    const max = this.portal!.attachments.maxFiles;
    this.files = [...this.files, ...Array.from(list)].slice(0, max);
  }

  private field(f: PortalField) {
    const name = `f_${f.id}`;
    const lbl = html`${label(f.label)}${f.required ? " *" : ""}`;
    switch (f.type) {
      case "choice":
        return html`<label class="field">${lbl}<select name=${name} ?required=${f.required}><option value=""></option>${(f.options ?? []).map((o) => html`<option>${o}</option>`)}</select></label>`;
      case "multi":
        return html`<fieldset style="border:0;padding:0;margin:0"><legend class="sub">${lbl}</legend><div class="row">${(f.options ?? []).map((o) => html`<label class="check"><input type="checkbox" name=${name} value=${o}> ${o}</label>`)}</div></fieldset>`;
      case "bool":
        return html`<label class="check"><input type="checkbox" name=${name}> ${lbl}</label>`;
      case "number":
        return html`<label class="field">${lbl}<input type="number" name=${name} ?required=${f.required}></label>`;
      case "date":
        return html`<label class="field">${lbl}<input type="date" name=${name} ?required=${f.required}></label>`;
      case "url":
        return html`<label class="field">${lbl}<input type="url" name=${name} ?required=${f.required} placeholder="https://"></label>`;
    }
    return html`<label class="field">${lbl}<input name=${name} maxlength="500" ?required=${f.required} placeholder=${f.type === "version" ? "1.2.3" : ""}></label>`;
  }

  private async submit(e: SubmitEvent) {
    e.preventDefault();
    const p = this.portal!;
    const form = e.target as HTMLFormElement;
    const fd = new FormData(form);
    const fields: Record<string, unknown> = {};
    for (const f of p.fields) {
      if (f.reportTypes?.length && !f.reportTypes.includes(this.type)) continue;
      const k = `f_${f.id}`;
      if (f.type === "multi") fields[f.id] = fd.getAll(k).map(String);
      else if (f.type === "bool") fields[f.id] = fd.get(k) === "on";
      else if (f.type === "number") { const v = String(fd.get(k) ?? ""); if (v) fields[f.id] = Number(v); }
      else { const v = String(fd.get(k) ?? "").trim(); if (v) fields[f.id] = v; }
    }
    this.busy = true;
    this.error = "";
    try {
      const signedIn = !!currentUser.get() || !!p.reporter;
      const botToken = signedIn ? undefined : await this.renderRoot.querySelector<PhxBotcheck>("phx-botcheck")?.token();
      const report = {
        type: this.type, title: String(fd.get("title") ?? ""), body: String(fd.get("body") ?? ""), fields, lang: locale(),
        email: String(fd.get("email") ?? "") || undefined, botToken,
        context: this.embed ? this.hostCtx : { page: document.referrer || "", userAgent: navigator.userAgent.slice(0, 200), screen: `${screen.width}×${screen.height}` },
        playerToken: this.playerToken || undefined,
      };
      const body = new FormData();
      body.append("report", new Blob([JSON.stringify(report)], { type: "application/json" }));
      for (const f of this.files) body.append("file", f, f.name);
      const res = await fetch(`/api/v1/feedback/${p.handle}/reports${this.embed ? "?via=widget" : ""}`, { method: "POST", body, headers: { "X-Phoedox": "1" }, credentials: "same-origin" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, json.code ?? "error", json.key ?? "error.unknown", json.params ?? {});
      this.done = json;
      if (this.embed) toHost({ t: "sent" });
    } catch (err) {
      this.error = err instanceof ApiError ? err.text : err instanceof Error && err.message ? err.message : t("error.unknown");
    } finally {
      this.busy = false;
    }
  }

  render() {
    if (this.missing) return html`<div class="wrap"><div class="card"><h1>${t("fb.not_found")}</h1></div></div>`;
    const p = this.portal;
    if (!p) return html`<div class="wrap"><p class="sub">${t("app.loading")}</p></div>`;
    const user = currentUser.get();
    const reporter = p.reporter;
    const loginNeeded = !!p.login?.required && !reporter;
    const canReport = p.accepting && !loginNeeded && (reporter || (user ? p.accounts || p.anonymous : p.anonymous));
    const status = this.done ? `${location.origin}/feedback/status/${this.done.statusToken}` : "";
    const target = this.embed ? "_blank" : nothing;
    return html`<div class=${`wrap${p.theme.accent ? " themed" : ""}${this.embed ? " embed" : ""}`} style=${themeStyle(p.theme)}>
      <header>${p.theme.logo ? html`<img src=${p.theme.logo} alt="">` : nothing}<div><h1>${p.name}</h1><div class="sub">${t("fb.portal_sub", { project: p.project })}</div></div>
        ${this.embed ? html`<button class="ghost" aria-label=${t("fbw.close")} @click=${() => toHost({ t: "close" })}>${icon("X", 16)}</button>` : nothing}</header>
      ${this.editing ? html`<phx-shot-editor .file=${this.editing.file} @done=${(e: CustomEvent<File>) => this.closeEditor(e.detail)} @cancel=${() => this.closeEditor()}></phx-shot-editor>` : nothing}
      ${p.publicView ? html`<div class="tabs" role="tablist">
        <button class="ghost" role="tab" aria-pressed=${this.tab === "report"} @click=${() => { this.tab = "report"; this.topic = undefined; history.replaceState(null, "", location.pathname); }}>${icon("Send", 14)} ${t("fbpub.tab_report")}</button>
        <button class="ghost" role="tab" aria-pressed=${this.tab === "topics"} @click=${() => { this.tab = "topics"; history.replaceState(null, "", location.pathname + "?tab=topics"); void this.loadTopics(); }}>${icon("ListChecks", 14)} ${t("fbpub.tab_topics")}</button>
      </div>` : nothing}
      ${this.tab === "topics" && p.publicView ? this.topicsView() : this.done ? html`<div class="card ok" role="status">
          <h2 style="margin:0;font-size:18px">${icon("CircleCheck", 18)} ${t("fb.thanks")}</h2>
          <p style="margin:0">${t("fb.status_hint")}</p>
          <code>${status}</code>
          <div class="row"><button class="ghost" @click=${() => { void navigator.clipboard.writeText(status); toast(t("fb.copied")); }}>${icon("Copy", 14)} ${t("fb.copy_link")}</button>
            <a class="btn ghost" href=${status} target=${target} rel="noopener">${t("fb.open_status")}</a>
            <button class="ghost" @click=${() => { this.done = undefined; this.files = []; this.prefillTitle = ""; }}>${t("fb.another")}</button></div>
        </div>`
      : !canReport && p.accepting && loginNeeded ? html`<div class="card"><p style="margin:0">${t("fbl.needed", { label: p.login!.label })}</p>
          <div>${this.loginButton(p)}</div></div>`
      : !canReport ? html`<div class="card"><p>${!p.accepting ? t("fb.closed") : t("fb.signin_needed")}</p>
          ${p.accepting && !user ? html`<a class="btn" href=${`/login?next=${encodeURIComponent(this.embed ? `/feedback/${p.handle}` : location.pathname)}`} target=${target}>${t("login.submit")}</a>` : nothing}</div>`
      : html`<form class="card" @submit=${this.submit}>
          ${p.intro ? html`<div class="intro">${p.intro}</div>` : nothing}
          ${p.types.length > 1 ? html`<div class="types" role="group" aria-label=${t("fb.type")}>${p.types.map((ty) => html`<button type="button" class="ghost" aria-pressed=${this.type === ty} @click=${() => (this.type = ty)}>${icon(TYPE_ICON[ty] ?? "MessageSquare", 14)} ${t(`fb.type.${ty}` as any)}</button>`)}</div>` : nothing}
          <label class="field">${t("fb.title")} *<input name="title" required maxlength="200" .value=${this.prefillTitle} placeholder=${t(`fb.title_ph.${this.type}` as any)}></label>
          <label class="field">${t("fb.body")}<textarea name="body" rows="6" maxlength="20000" placeholder=${t(`fb.body_ph.${this.type}` as any)}></textarea></label>
          ${p.fields.filter((f) => !f.reportTypes?.length || f.reportTypes.includes(this.type)).map((f) => this.field(f))}
          ${p.attachments.maxFiles > 0 && (p.attachments.images || p.attachments.videos || p.attachments.logs || p.attachments.other) ? html`
            <div class="files">
              <label class="field">${t("fb.files", { n: p.attachments.maxFiles })}
                <input type="file" multiple accept=${this.accept()} ?disabled=${p.filesFull || this.files.length >= p.attachments.maxFiles} @change=${(e: Event) => { this.addFiles((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = ""; }}></label>
              ${p.filesFull ? html`<p class="sub">${t("fb.files_full")}</p>` : nothing}
              ${this.canShot && p.attachments.images && !p.filesFull ? html`<div class="row"><button type="button" class="ghost" ?disabled=${this.shotBusy || this.files.length >= p.attachments.maxFiles} @click=${this.takeShot}>${icon("Camera", 14)} ${t("fbw.screenshot")}</button>
                ${this.hostShot ? nothing : html`<small class="sub">${t("fbw.shot_hint")}</small>`}</div>` : nothing}
              ${this.files.map((f, i) => {
                const img = /^image\/(png|jpeg|webp|gif)$/.test(f.type);
                return html`<div class="file">${img ? html`<img src=${this.thumb(f)} alt="">` : icon("Paperclip", 14)}<span>${f.name}</span><small class="sub">${Math.ceil(f.size / 1024)} KB</small>
                ${img ? html`<button type="button" class="ghost" @click=${() => this.openEditor(f, i)}>${icon("Paintbrush", 13)} ${t("fbw.paint")}</button>` : nothing}
                <button type="button" class="ghost" aria-label=${t("fb.remove_file")} @click=${() => (this.files = this.files.filter((_, j) => j !== i))}>${icon("X", 13)}</button></div>`;
              })}
            </div>` : nothing}
          ${!user && !reporter?.email && p.askEmail ? html`<label class="field">${t("fb.email")}<input name="email" type="email" autocomplete="email" placeholder=${t("fb.email_ph")}></label>` : nothing}
          ${reporter ? html`<p class="sub">${t("fbl.as", { name: reporter.name, label: p.login!.label })} · <button type="button" class="linkish" @click=${this.logout}>${t("fbl.logout")}</button></p>`
            : user ? html`<p class="sub">${t("fb.as_user", { name: user.name })}</p>` : html`<phx-botcheck place="feedback"></phx-botcheck>`}
          ${!reporter && p.login && !this.embed ? html`<p class="sub">${t("fbl.offer", { label: p.login.label })} ${this.loginButton(p, true)}</p>` : nothing}
          ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
          <div class="row"><button ?disabled=${this.busy}>${icon("Send", 14)} ${t("fb.send")}</button></div>
          <details><summary class="sub">${t("fb.privacy")}</summary><p class="privacy">${p.privacy}</p></details>
        </form>`}
      <p class="powered">${t("fb.powered")} <a href="https://phoedox.com" rel="noopener">Phoedox</a></p>
    </div>`;
  }
}
const TYPE_ICON: Record<string, string> = { bug: "Bug", idea: "Lightbulb", question: "CircleHelp", praise: "Heart" };
customElements.get("phx-feedback-portal") || customElements.define("phx-feedback-portal", PhxFeedbackPortal);

/** Status link of a report: /feedback/status/<token>. */
export class PhxFeedbackStatus extends LitElement {
  static properties = { token: {}, st: { state: true }, gone: { state: true } };
  static styles = [base, css`
    :host { display: block; min-height: 100vh; background: var(--bg); }
    .wrap { max-width: 640px; margin: 0 auto; padding: 32px 16px; }
    .card { background: var(--surface); border: 1px solid var(--line); border-radius: calc(var(--radius) * 2); padding: 18px; display: grid; gap: 12px; }
    .state { display: inline-flex; gap: 6px; align-items: center; border-radius: 99px; padding: 3px 10px; background: var(--accent-soft); color: var(--accent); font-weight: 600; width: fit-content; }
    .state.done { background: color-mix(in srgb, var(--good) 15%, var(--surface)); color: var(--good); }
    .answer { border-left: 3px solid var(--accent); padding: 6px 12px; white-space: pre-wrap; }
    .muted { color: var(--muted); font-size: 13.5px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .body { white-space: pre-wrap; }
  `];
  token = "";
  st?: Status;
  gone = false;

  async connectedCallback() {
    super.connectedCallback();
    this.st = await api<Status>("GET", `/feedback/status/${this.token}`).catch(() => { this.gone = true; return undefined; });
  }

  private async removeReport() {
    if (!confirm(t("fb.delete_confirm"))) return;
    try {
      await api("DELETE", `/feedback/status/${this.token}`);
      this.gone = true;
      this.st = undefined;
      toast(t("fb.deleted"));
    } catch (e) {
      toast(e instanceof ApiError ? e.text : t("error.unknown"), "error");
    }
  }

  private reply = async (e: SubmitEvent) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const body = String(new FormData(form).get("body") ?? "").trim();
    if (!body) return;
    try {
      this.st = await api<Status>("POST", `/feedback/status/${this.token}/reply`, { body });
      form.reset();
      toast(t("fb.reply_sent"));
    } catch (err) {
      toast(err instanceof ApiError ? err.text : t("error.unknown"), "error");
    }
  };

  render() {
    if (this.gone) return html`<div class="wrap"><div class="card"><h1 style="margin:0;font-size:20px">${t("fb.status_gone")}</h1><p class="muted">${t("fb.status_gone_hint")}</p></div></div>`;
    const s = this.st;
    if (!s) return html`<div class="wrap"><p class="muted">${t("app.loading")}</p></div>`;
    const date = new Date(s.createdAt).toLocaleDateString(locale(), { year: "numeric", month: "long", day: "numeric" });
    return html`<div class="wrap"><div class="card">
      <div class="muted">${s.portal} · ${t(`fb.type.${s.type}` as any)} · ${date}</div>
      <h1 style="margin:0;font-size:22px">${s.title}</h1>
      <span class=${s.finished ? "state done" : "state"}>${icon(s.finished ? "CircleCheck" : "Clock", 14)} ${stateLabel(s.state)}</span>
      ${s.reports > 1 ? html`<p class="muted">${t("fb.others", { n: s.reports - 1 })}</p>` : nothing}
      ${s.fixedIn ? html`<p><strong>${t("fb.fixed_in_status", { version: s.fixedIn })}</strong></p>` : nothing}
      ${s.answer ? html`<div><div class="muted">${t(s.answerAuto ? "fb.auto_answer" : "fb.team_answer")}</div><div class="answer">${s.answer}</div></div>` : nothing}
      ${s.question && !s.finished ? html`<div><div class="muted">${t("fb.team_question")}</div><div class="answer">${s.question}</div>
        ${(s.replies ?? []).map((r) => html`<p class="body" style="margin:8px 0 0"><span class="muted">${t("fb.your_reply")}</span><br>${r.body}</p>`)}
        <form @submit=${this.reply} style="display:grid;gap:8px;margin-top:8px">
          <textarea name="body" rows="3" required maxlength="4000" aria-label=${t("fb.reply")} placeholder=${t("fb.reply_ph")}></textarea>
          <div class="row"><button type="submit">${icon("Send", 14)} ${t("fb.reply_send")}</button></div></form></div>` : nothing}
      ${s.body ? html`<details><summary class="muted">${t("fb.your_text")}</summary><p class="body">${s.body}</p></details>` : nothing}
      <div class="row">
        <a class="btn ghost" href=${`/api/v1/feedback/status/${this.token}/export`} download>${icon("Download", 14)} ${t("fb.export")}</a>
        <button class="ghost danger" @click=${this.removeReport}>${icon("Trash2", 14)} ${t("fb.delete")}</button>
        <a class="btn ghost" href=${`/feedback/${s.handle}`}>${t("fb.new_report")}</a>
      </div>
      <p class="muted">${t("fb.delete_hint")}</p>
    </div></div>`;
  }
}
customElements.get("phx-feedback-status") || customElements.define("phx-feedback-status", PhxFeedbackStatus);

/** A topic state as text: built-in states are translated, own ones shown as written. */
export function stateLabel(s: string) {
  const k = `fb.state.${s}`;
  const v = t(k as any);
  return v === k ? s : v;
}

/** Stop following a topic with the link from the e-mails: /feedback/unfollow/<token>. */
export class PhxFeedbackUnfollow extends LitElement {
  static properties = { token: {}, state: { state: true } };
  static styles = [base, css`
    :host { display: block; min-height: 100vh; background: var(--bg); }
    .wrap { max-width: 560px; margin: 0 auto; padding: 48px 16px; }
    .card { background: var(--surface); border: 1px solid var(--line); border-radius: calc(var(--radius) * 2); padding: 18px; }
  `];
  token = "";
  state: "" | "ok" | "gone" = "";

  async connectedCallback() {
    super.connectedCallback();
    try {
      await api("DELETE", `/feedback/unfollow/${encodeURIComponent(this.token)}`);
      this.state = "ok";
    } catch {
      this.state = "gone";
    }
  }

  render() {
    if (!this.state) return html`<div class="wrap"><p>${t("app.loading")}</p></div>`;
    return html`<div class="wrap"><div class="card" role="status">${icon(this.state === "ok" ? "BellOff" : "CircleAlert", 18)}
      ${t(this.state === "ok" ? "fbpub.unfollowed" : "fbpub.unfollow_gone")}</div></div>`;
  }
}
customElements.get("phx-feedback-unfollow") || customElements.define("phx-feedback-unfollow", PhxFeedbackUnfollow);
