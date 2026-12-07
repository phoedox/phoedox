package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestSPAOldAssetsAreNotFound(t *testing.T) {
	web := fstest.MapFS{
		"index.html":             {Data: []byte("<!doctype html><title>app</title>")},
		"assets/mermaid-NEW1.js": {Data: []byte("export default 1")},
	}
	h := spa(web)
	get := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	if rec := get("/assets/mermaid-NEW1.js"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "export") {
		t.Fatalf("current asset: %d %q", rec.Code, rec.Body.String())
	}
	if rec := get("/assets/mermaid-OLD0.js"); rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), "<title>app") {
		t.Fatalf("old asset: %d %q", rec.Code, rec.Body.String())
	}
	if rec := get("/p/demo/d/network"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "<title>app") {
		t.Fatalf("client route: %d", rec.Code)
	}
}
