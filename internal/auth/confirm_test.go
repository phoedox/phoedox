package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/phoedox/phoedox/internal/config"
	"github.com/phoedox/phoedox/internal/core"
	"github.com/phoedox/phoedox/internal/store"
)

func TestConfirmItsYou(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, store.SQLite, filepath.Join(t.TempDir(), "c.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	idp := newFakeIdP(t)
	a := &Auth{DB: db, OIDC: &OIDC{Config: config.OIDC{Issuer: idp.URL, ClientID: "phx", ClientSecret: "s", Scopes: []string{"openid", "email"}, AutoCreate: true, Name: "Firma SSO"}}}
	const base = "https://docs.example.org"
	yes := true

	// run sends the browser through start + callback with the given claims.
	run := func(start func() (string, error), claims map[string]any) (string, error) {
		t.Helper()
		u, err := start()
		if err != nil {
			t.Fatal(err)
		}
		pu, _ := url.Parse(u)
		q := pu.Query()
		claims["nonce"] = q.Get("nonce")
		code := "code-" + q.Get("state")[:8]
		idp.mu.Lock()
		idp.codes[code] = claims
		idp.mu.Unlock()
		r := httptest.NewRequest("GET", "/api/v1/auth/oidc/callback?code="+code+"&state="+url.QueryEscape(q.Get("state")), nil)
		r.AddCookie(&http.Cookie{Name: OIDCCookie, Value: q.Get("state")})
		_, ret, err := a.OIDCCallback(ctx, base, r)
		return ret, err
	}

	// A person who signs in only through SSO.
	var cookie string
	_, err = run(func() (string, error) {
		u, c, err := a.OIDCStart(ctx, base, "/")
		if c != nil {
			cookie = c.Value
		}
		return u, err
	}, map[string]any{"sub": "s1", "email": "sso@example.org", "email_verified": yes})
	if err != nil {
		t.Fatal(err)
	}
	u, _ := db.UserByEmail(ctx, "sso@example.org")
	me := core.Actor{User: u, Via: "web"}
	sessions, _ := db.Query(ctx, `SELECT id FROM sessions WHERE user_id = ?`, u.ID)
	var session string
	for sessions.Next() {
		_ = sessions.Scan(&session)
	}
	sessions.Close()
	_ = cookie

	// A fresh sign-in counts as confirmed (the ten-minute rule).
	if err := a.RequireConfirmed(ctx, me, session, "", ""); err != nil {
		t.Fatalf("fresh session: %v", err)
	}
	info, _ := a.ConfirmStatus(ctx, me, session)
	if !info.Confirmed || info.Password || info.Code || info.Passkey || info.SSO != "Firma SSO" {
		t.Fatalf("status: %+v", info)
	}
	// An hour later it does not.
	_, _ = db.Exec(ctx, `UPDATE sessions SET created_at = ? WHERE id = ?`, store.Time{Time: time.Now().Add(-time.Hour)}, session)
	if err := a.RequireConfirmed(ctx, me, session, "", ""); keyOf(err) != "validation.confirm_needed" {
		t.Fatalf("old session: %v", err)
	}

	confirm := func(claims map[string]any) (string, error) {
		return run(func() (string, error) {
			u, _, err := a.OIDCConfirmStart(ctx, me, session, base, "/p/x/settings")
			if err == nil && (!strings.Contains(u, "prompt=login") || !strings.Contains(u, "max_age=0")) {
				t.Fatalf("confirm url without prompt=login/max_age=0: %s", u)
			}
			return u, err
		}, claims)
	}
	// The provider did not ask again: auth_time from before the start.
	_, err = confirm(map[string]any{"sub": "s1", "email": "sso@example.org", "email_verified": yes, "auth_time": time.Now().Add(-2 * time.Hour).Unix()})
	var ce *ConfirmError
	if !errors.As(err, &ce) || keyOf(err) != "validation.confirm_provider_stale" || ce.Return != "/p/x/settings" {
		t.Fatalf("stale auth_time: %v", err)
	}
	// Another account at the provider.
	if _, err := confirm(map[string]any{"sub": "s9", "email": "other@example.org", "email_verified": yes, "auth_time": time.Now().Unix()}); keyOf(err) != "validation.confirm_other_account" {
		t.Fatalf("other account: %v", err)
	}
	if err := a.RequireConfirmed(ctx, me, session, "", ""); err == nil {
		t.Fatal("failed confirmations must not confirm")
	}
	// A fresh sign-in at the provider confirms for five minutes.
	ret, err := confirm(map[string]any{"sub": "s1", "email": "sso@example.org", "email_verified": yes, "auth_time": time.Now().Unix()})
	if err != nil || ret != "/p/x/settings?confirmed=1" {
		t.Fatalf("confirm: %v %q", err, ret)
	}
	if err := a.RequireConfirmed(ctx, me, session, "", ""); err != nil {
		t.Fatalf("confirmed: %v", err)
	}
	_, _ = db.Exec(ctx, `UPDATE sessions SET confirmed_at = ? WHERE id = ?`, store.Time{Time: time.Now().Add(-6 * time.Minute)}, session)
	if err := a.RequireConfirmed(ctx, me, session, "", ""); keyOf(err) != "validation.confirm_needed" {
		t.Fatalf("expired confirmation: %v", err)
	}
	// Tokens and other clients have no session to confirm.
	if err := a.RequireConfirmed(ctx, core.Actor{User: u, Via: "api"}, "", "", ""); keyOf(err) != "validation.confirm_needed" {
		t.Fatalf("token: %v", err)
	}

	// People with a password confirm with it.
	pw, _ := a.CreateUser(ctx, "pw@example.org", "PW", "sehr-geheimes-passwort", false)
	pwActor := core.Actor{User: pw, Via: "web"}
	pwCookie, err := a.startSession(ctx, pw)
	if err != nil {
		t.Fatal(err)
	}
	pwSession := HashSecret(pwCookie.Value)
	_, _ = db.Exec(ctx, `UPDATE sessions SET created_at = ? WHERE id = ?`, store.Time{Time: time.Now().Add(-time.Hour)}, pwSession)
	if _, err := a.ConfirmWith(ctx, pwActor, pwSession, "falsch", ""); keyOf(err) != "validation.password_wrong" {
		t.Fatalf("wrong password: %v", err)
	}
	if info, err := a.ConfirmWith(ctx, pwActor, pwSession, "sehr-geheimes-passwort", ""); err != nil || !info.Confirmed || !info.Password || info.SSO != "" {
		t.Fatalf("password: %v %+v", err, info)
	}
	// API clients may still send the password along.
	if err := a.RequireConfirmed(ctx, core.Actor{User: pw, Via: "api"}, "", "sehr-geheimes-passwort", ""); err != nil {
		t.Fatalf("api with password: %v", err)
	}
}
