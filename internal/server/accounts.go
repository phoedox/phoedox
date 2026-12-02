package server

import (
	"context"
	"errors"
	"github.com/phoedox/phoedox/internal/botcheck"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/phoedox/phoedox/internal/auth"
	"github.com/phoedox/phoedox/internal/config"
	"github.com/phoedox/phoedox/internal/core"
)

// requireHeader blocks cross-site requests to public endpoints: browsers
// only send the custom header after a successful CORS preflight.
func requireHeader(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Header.Get("X-Phoedox") != "1" {
			writeJSON(w, http.StatusForbidden, errBody("csrf", "Missing X-Phoedox header."))
			return
		}
		next.ServeHTTP(w, r)
	})
}

// trustedBase is the configured public URL. Self-service emails only use
// this one – a URL derived from the Host header could be forged to send a
// reset link to an attacker's domain.
func (a *api) trustedBase() string {
	if a.cfg.PublicURL != "" {
		return a.cfg.PublicURL
	}
	if a.cfg.Domain != "" {
		return "https://" + a.cfg.Domain
	}
	return ""
}

// bearer is the request's bearer token ("" without one).
func bearer(r *http.Request) string {
	t, _ := auth.BearerToken(r)
	return t
}

// baseURL is the trusted base or the request's origin.
func (a *api) baseURL(r *http.Request) string {
	var appDomain func(context.Context, string) bool
	if a.core != nil {
		appDomain = a.core.IsAppDomain
	}
	return BaseURL(a.cfg, appDomain)(r)
}

// BaseURL returns a function giving the public origin of a request: the
// configured public URL or domain, else scheme and host of the request.
// A request to a verified app domain of an organization gets that domain's
// origin, so passkeys, sign-in callbacks and the OAuth metadata for AI
// clients work there too. appDomain may be nil; the Host header is only
// trusted when appDomain knows it, so a forged one cannot move links.
func BaseURL(cfg config.Config, appDomain func(ctx context.Context, host string) bool) func(*http.Request) string {
	return func(r *http.Request) string {
		if cfg.PublicURL != "" || cfg.Domain != "" {
			if appDomain != nil {
				host := strings.ToLower(r.Host)
				if h, _, err := net.SplitHostPort(host); err == nil {
					host = h
				}
				if host != "" && host != strings.ToLower(cfg.Domain) && appDomain(r.Context(), host) {
					return "https://" + host
				}
			}
			if cfg.PublicURL != "" {
				return cfg.PublicURL
			}
			return "https://" + cfg.Domain
		}
		scheme := "http"
		if r.TLS != nil || (cfg.BehindProxy && r.Header.Get("X-Forwarded-Proto") == "https") {
			scheme = "https"
		}
		return scheme + "://" + r.Host
	}
}

func (a *api) resetAvailable() bool {
	return a.auth.Mail != nil && a.auth.Mail.Enabled() && a.trustedBase() != ""
}

func (a *api) limited(w http.ResponseWriter, r *http.Request) bool {
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if a.limiter.allow(ip) {
		return false
	}
	writeJSON(w, http.StatusTooManyRequests, errBody("rate_limited", "Too many attempts. Please wait a few minutes."))
	return true
}

