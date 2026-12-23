import { LitElement, css, html, nothing } from "lit";
import { ApiError, api } from "../api";
import { t } from "../i18n";
import { icon } from "../icon";
import { cancelled, credentialJSON, passkeysSupported, requestOptions } from "../webauthn";
import { base } from "./shared";
import { toast } from "./toasts";

/** What GET /auth/confirm answers (ADR-0101). */
export interface ConfirmInfo { confirmed: boolean; until?: string; password: boolean; code: boolean; passkey: boolean; sso?: string }

/**
 * "Confirm it's you" before a risky action (ADR-0101): one dialog with
 * every way the person has – password, authenticator code, passkey, or a
 * fresh sign-in at the SSO provider. A confirmation holds for a few
 * minutes in this session, so several risky steps in a row ask once.
 *
 * Resolves true when the session is confirmed, false when the person
 * cancels. Signing in again at the SSO provider leaves the page; the person
 * comes back to it confirmed and repeats the action.
 */
export async function confirmIdentity(): Promise<boolean> {
  const info = await api<ConfirmInfo>("GET", "/auth/confirm");
  if (info.confirmed) return true;
  const dlg = document.createElement("phx-confirm-identity") as PhxConfirmIdentity;
  document.body.append(dlg);
  try {
    return await dlg.ask(info);
  } finally {
    dlg.remove();
  }
}

/** After the SSO round trip: tell the person and clean the address. */
export function confirmReturnNotice() {
  const url = new URL(location.href);
  const ok = url.searchParams.get("confirmed"), err = url.searchParams.get("confirm_error");
  if (!ok && !err) return;
  url.searchParams.delete("confirmed");
  url.searchParams.delete("confirm_error");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  if (ok) toast(t("confirm.done_continue"));
  else toast(t((err || "validation.confirm_needed") as never), "error");
}

export class PhxConfirmIdentity extends LitElement {
  static properties = { info: { state: true }, busy: { state: true }, error: { state: true } };
  static styles = [base, css`
    dialog { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.75); padding: 20px 22px; width: min(440px, calc(100vw - 32px)); background: var(--bg); color: var(--fg); }
    dialog::backdrop { background: color-mix(in srgb, var(--shade) 35%, transparent); }
    h2 { margin: 0 0 6px; font-size: 18px; display: flex; gap: 8px; align-items: center; }
    p { margin: 0 0 14px; color: var(--muted); line-height: 1.5; font-size: 14px; }
    form { display: grid; gap: 10px; }
    label { display: grid; gap: 4px; font-size: 14px; }
    .or { text-align: center; color: var(--muted); font-size: 12.5px; margin: 4px 0; }
    .alt { display: grid; gap: 8px; }
    .alt button { justify-content: center; }
    .row { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; margin-top: 6px; }
    .error { color: var(--bad); font-size: 13.5px; margin: 0; }
  `];
  info?: ConfirmInfo;
  busy = false;
  error = "";
  private resolve?: (ok: boolean) => void;

  ask(info: ConfirmInfo): Promise<boolean> {
    this.info = info;
    this.error = "";
    return new Promise((resolve) => {
      this.resolve = resolve;
      void this.updateComplete.then(() => {
        const d = this.renderRoot.querySelector<HTMLDialogElement>("dialog");
        d?.showModal();
        this.renderRoot.querySelector<HTMLInputElement>("input")?.focus();
      });
    });
  }

  private finish(ok: boolean) {
    this.renderRoot.querySelector<HTMLDialogElement>("dialog")?.close();
    this.resolve?.(ok);
    this.resolve = undefined;
  }

  private async run(f: () => Promise<ConfirmInfo>) {
    this.busy = true;
    this.error = "";
    try {
      const info = await f();
      if (info.confirmed) this.finish(true);
    } catch (e) {
      if (!cancelled(e)) this.error = e instanceof ApiError ? e.text : t("error.unknown");
    } finally {
      this.busy = false;
    }
  }

  private secret = (e: SubmitEvent) => {
    e.preventDefault();
    const f = new FormData(e.target as HTMLFormElement);
    const password = String(f.get("password") ?? ""), code = String(f.get("code") ?? "").replace(/\s/g, "");
    void this.run(() => api<ConfirmInfo>("POST", "/auth/confirm", password ? { password } : { code }));
  };

  private passkey = () => {
    void this.run(async () => {
      const { options, token } = await api<{ options: any; token: string }>("POST", "/auth/confirm/passkey/begin");
      const cred = (await navigator.credentials.get(requestOptions(options))) as PublicKeyCredential;
      return api<ConfirmInfo>("POST", `/auth/confirm/passkey/finish?token=${encodeURIComponent(token)}`, credentialJSON(cred));
    });
  };

  /** Without any other way: sign out and in again, then back here. */
  private relogin = async () => {
    const back = location.pathname + location.search;
    await api("POST", "/auth/logout").catch(() => {});
    location.href = `/login?return=${encodeURIComponent(back)}`;
  };

  private sso = () => {
    // The provider asks for the sign-in again and sends the person back here.
    const back = location.pathname + location.search + location.hash;
    location.href = `/api/v1/auth/oidc/confirm?return=${encodeURIComponent(back)}`;
  };

  render() {
    const i = this.info;
    if (!i) return nothing;
    const passkey = i.passkey && passkeysSupported();
    const secret = i.password || i.code;
    const none = !secret && !passkey && !i.sso;
    return html`<dialog aria-labelledby="ci-title" @cancel=${(e: Event) => { e.preventDefault(); this.finish(false); }}>
      <h2 id="ci-title">${icon("ShieldCheck", 18)} ${t("confirm.title")}</h2>
      <p>${t(none ? "confirm.text_relogin" : "confirm.text")}</p>
      ${secret ? html`<form @submit=${this.secret}>
        ${i.password ? html`<label>${t("security.confirm_password")}<input name="password" type="password" autocomplete="current-password" required></label>`
          : html`<label>${t("security.confirm_code")}<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label>`}
        <div class="row"><button type="button" class="ghost" @click=${() => this.finish(false)}>${t("doc.cancel")}</button>
          <button type="submit" ?disabled=${this.busy}>${t("confirm.submit")}</button></div>
      </form>` : nothing}
      ${secret && (passkey || i.sso) ? html`<div class="or">${t("confirm.or")}</div>` : nothing}
      <div class="alt">
        ${passkey ? html`<button type="button" class=${secret ? "ghost" : ""} ?disabled=${this.busy} @click=${this.passkey}>${icon("KeyRound", 14)} ${t("confirm.passkey")}</button>` : nothing}
        ${i.sso ? html`<button type="button" class=${secret || passkey ? "ghost" : ""} ?disabled=${this.busy} @click=${this.sso}>${icon("LogIn", 14)} ${t("confirm.sso", { provider: i.sso })}</button>` : nothing}
        ${none ? html`<button type="button" @click=${this.relogin}>${icon("LogIn", 14)} ${t("confirm.relogin")}</button>` : nothing}
      </div>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      ${secret ? nothing : html`<div class="row"><button type="button" class="ghost" @click=${() => this.finish(false)}>${t("doc.cancel")}</button></div>`}
    </dialog>`;
  }
}
customElements.get("phx-confirm-identity") || customElements.define("phx-confirm-identity", PhxConfirmIdentity);
