package server

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestOAuthAllowedRoutes(t *testing.T) {
	for _, c := range []struct {
		method, path string
		ok           bool
	}{
		{"GET", "/api/v1/projects", true},
		{"POST", "/api/v1/projects", true},
		{"GET", "/api/v1/projects/demo", true},
		{"PATCH", "/api/v1/projects/demo", true},
		{"DELETE", "/api/v1/projects/demo", false},
		{"GET", "/api/v1/projects/demo/documents", true},
		{"PUT", "/api/v1/projects/demo/documents/x", true},
		{"POST", "/api/v1/projects/demo/tasks", true},
		{"PUT", "/api/v1/projects/demo/apps/x/storage/k", true},
		{"GET", "/api/v1/projects/demo/instructions", true},
		{"GET", "/api/v1/projects/demo/decisions", true},
		{"POST", "/api/v1/projects/demo/runners", false},
		{"PUT", "/api/v1/projects/demo/rules/x", false},
		{"POST", "/api/v1/projects/demo/members", false},
		{"POST", "/api/v1/projects/demo/webhooks", true},
		{"POST", "/api/v1/projects/demo/terminal", false},
		{"POST", "/api/v1/projects/demo/agents/x/actions", false},
		{"GET", "/api/v1/projects/demo/env", false},
		{"PUT", "/api/v1/projects/demo/visibility", false},
		{"POST", "/api/v1/projects/demo/share-links", false},
		{"GET", "/api/v1/me", true},
		{"PATCH", "/api/v1/me", false},
		{"POST", "/api/v1/tokens", false},
		{"GET", "/api/v1/tokens", false},
		{"GET", "/api/v1/orgs", true},
		{"POST", "/api/v1/orgs", false},
		{"GET", "/api/v1/admin/usage", false},
		{"POST", "/api/v1/me/ai-credits/buy", false},
		{"GET", "/api/v1/files/abc", true},
		{"PATCH", "/api/v1/uploads/abc", true},
	} {
		if got := oauthAllowed(c.method, c.path); got != c.ok {
			t.Errorf("%s %s: %v, want %v", c.method, c.path, got, c.ok)
		}
	}
}