func (a *api) resetRequest(w http.ResponseWriter, r *http.Request) {
	if a.limited(w, r) {
		return
	}
	var in struct {
		Email    string
		BotToken string `json:"botToken"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	if a.resetAvailable() {
		if !a.botCheck(w, r, botcheck.PlaceReset, in.BotToken) {
			return
		}
		if err := a.auth.RequestReset(r.Context(), in.Email, a.trustedBase()); err != nil {
			writeErr(w, err)
			return
		}
	}
	// Same answer whether or not the address exists.
	w.WriteHeader(http.StatusNoContent)
}

// signupAvailable: open sign-up needs the setting, working mail (the
// confirmation link goes out by mail) and a trusted address for links.
func (a *api) signupAvailable(ctx context.Context) bool {
	return a.resetAvailable() && a.core.SignupOpen(ctx)
}

// signup registers an account (ADR-0057). The answer never tells whether the
// address already has an account.
func (a *api) signup(w http.ResponseWriter, r *http.Request) {
	if !a.signupAvailable(r.Context()) {
		writeJSON(w, http.StatusForbidden, errBody("signup_closed", "Sign-up is not open on this instance."))
		return
	}
	if !a.signupIP.allow(clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, errBody("rate_limited", "Too many attempts. Please wait a few minutes."))
		return
	}
	var in auth.SignupInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	if !a.botCheck(w, r, botcheck.PlaceSignup, in.BotToken) {
		return
	}
	if in.Locale == "" {
		in.Locale = a.cfg.DefaultLocale
	}
	key := strings.ToLower(strings.TrimSpace(in.Email))
	if a.signupMail.allow(key) {
		if err := a.auth.Signup(r.Context(), in, a.trustedBase(), a.cfg.TermsURL != "" || a.cfg.PrivacyURL != ""); err != nil {
			writeErr(w, err)
			return
		}
	}
	w.WriteHeader(http.StatusAccepted)
}

func (a *api) linkInfo(w http.ResponseWriter, r *http.Request) {
	if a.limited(w, r) {
		return
	}
	info, err := a.auth.Link(r.Context(), chi.URLParam(r, "token"))
	respond(w, info, err)
}

func (a *api) completeLink(w http.ResponseWriter, r *http.Request) {
	if a.limited(w, r) {
		return
	}
	var in struct{ Password string }
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	c, u, err := a.auth.CompleteLink(r.Context(), chi.URLParam(r, "token"), in.Password)
	if err != nil {
		writeErr(w, err)
		return
	}
	http.SetCookie(w, c)
	writeJSON(w, http.StatusOK, u)
}

func (a *api) updateProfile(w http.ResponseWriter, r *http.Request) {
	var in auth.ProfilePatch
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	u, err := a.auth.UpdateProfile(r.Context(), actorOf(r), in)
	respond(w, u, err)
}

func (a *api) changePassword(w http.ResponseWriter, r *http.Request) {
	var in struct{ Current, New string }
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	if err := a.auth.ChangePassword(r.Context(), actorOf(r), in.Current, in.New, auth.SessionID(r)); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) listUsers(w http.ResponseWriter, r *http.Request) {
	us, err := a.auth.Users(r.Context(), actorOf(r))
	respond(w, us, err)
}

func (a *api) inviteUser(w http.ResponseWriter, r *http.Request) {
	var in auth.InviteInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	res, err := a.auth.Invite(r.Context(), actorOf(r), in, a.baseURL(r))
	respondStatus(w, http.StatusCreated, res, err)
}

func (a *api) updateUser(w http.ResponseWriter, r *http.Request) {
	var in auth.UserPatch
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	u, err := a.auth.UpdateUser(r.Context(), actorOf(r), chi.URLParam(r, "id"), in)
	respond(w, u, err)
}

func (a *api) userLink(w http.ResponseWriter, r *http.Request) {
	res, err := a.auth.NewAccountLink(r.Context(), actorOf(r), chi.URLParam(r, "id"), a.baseURL(r))
	respond(w, res, err)
}

// oidcStart sends the browser to the identity provider.
func (a *api) oidcStart(w http.ResponseWriter, r *http.Request) {
	u, c, err := a.auth.OIDCStart(r.Context(), a.baseURL(r), r.URL.Query().Get("return"))
	if err != nil {
		http.Redirect(w, r, "/login?error="+url.QueryEscape(errKey(err)), http.StatusFound)
		return
	}
	http.SetCookie(w, c)
	http.Redirect(w, r, u, http.StatusFound)
}

// oidcCallback finishes the sign-in and continues in the web app.
func (a *api) oidcCallback(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: auth.OIDCCookie, Path: "/api/v1/auth/oidc", MaxAge: -1, HttpOnly: true, Secure: a.cfg.SecureCookies})
	c, ret, err := a.auth.OIDCCallback(r.Context(), a.baseURL(r), r)
	var ce *auth.ConfirmError
	if errors.As(err, &ce) {
		// "Confirm it's you" failed: back to where the person was.
		slog.Info("oidc confirmation failed", "err", err)
		ret := auth.SafeReturn(ce.Return)
		sep := "?"
		if strings.Contains(ret, "?") {
			sep = "&"
		}
		http.Redirect(w, r, ret+sep+"confirm_error="+url.QueryEscape(errKey(err)), http.StatusFound)
		return
	}
	if err != nil {
		slog.Info("oidc sign-in failed", "err", err)
		http.Redirect(w, r, "/login?error="+url.QueryEscape(errKey(err))+"&return="+url.QueryEscape(ret), http.StatusFound)
		return
	}
	if c != nil {
		http.SetCookie(w, c) // a sign-in; a confirmation keeps the session
	}
	http.Redirect(w, r, auth.SafeReturn(ret), http.StatusFound)
}

// haStart sends the browser to Home Assistant's login.
func (a *api) haStart(w http.ResponseWriter, r *http.Request) {
	u, c, err := a.auth.HAStart(r.Context(), a.baseURL(r), r.URL.Query().Get("return"))
	if err != nil {
		http.Redirect(w, r, "/login?error="+url.QueryEscape(errKey(err)), http.StatusFound)
		return
	}
	http.SetCookie(w, c)
	http.Redirect(w, r, u, http.StatusFound)
}

// haCallback finishes the sign-in with Home Assistant.
func (a *api) haCallback(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: auth.HACookie, Path: "/api/v1/auth/ha", MaxAge: -1, HttpOnly: true, Secure: a.cfg.SecureCookies})
	c, ret, err := a.auth.HACallback(r.Context(), a.baseURL(r), r)
	if err != nil {
		slog.Info("home assistant sign-in failed", "err", err)
		http.Redirect(w, r, "/login?error="+url.QueryEscape(errKey(err))+"&return="+url.QueryEscape(ret), http.StatusFound)
		return
	}
	http.SetCookie(w, c)
	http.Redirect(w, r, auth.SafeReturn(ret), http.StatusFound)
}

// errKey is the translation key of an error for redirects to the web app.
func errKey(err error) string {
	var inv *core.InvalidError
	if errors.As(err, &inv) {
		return inv.Key
	}
	return "validation.oidc_failed"
}

// requireFull refuses narrowed tokens (read-only or limited to projects)
// for account and admin changes, so they cannot widen their own rights.
func requireFull(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if actorOf(r).Restricted() {
			writeJSON(w, http.StatusForbidden, errBody("forbidden", "This token cannot change the account."))
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *api) getSettings(w http.ResponseWriter, r *http.Request) {
	s, err := a.core.Settings(r.Context(), actorOf(r))
	respond(w, s, err)
}

func (a *api) putSettings(w http.ResponseWriter, r *http.Request) {
	var in core.SettingsPatch
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	s, err := a.core.UpdateSettings(r.Context(), actorOf(r), in)
	respond(w, s, err)
}
