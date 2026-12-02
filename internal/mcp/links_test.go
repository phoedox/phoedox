package mcp

import (
	"context"
	"testing"

	"github.com/phoedox/phoedox/internal/core"
)

func TestLinksUseConnectedHost(t *testing.T) {
	old := linkSvc
	t.Cleanup(func() { linkSvc = old })
	linkSvc = &core.Service{PublicURL: "https://app.example.com"}
	// A project: slug and owner, no projectId.
	v := map[string]any{"slug": "docs", "ownerId": "u1", "name": "Docs"}
	get := func(ctx context.Context) string {
		m, _ := withURLs(ctx, v).(map[string]any)
		s, _ := m["url"].(string)
		return s
	}
	if u := get(context.Background()); u != "https://app.example.com/p/docs" {
		t.Fatalf("default base: %q", u)
	}
	ctx := context.WithValue(context.Background(), baseKey{}, "https://docs.firma.example")
	if u := get(ctx); u != "https://docs.firma.example/p/docs" {
		t.Fatalf("org domain base: %q", u)
	}
}
