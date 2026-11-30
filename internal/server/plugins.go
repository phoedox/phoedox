package server

import (
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/phoedox/phoedox/internal/core"
	"github.com/phoedox/phoedox/internal/plugins"
)

func (a *api) listPlugins(w http.ResponseWriter, r *http.Request) {
	list, err := a.core.InstalledPlugins(r.Context(), actorOf(r))
	respond(w, map[string]any{"plugins": list, "store": a.core.Plugins.Store != nil, "enabled": a.core.Plugins.Runtime != nil,
		"unsigned": a.core.Plugins.AllowUnsigned}, err)
}

// uploadPlugin installs a package sent as the request body. The optional
// Phoedox-Signature header ("keyId:base64") carries its signature.
func (a *api) uploadPlugin(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, plugins.MaxPackage))
	if err != nil {
		writeErr(w, core.Invalid("validation.plugin_package", map[string]any{"reason": "size"}, "the package is larger than %d MB", plugins.MaxPackage>>20))
		return
	}
	var sig *plugins.Signature
	if h := r.Header.Get("Phoedox-Signature"); h != "" {
		id, s, _ := strings.Cut(h, ":")
		sig = &plugins.Signature{KeyID: id, Sig: s}
	}
	info, err := a.core.InstallPlugin(r.Context(), actorOf(r), data, sig, "upload")
	respondStatus(w, http.StatusCreated, info, err)
}

func (a *api) pluginCatalog(w http.ResponseWriter, r *http.Request) {
	list, err := a.core.PluginCatalog(r.Context(), actorOf(r))
	respond(w, list, err)
}

func (a *api) pluginCollections(w http.ResponseWriter, r *http.Request) {
	list, err := a.core.PluginCollections(r.Context(), actorOf(r))
	respond(w, list, err)
}

func (a *api) installFromStore(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID      string `json:"id"`
		Version string `json:"version"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	info, err := a.core.InstallFromStore(r.Context(), actorOf(r), in.ID, in.Version)
	respondStatus(w, http.StatusCreated, info, err)
}

func (a *api) patchPlugin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Enabled bool `json:"enabled"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	info, err := a.core.SetPluginEnabled(r.Context(), actorOf(r), chi.URLParam(r, "id"), in.Enabled)
	respond(w, info, err)
}

func (a *api) deletePlugin(w http.ResponseWriter, r *http.Request) {
	respond(w, map[string]bool{"ok": true}, a.core.UninstallPlugin(r.Context(), actorOf(r), chi.URLParam(r, "id")))
}

func (a *api) pluginLogs(w http.ResponseWriter, r *http.Request) {
	logs, err := a.core.PluginLogs(r.Context(), actorOf(r), chi.URLParam(r, "id"))
	respond(w, logs, err)
}

func (a *api) pluginLicense(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		writeErr(w, err)
		return
	}
	info, err := a.core.SetPluginLicense(r.Context(), actorOf(r), chi.URLParam(r, "id"), json.RawMessage(raw))
	respond(w, info, err)
}

func (a *api) redeemLicense(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code string `json:"code"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	info, err := a.core.RedeemPluginLicense(r.Context(), actorOf(r), chi.URLParam(r, "id"), in.Code)
	respond(w, info, err)
}

func (a *api) projectPlugins(w http.ResponseWriter, r *http.Request) {
	list, err := a.core.ProjectPlugins(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, list, err)
}

func (a *api) pluginDocTypes(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.PluginDocTypes(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, v, err)
}

func (a *api) movedUI(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.MovedUI(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "key"))
	respond(w, v, err)
}

func (a *api) movedDocType(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.MovedDocType(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "type"))
	respond(w, v, err)
}

// renderPluginDoc draws a plugin document as SVG (doc_render), e.g. to print it.
func (a *api) renderPluginDoc(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	width, _ := strconv.Atoi(q.Get("width"))
	svg, err := a.core.RenderPluginDoc(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "d"), q.Get("options"), q.Get("locale"), width)
	respond(w, map[string]string{"svg": svg}, err)
}

func (a *api) pluginBlocks(w http.ResponseWriter, r *http.Request) {
	list, err := a.core.PluginBlocks(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, list, err)
}

// renderPluginBlock draws a plugin block (ADR-0086) as SVG with its problems.
func (a *api) renderPluginBlock(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Source string `json:"source"`
		Locale string `json:"locale"`
		Width  int    `json:"width"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	res, err := a.core.RenderPluginBlock(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "kind"), in.Source, in.Locale, in.Width)
	respond(w, res, err)
}

func (a *api) setProjectPlugin(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Enabled bool `json:"enabled"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	err := a.core.SetProjectPlugin(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"), in.Enabled)
	respond(w, map[string]bool{"ok": true}, err)
}

func (a *api) setPluginSecrets(w http.ResponseWriter, r *http.Request) {
	var in map[string]string
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	err := a.core.SetPluginSecrets(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"), in)
	respond(w, map[string]bool{"ok": true}, err)
}

// setPluginSettings stores options of a plugin in a project (owners); null
// resets an option to its default. The answer holds all current values.
func (a *api) setPluginSettings(w http.ResponseWriter, r *http.Request) {
	var in map[string]any
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	out, err := a.core.SetPluginSettings(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"), in)
	respond(w, out, err)
}

func (a *api) pluginTool(w http.ResponseWriter, r *http.Request) {
	// Up to 8 MB: imports (e.g. a GEDCOM file) go through plugin tools.
	args, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 8<<20))
	if err != nil {
		writeErr(w, err)
		return
	}
	if len(strings.TrimSpace(string(args))) == 0 {
		args = []byte("{}")
	}
	if !json.Valid(args) {
		writeErr(w, core.Invalid("validation.json", nil, "the body is not JSON"))
		return
	}
	out, err := a.core.PluginTool(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"), chi.URLParam(r, "tool"), args)
	respond(w, out, err)
}

// pluginPages and pluginImporters list the page templates and importers of
// the project's plugins; runImporter gives a file to one (ADR-0098).
func (a *api) pluginPages(w http.ResponseWriter, r *http.Request) {
	out, err := a.core.PluginPages(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, out, err)
}

func (a *api) pluginImporters(w http.ResponseWriter, r *http.Request) {
	out, err := a.core.PluginImporters(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, out, err)
}

func (a *api) runImporter(w http.ResponseWriter, r *http.Request) {
	var in core.ImportInput
	// Up to 8 MB, like plugin tools.
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20)).Decode(&in); err != nil {
		writeErr(w, core.Invalid("validation.json", nil, "the body is not JSON"))
		return
	}
	out, err := a.core.RunImporter(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"), chi.URLParam(r, "importer"), in)
	respond(w, out, err)
}

// pluginFile serves frontend files of a plugin. The version is part of the
// path, so files can be cached for good.
func (a *api) pluginFile(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "*")
	b, err := a.core.PluginFile(r.Context(), actorOf(r), chi.URLParam(r, "id"), chi.URLParam(r, "v"), name)
	if err != nil {
		writeErr(w, err)
		return
	}
	ct := mime.TypeByExtension(path.Ext(name))
	switch path.Ext(name) {
	case ".js", ".mjs":
		ct = "text/javascript; charset=utf-8"
	case ".json":
		ct = "application/json"
	case ".css":
		ct = "text/css; charset=utf-8"
	case ".svg":
		// Logos and icons: shown with <img>; opened directly they run nothing.
		ct = "image/svg+xml"
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	}
	if ct == "" || strings.HasPrefix(ct, "text/html") {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	_, _ = w.Write(b)
}