// TestOAuthOnREST: apps that ask for the REST API (resource <base>/api/v1
// or scope api) get tokens that work there like API tokens; a request
// marked X-Phoedox-AI follows the rules for AI clients.
func TestOAuthOnREST(t *testing.T) {
	srv, _ := oauthServer(t)
	browser := &httpClient{t: t, base: srv.URL}
	browser.json("POST", "/api/v1/auth/login", map[string]string{"email": "admin@coph.dev", "password": "sehr-geheimes-passwort"})
	if code, _ := browser.json("POST", "/api/v1/projects", map[string]any{"slug": "work", "name": "Work"}); code != 201 {
		t.Fatalf("project: %d", code)
	}

	// discovery: the REST API names its authorization server
	req, _ := http.NewRequest("GET", srv.URL+"/api/v1/projects", nil)
	req.Header.Set("Authorization", "Bearer phxo_unknown")
	res, _ := http.DefaultClient.Do(req)
	if res.StatusCode != 401 || !strings.Contains(res.Header.Get("WWW-Authenticate"), "/.well-known/oauth-protected-resource/api/v1") {
		t.Fatalf("401 header: %d %q", res.StatusCode, res.Header.Get("WWW-Authenticate"))
	}
	res, _ = http.Get(srv.URL + "/.well-known/oauth-protected-resource/api/v1")
	var meta map[string]any
	_ = json.NewDecoder(res.Body).Decode(&meta)
	res.Body.Close()
	if meta["resource"] != srv.URL+"/api/v1" {
		t.Fatalf("resource metadata: %v", meta)
	}

	_, reg := (&httpClient{t: t, base: srv.URL}).json("POST", "/oauth/register", map[string]any{"redirect_uris": []string{"http://127.0.0.1/cb"}, "client_name": "Coder"})
	clientID := reg["client_id"].(string)
	grant := func(query url.Values, body map[string]any) (string, map[string]any) {
		t.Helper()
		verifier, challenge := pkce()
		q := url.Values{"response_type": {"code"}, "client_id": {clientID}, "redirect_uri": {"http://127.0.0.1:5000/cb"},
			"code_challenge": {challenge}, "code_challenge_method": {"S256"}}
		for k, v := range query {
			q[k] = v
		}
		code, info := browser.json("GET", "/api/v1/oauth/request?"+q.Encode(), nil)
		if code != 200 {
			t.Fatalf("request: %d %v", code, info)
		}
		in := map[string]any{"approve": true, "resource": info["resource"]}
		for k := range q {
			if k != "resource" {
				in[k] = q.Get(k)
			}
		}
		for k, v := range body {
			in[k] = v
		}
		_, out := browser.json("POST", "/api/v1/oauth/authorize", in)
		ru, _ := url.Parse(out["redirect"].(string))
		form := url.Values{"grant_type": {"authorization_code"}, "code": {ru.Query().Get("code")}, "redirect_uri": {"http://127.0.0.1:5000/cb"},
			"client_id": {clientID}, "code_verifier": {verifier}}
		_, tok := postForm(t, srv.URL+"/oauth/token", form)
		access, _ := tok["access_token"].(string)
		return access, info
	}
	call := func(token, method, path string, ai ...bool) int {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader("{}"))
		req.Header.Set("Authorization", "Bearer "+token)
		if len(ai) > 0 && ai[0] {
			req.Header.Set("X-Phoedox-AI", "1")
		}
		req.Header.Set("Content-Type", "application/json")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}

	// scope api without a resource → REST API only
	apiTok, info := grant(url.Values{"scope": {"api"}}, nil)
	if info["resource"] != srv.URL+"/api/v1" {
		t.Fatalf("resource from scope: %v", info)
	}
	if code := call(apiTok, "GET", "/api/v1/projects/work/documents"); code != 200 {
		t.Fatalf("documents with API token: %d", code)
	}
	// binding instructions answer with an ETag; the same version gives 304
	for _, path := range []string{"/api/v1/projects/work/instructions", "/api/v1/projects/work/instructions/agents.md"} {
		req, _ := http.NewRequest("GET", srv.URL+path, nil)
		req.Header.Set("Authorization", "Bearer "+apiTok)
		res, _ := http.DefaultClient.Do(req)
		res.Body.Close()
		etag := res.Header.Get("ETag")
		if res.StatusCode != 200 || etag == "" {
			t.Fatalf("%s: %d %q", path, res.StatusCode, etag)
		}
		req.Header.Set("If-None-Match", etag)
		if res, _ = http.DefaultClient.Do(req); res.StatusCode != 304 {
			t.Fatalf("%s with If-None-Match: %d", path, res.StatusCode)
		}
		res.Body.Close()
	}
	for _, c := range []struct{ method, path string }{{"POST", "/api/v1/tokens"}, {"PATCH", "/api/v1/me"}, {"POST", "/api/v1/projects/work/members"}, {"DELETE", "/api/v1/projects/work"}} {
		if code := call(apiTok, c.method, c.path); code != 403 {
			t.Fatalf("%s %s with OAuth token: %d", c.method, c.path, code)
		}
	}
	if code := call(apiTok, "POST", "/mcp"); code != 401 {
		t.Fatalf("API-only token on MCP: %d", code)
	}

	// API rights: the project's AI mode does not apply, unless the tool
	// marks a request as coming from an AI
	if code, out := browser.json("PATCH", "/api/v1/projects/work", map[string]any{"name": "Work", "aiWriteMode": "off"}); code != 200 {
		t.Fatalf("AI off: %d %v", code, out)
	}
	if code := call(apiTok, "GET", "/api/v1/projects/work/documents"); code != 200 {
		t.Fatalf("tool with AI off: %d", code)
	}
	if code := call(apiTok, "GET", "/api/v1/projects/work/documents", true); code != 404 {
		t.Fatalf("AI request with AI off: %d", code)
	}

	// both resources at once
	both, info := grant(url.Values{"resource": {srv.URL + "/mcp", srv.URL + "/api/v1"}}, nil)
	if apis, _ := info["apis"].([]any); len(apis) != 2 {
		t.Fatalf("apis: %v", info)
	}
	if code := call(both, "GET", "/api/v1/projects"); code != 200 {
		t.Fatalf("REST with mcp+api grant: %d", code)
	}

	// a token request may not ask for a resource the grant does not cover
	if code, out := postForm(t, srv.URL+"/oauth/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {"x"}, "client_id": {clientID}, "resource": {"https://elsewhere.example/api"}}); code != 400 || out["error"] != "invalid_target" {
		t.Fatalf("foreign resource: %d %v", code, out)
	}

	// read-only consent stays read-only on REST
	ro, _ := grant(url.Values{"scope": {"api"}}, map[string]any{"access": "read"})
	if code := call(ro, "POST", "/api/v1/projects/work/documents"); code != 403 {
		t.Fatalf("write with read-only grant: %d", code)
	}
}
