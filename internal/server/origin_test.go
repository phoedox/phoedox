package server

import (
	"net/http/httptest"
	"testing"

	"github.com/phoedox/phoedox/internal/config"
)

func TestRequestOrigin(t *testing.T) {
	cfg := config.Config{PublicURL: "https://app.example.org", RendererTarget: "http://phoedox"}
	for _, c := range []struct{ host, want string }{
		{"app.example.org", "https://app.example.org"},
		{"other.example.org", "https://other.example.org"},
		// The server-side browser comes over plain http: its frames must accept the http page.
		{"phoedox", "http://phoedox"},
	} {
		r := httptest.NewRequest("GET", "/app-frame/x/", nil)
		r.Host = c.host
		if got := requestOrigin(cfg, r); got != c.want {
			t.Errorf("%s: got %s, want %s", c.host, got, c.want)
		}
	}
	cfg.RendererTarget = ""
	r := httptest.NewRequest("GET", "/app-frame/x/", nil)
	r.Host = "phoedox"
	if got := requestOrigin(cfg, r); got != "https://phoedox" {
		t.Errorf("without a renderer target: got %s", got)
	}
}
