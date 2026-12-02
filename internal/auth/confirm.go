package auth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/phoedox/phoedox/internal/core"
	"github.com/phoedox/phoedox/internal/store"
)

// "Confirm it's you" (ADR-0101): risky actions (deleting a project or the
// account, turning off two-factor authentication, new recovery codes) need
// a session that confirmed the person a moment ago. People confirm with
// whatever they have: password, authenticator code, passkey, or a fresh
// sign-in at the SSO provider. A session that started within the last ten
// minutes counts as confirmed too: that is the fallback when a provider
// does not ask for the sign-in again, and for sign-in methods Phoedox
// cannot ask again (Home Assistant).

// confirmValid is how long a confirmation holds in its session.
const confirmValid = 5 * time.Minute

const kindPasskeyConfirm = "webauthn_confirm"

// ConfirmInfo tells the web which ways to confirm the person exist.
type ConfirmInfo struct {
	// Confirmed: risky actions may run now, until Until.
	Confirmed bool       `json:"confirmed"`
	Until     *time.Time `json:"until,omitempty"`
	Password  bool       `json:"password"`
	Code      bool       `json:"code"`
	Passkey   bool       `json:"passkey"`
	// SSO names the sign-in provider when the person signs in through it.
	SSO string `json:"sso,omitempty"`
}

func confirmNeeded() error {
	return core.Invalid("validation.confirm_needed", nil, "confirm that it is you first")
}

// confirmedUntil returns until when the session counts as confirmed (zero if not).
func (a *Auth) confirmedUntil(ctx context.Context, session string) time.Time {
	if session == "" {
		return time.Time{}
	}
	var until time.Time
	if t, err := a.DB.SessionConfirmed(ctx, session); err == nil && !t.IsZero() {
		until = t.Add(confirmValid)
	}
	if t, err := a.DB.SessionCreated(ctx, session); err == nil {
		if u := t.Add(recentLogin); u.After(until) {
			until = u
		}
	}
	if until.Before(time.Now()) {
		return time.Time{}
	}
	return until
}

// ConfirmStatus is the state of the session and the ways to confirm.
func (a *Auth) ConfirmStatus(ctx context.Context, actor core.Actor, session string) (ConfirmInfo, error) {
	u, err := a.DB.UserByID(ctx, actor.User.ID)
	if err != nil {
		return ConfirmInfo{}, err
	}
	info := ConfirmInfo{Password: u.HasPassword, Code: a.totpActive(ctx, u.ID)}
	if ps, err := a.DB.Passkeys(ctx, u.ID); err == nil && len(ps) > 0 {
		info.Passkey = true
	}
	if a.OIDC != nil && a.OIDC.Config.Enabled() && a.DB.HasIdentity(ctx, u.ID, a.OIDC.Config.Issuer) {
		info.SSO = a.OIDC.Config.Name
		if info.SSO == "" {
			info.SSO = "SSO"
		}
	}
	if until := a.confirmedUntil(ctx, session); !until.IsZero() {
		info.Confirmed, info.Until = true, &until
	}
	return info, nil
}

// checkSecret checks a password (accounts with one) or an authenticator code.
func (a *Auth) checkSecret(ctx context.Context, u store.User, password, code string) error {
	switch {
	case password != "" && u.HasPassword:
		if !VerifyPassword(u.PasswordHash, password) {
			return core.Invalid("validation.password_wrong", nil, "the current password is wrong")
		}
		return nil
	case code != "" && a.totpActive(ctx, u.ID):
		return a.checkTOTP(ctx, u.ID, code, false)
	}
	return confirmNeeded()
}

// ConfirmWith confirms the session with a password or authenticator code.
func (a *Auth) ConfirmWith(ctx context.Context, actor core.Actor, session, password, code string) (ConfirmInfo, error) {
	if session == "" || actor.Via != "web" {
		return ConfirmInfo{}, core.ErrForbidden
	}
	u, err := a.DB.UserByID(ctx, actor.User.ID)
	if err != nil {
		return ConfirmInfo{}, err
	}
	if err := a.checkSecret(ctx, u, password, code); err != nil {
		return ConfirmInfo{}, err
	}
	return a.markConfirmed(ctx, actor, session, map[string]string{"method": map[bool]string{true: "password", false: "code"}[password != ""]})
}

