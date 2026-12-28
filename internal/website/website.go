// Package website serves the product website (phoedox.com, ADR-0054) as its
// own service: the static pages from website/dist in two languages, legal
// pages and the contact address from files of the operator.
package website

import (
	"html/template"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/phoedox/phoedox/internal/publish"
)

// Website serves the built pages (Web) for every host. Legal pages and the
// contact address come from files of the operator in Dir (impressum.md,
// datenschutz.md, their English versions imprint.md and privacy.md,
// contact.txt) and are missing until those exist.
type Website struct {
	Dir string
	Web fs.FS
}

// legalPages are the operator's texts by path; the English ones fall back to
// the German text while the operator has no translation.
var legalPages = map[string]struct{ file, fallback, title, lang string }{
	"/impressum":   {"impressum.md", "", "Impressum", "de"},
	"/datenschutz": {"datenschutz.md", "", "Datenschutz", "de"},
	"/imprint":     {"imprint.md", "impressum.md", "Legal notice", "en"},
	"/privacy":     {"privacy.md", "datenschutz.md", "Privacy policy", "en"},
}

var legalPage = template.Must(template.New("legal").Parse(`<!doctype html><html lang="{{.Lang}}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>{{.Title}} – Phoedox</title><link rel="icon" href="/logo.svg">
<style>body{margin:0 auto;max-width:760px;padding:32px 16px 80px;font:16px/1.65 system-ui,sans-serif;color:#1f1a17;background:#f6f4f2}
a{color:#b84a0c}@media (prefers-color-scheme:dark){body{color:#eee7e1;background:#14110f}a{color:#f26a1b}}</style></head>
<body><p><a href="/">← Phoedox</a></p>{{.Body}}</body></html>`))

// ServeHTTP serves the website; /healthz answers for the probes.
func (s *Website) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/healthz" {
		_, _ = w.Write([]byte("ok"))
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.serve(w, r)
}

func (s *Website) serve(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
	h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; font-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'")
	p := path.Clean(r.URL.Path)
	switch {
	case p == "/" || p == "/index.html":
		h.Add("Vary", "Accept-Language, Cookie")
		lang := s.pickLang(w, r)
		if lang == "de" {
			http.Redirect(w, r, "/de/", http.StatusFound)
			return
		}
		s.file(w, r, "index.html", "no-cache")
	case p == "/de":
		s.pickLang(w, r)
		s.file(w, r, "de/index.html", "no-cache")
	case p == "/robots.txt":
		h.Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("User-agent: *\nAllow: /\n"))
	case legalPages[p].file != "":
		lp := legalPages[p]
		if s.Dir == "" {
			http.NotFound(w, r)
			return
		}
		b, err := os.ReadFile(filepath.Join(s.Dir, lp.file))
		if err != nil && lp.fallback != "" {
			b, err = os.ReadFile(filepath.Join(s.Dir, lp.fallback))
			lp.lang = "de"
		}
		if err != nil {
			http.NotFound(w, r)
			return
		}
		h.Set("Content-Type", "text/html; charset=utf-8")
		_ = legalPage.Execute(w, map[string]any{"Title": lp.title, "Lang": lp.lang, "Body": template.HTML(publish.Markdown(string(b), publish.Links{}))})
	case p == "/kontakt":
		// The operator's contact address (contact.txt), e.g. for offers.
		b, err := os.ReadFile(filepath.Join(s.Dir, "contact.txt"))
		addr := strings.TrimSpace(string(b))
		if s.Dir == "" || err != nil || !strings.Contains(addr, "@") || strings.ContainsAny(addr, " \r\n<>\"?") {
			http.NotFound(w, r)
			return
		}
		http.Redirect(w, r, "mailto:"+addr, http.StatusFound)
	case strings.HasPrefix(p, "/assets/") || p == "/logo.svg":
		s.file(w, r, strings.TrimPrefix(p, "/"), "public, max-age=31536000, immutable")
	default:
		http.Redirect(w, r, "/", http.StatusFound)
	}
}

// pickLang returns the website language: ?lang= (remembered in a cookie,
// the site's only one), then the cookie, then the browser's first choice.
func (s *Website) pickLang(w http.ResponseWriter, r *http.Request) string {
	if l := r.URL.Query().Get("lang"); l == "de" || l == "en" {
		http.SetCookie(w, &http.Cookie{Name: "phx_lang", Value: l, Path: "/", MaxAge: 365 * 24 * 3600, SameSite: http.SameSiteLaxMode, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"})
		return l
	}
	if c, err := r.Cookie("phx_lang"); err == nil && (c.Value == "de" || c.Value == "en") {
		return c.Value
	}
	first, _, _ := strings.Cut(r.Header.Get("Accept-Language"), ",")
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(first)), "de") {
		return "de"
	}
	return "en"
}

func (s *Website) file(w http.ResponseWriter, r *http.Request, name, cache string) {
	b, err := fs.ReadFile(s.Web, name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	ct := mime.TypeByExtension(path.Ext(name))
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", cache)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(b)
}