func (a *Auth) markConfirmed(ctx context.Context, actor core.Actor, session string, data any) (ConfirmInfo, error) {
	if err := a.DB.ConfirmSession(ctx, session); err != nil {
		return ConfirmInfo{}, err
	}
	_ = a.DB.AddEvent(ctx, actor.String(), "auth.confirm", actor.User.ID, data)
	return a.ConfirmStatus(ctx, actor, session)
}

// RequireConfirmed checks before a risky action. A password or code sent
// with the request (API clients) counts as well as a confirmed session.
func (a *Auth) RequireConfirmed(ctx context.Context, actor core.Actor, session, password, code string) error {
	if password != "" || code != "" {
		u, err := a.DB.UserByID(ctx, actor.User.ID)
		if err != nil {
			return err
		}
		if err := a.checkSecret(ctx, u, password, code); err != nil {
			return err
		}
		if session != "" {
			_ = a.DB.ConfirmSession(ctx, session)
		}
		return nil
	}
	if actor.Via == "web" && !a.confirmedUntil(ctx, session).IsZero() {
		return nil
	}
	return confirmNeeded()
}

// BeginPasskeyConfirm starts confirming with one of the person's passkeys.
func (a *Auth) BeginPasskeyConfirm(ctx context.Context, actor core.Actor, session, base string) (any, string, error) {
	if session == "" || actor.Via != "web" {
		return nil, "", core.ErrForbidden
	}
	rp, err := relyingParty(base)
	if err != nil {
		return nil, "", err
	}
	u, err := a.DB.UserByID(ctx, actor.User.ID)
	if err != nil {
		return nil, "", err
	}
	w, err := a.loadWAUser(ctx, u)
	if err != nil {
		return nil, "", err
	}
	if len(w.creds) == 0 {
		return nil, "", passkeyFailed(errors.New("no passkeys"))
	}
	opts, sd, err := rp.BeginLogin(w)
	if err != nil {
		return nil, "", err
	}
	data, _ := json.Marshal(struct {
		Session  string               `json:"session"`
		WebAuthn webauthn.SessionData `json:"webauthn"`
	}{session, *sd})
	token, err := a.newChallenge(ctx, u.ID, kindPasskeyConfirm, string(data))
	return opts, token, err
}

// FinishPasskeyConfirm checks the passkey answer and confirms the session.
func (a *Auth) FinishPasskeyConfirm(ctx context.Context, actor core.Actor, session, token, base string, r *http.Request) (ConfirmInfo, error) {
	c, err := a.takeChallenge(ctx, token, kindPasskeyConfirm)
	if err != nil {
		return ConfirmInfo{}, err
	}
	_ = a.DB.DeleteChallenge(ctx, c.ID)
	var data struct {
		Session  string               `json:"session"`
		WebAuthn webauthn.SessionData `json:"webauthn"`
	}
	if err := json.Unmarshal([]byte(c.Data), &data); err != nil {
		return ConfirmInfo{}, err
	}
	if c.UserID != actor.User.ID || data.Session != session {
		return ConfirmInfo{}, challengeInvalid()
	}
	rp, err := relyingParty(base)
	if err != nil {
		return ConfirmInfo{}, err
	}
	u, err := a.DB.UserByID(ctx, actor.User.ID)
	if err != nil {
		return ConfirmInfo{}, err
	}
	w, err := a.loadWAUser(ctx, u)
	if err != nil {
		return ConfirmInfo{}, err
	}
	cred, err := rp.FinishLogin(w, data.WebAuthn, r)
	if err != nil {
		return ConfirmInfo{}, passkeyFailed(err)
	}
	a.savePasskeyUse(ctx, cred)
	return a.markConfirmed(ctx, actor, session, map[string]string{"method": "passkey"})
}

// ConfirmError is a failed confirmation at the SSO provider: the web goes
// back to where the person was, not to the sign-in page.
type ConfirmError struct {
	Err    error
	Return string
}

func (e *ConfirmError) Error() string { return e.Err.Error() }
func (e *ConfirmError) Unwrap() error { return e.Err }

// confirmReturn adds a marker for the web to a local path.
func confirmReturn(path, key, value string) string {
	path = SafeReturn(path)
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	return path + sep + key + "=" + url.QueryEscape(value)
}
