package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/plugins"
	"github.com/phoedox/phoedox/internal/store"
	"github.com/phoedox/phoedox/internal/textextract"
)

// Plugin document types (ADR-0087): a plugin adds a type of document. Its
// documents keep their content as JSON in the document; the plugin's
// frontend element shows and edits it, the optional backend export
// doc_validate checks it (and gives the text for search and mentions)
// before it is saved, whoever writes it (web, MCP, other plugins).

// PluginDocType is a document type a project's plugins add.
type PluginDocType struct {
	Type        string                   `json:"type"`
	Label       string                   `json:"label"`
	Description string                   `json:"description,omitempty"`
	Icon        string                   `json:"icon,omitempty"`
	I18n        map[string]plugins.Texts `json:"i18n,omitempty"`
	Plugin      string                   `json:"plugin"`
	Version     string                   `json:"version"`
	Element     string                   `json:"element"`
	Frontend    string                   `json:"frontend"`
	Wide        bool                     `json:"wide,omitempty"`
	Drafts      bool                     `json:"drafts,omitempty"`
}

// builtinDocTypes cannot be taken over by plugins.
var builtinDocTypes = map[string]bool{
	store.DocMarkdown: true, store.DocADR: true, store.DocLink: true, store.DocBoard: true, store.DocFloorplan: true,
	store.DocWhiteboard: true, store.DocApp: true, store.DocCalendar: true,
}

const (
	pluginDocTimeout = 5 * time.Second
	// MaxPluginDoc is the largest content of a plugin document.
	MaxPluginDoc = plugins.MaxDocContent
)

// pluginDocTypes lists the document types of the project's active plugins;
// the first plugin (by id) wins when two add the same type.
func (s *Service) pluginDocTypes(ctx context.Context, projectID string) ([]PluginDocType, map[string]activePlugin, error) {
	list, err := s.activePlugins(ctx, projectID)
	if err != nil {
		return nil, nil, err
	}
	slices.SortFunc(list, func(a, b activePlugin) int { return strings.Compare(a.row.ID, b.row.ID) })
	out := []PluginDocType{}
	by := map[string]activePlugin{}
	for _, ap := range list {
		if ap.pkg.Manifest.Frontend == nil {
			continue
		}
		for _, d := range ap.pkg.Manifest.Contributes.DocumentTypes {
			if builtinDocTypes[d.ID] || by[d.ID].pkg != nil {
				continue
			}
			by[d.ID] = ap
			out = append(out, PluginDocType{Type: d.ID, Label: d.Label, Description: d.Description, Icon: d.Icon, I18n: d.I18n,
				Plugin: ap.row.ID, Version: ap.row.Version, Element: d.Element, Frontend: pluginFrontendURL(ap), Wide: d.Wide, Drafts: d.Drafts})
		}
	}
	return out, by, nil
}

// PluginDocTypes lists the document types the project's plugins add.
func (s *Service) PluginDocTypes(ctx context.Context, a Actor, ref string) ([]PluginDocType, error) {
	p, err := s.project(ctx, a, ref, store.RoleDoc)
	if err != nil {
		return nil, err
	}
	out, _, err := s.pluginDocTypes(ctx, p.ID)
	return out, err
}

// isPluginType tells whether a type is not one of the core's.
func isPluginType(typ string) bool {
	return typ != "" && !builtinDocTypes[typ]
}

// IsPluginType tells whether a document type is one a plugin adds (not a core type).
func IsPluginType(typ string) bool { return isPluginType(typ) }

// pluginDoc is checked content of a plugin document (passed to content()).
type pluginDoc struct {
	content store.JSON
	text    string
}

// pluginDocContent checks the content of a plugin document with the
// plugin that adds the type (its doc_validate export, if it has one).
func (s *Service) pluginDocContent(ctx context.Context, p store.Project, typ string, raw json.RawMessage) (pluginDoc, error) {
	_, by, err := s.pluginDocTypes(ctx, p.ID)
	if err != nil {
		return pluginDoc{}, err
	}
	ap, ok := by[typ]
	if !ok {
		return pluginDoc{}, invalid("validation.doc_type_plugin", map[string]any{"type": typ}, "no active plugin of this project adds the document type %q", typ)
	}
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		raw = json.RawMessage("{}")
	}
	if len(raw) > MaxPluginDoc {
		return pluginDoc{}, invalid("validation.doc_too_large", map[string]any{"max": MaxPluginDoc}, "the content is larger than %d bytes", MaxPluginDoc)
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil {
		return pluginDoc{}, invalid("validation.doc_content", nil, "the content must be a JSON object")
	}
	out := pluginDoc{content: store.JSON(raw)}
	if ap.pkg.Manifest.Backend == nil || !s.Plugins.Runtime.Has(ctx, ap.pkg, "doc_validate") {
		return out, nil
	}
	env := s.pluginEnv(Actor{Plugin: ap.row.ID}, p, ap)
	env.readAll = true
	res, err := s.Plugins.Runtime.CallWithin(ctx, ap.pkg, logKey(ctx, ap.row.ID), "doc_validate",
		map[string]any{"type": typ, "content": raw, "project": p.Slug}, env, pluginDocTimeout)
	if err != nil {
		return out, invalid("validation.plugin_failed", map[string]any{"plugin": ap.row.ID}, "%v", err)
	}
	var v struct {
		Content  json.RawMessage `json:"content"`
		Text     string          `json:"text"`
		Problems []struct {
			Path     string `json:"path"`
			Message  string `json:"message"`
			Severity string `json:"severity"`
		} `json:"problems"`
	}
	if err := json.Unmarshal(res, &v); err != nil {
		return out, invalid("validation.plugin_failed", map[string]any{"plugin": ap.row.ID}, "doc_validate returned no result: %v", err)
	}
	var errs []string
	for _, pr := range v.Problems {
		if pr.Severity != "warning" {
			errs = append(errs, strings.TrimSpace(pr.Path+" "+pr.Message))
		}
	}
	if len(errs) > 0 {
		msg := strings.Join(errs, "; ")
		return out, invalid("validation.plugin_doc", map[string]any{"problems": msg}, "%s", msg)
	}
	if len(v.Content) > 0 && !bytes.Equal(v.Content, []byte("null")) {
		if len(v.Content) > MaxPluginDoc || json.Unmarshal(v.Content, &obj) != nil {
			return out, invalid("validation.plugin_failed", map[string]any{"plugin": ap.row.ID}, "doc_validate returned content that is not a JSON object")
		}
		out.content = store.JSON(v.Content)
	}
	out.text = v.Text
	return out, nil
}

// docInput fills a document input from a type and its content as JSON:
// core types use their own field (whiteboard, board …), markdown pages
// {"markdown": …}, plugin types the content as it is.
func docInput(in *DocumentInput, raw json.RawMessage) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	switch in.Type {
	case store.DocMarkdown:
		return json.Unmarshal(raw, in)
	case store.DocADR, store.DocLink, store.DocBoard, store.DocFloorplan, store.DocWhiteboard, store.DocApp, store.DocCalendar:
		return json.Unmarshal([]byte(`{"`+in.Type+`":`+string(raw)+`}`), in)
	}
	in.Content = raw
	return nil
}

// docPatch fills a document change from content as JSON (see docInput).
func docPatch(patch *DocumentPatch, typ string, raw json.RawMessage) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	switch typ {
	case store.DocMarkdown:
		return json.Unmarshal(raw, patch)
	case store.DocADR, store.DocLink, store.DocBoard, store.DocFloorplan, store.DocWhiteboard, store.DocApp, store.DocCalendar:
		return json.Unmarshal([]byte(`{"`+typ+`":`+string(raw)+`}`), patch)
	}
	patch.Content = raw
	return nil
}

// ownType tells whether the plugin adds the document type.
func (e *pluginEnv) ownType(typ string) bool {
	for _, d := range e.ap.pkg.Manifest.Contributes.DocumentTypes {
		if d.ID == typ {
			return true
		}
	}
	return false
}

// DocsList lists the project's documents for a plugin (docs:read). Renders
// inside the project (no user) see only documents of the plugin's own types.
func (e *pluginEnv) DocsList(ctx context.Context, typ string) (any, error) {
	if e.readAll {
		if !e.ownType(typ) {
			return nil, ErrForbidden
		}
		if e.public {
			out := []store.Document{}
			for _, d := range e.pubDocs {
				if d.Type == typ {
					d.Content = nil
					out = append(out, d)
				}
			}
			return out, nil
		}
		return e.s.DB.ListDocuments(ctx, e.p.ID, store.DocFilter{Type: typ})
	}
	ds, err := e.s.Documents(ctx, e.a, e.p.ID, store.DocFilter{})
	if err != nil {
		return nil, err
	}
	out := []store.Document{}
	for _, d := range ds {
		if typ == "" || d.Type == typ {
			out = append(out, d)
		}
	}
	return out, nil
}

// DocsGet returns a document with content for a plugin (docs:read).
func (e *pluginEnv) DocsGet(ctx context.Context, ref string) (any, error) {
	if e.readAll {
		if e.public {
			for _, d := range e.pubDocs {
				if (d.ID == ref || d.Slug == ref) && e.ownType(d.Type) {
					return d, nil
				}
			}
			return nil, ErrNotFound
		}
		d, err := e.s.DB.GetDocument(ctx, e.p.ID, ref)
		if err != nil || !e.ownType(d.Type) {
			return nil, ErrNotFound
		}
		return d, nil
	}
	return e.s.Document(ctx, e.a, e.p.ID, ref)
}

// DocsSave creates or changes a document as the plugin (docs:write); the
// normal checks apply (editor rights, folders, suggestions for AI).
func (e *pluginEnv) DocsSave(ctx context.Context, d plugins.DocSave, allow func(string) bool) (any, error) {
	if e.readAll {
		return nil, ErrForbidden
	}
	if d.Ref == "" {
		in := DocumentInput{Type: d.Type, Title: d.Title, Category: d.Category}
		if d.Markdown != nil {
			in.Markdown = *d.Markdown
		}
		if err := docInput(&in, d.Content); err != nil {
			return nil, invalid("validation.doc_content", nil, "content does not fit type %s: %v", d.Type, err)
		}
		return e.s.CreateDocument(ctx, e.a, e.p.ID, in)
	}
	cur, err := e.s.Document(ctx, e.a, e.p.ID, d.Ref)
	if err != nil {
		return nil, err
	}
	if !allow(cur.Type) {
		return nil, fmt.Errorf("%w: docs:write:%s", plugins.ErrDenied, cur.Type)
	}
	patch := DocumentPatch{Markdown: d.Markdown, ExpectVersion: d.ExpectVersion}
	if d.Title != "" {
		patch.Title = &d.Title
	}
	if d.Category != "" {
		patch.Category = &d.Category
	}
	if err := docPatch(&patch, cur.Type, d.Content); err != nil {
		return nil, invalid("validation.doc_content", nil, "content does not fit type %s: %v", cur.Type, err)
	}
	return e.s.UpdateDocument(ctx, e.a, e.p.ID, cur.ID, patch)
}

// TextExtract reads an uploaded document's text for a plugin (imports).
func (e *pluginEnv) TextExtract(ctx context.Context, data []byte, filename string) (any, error) {
	r, err := textextract.Extract(ctx, data, filename, e.s.Preview.PDFPages)
	if err != nil {
		return nil, invalid("validation.text_extract", map[string]any{"error": err.Error()}, "%v", err)
	}
	return r, nil
}

// AIAsk lets a plugin ask the AI with the project's background AI budget
// (ADR-0077); the call is recorded as the plugin's background job.
func (e *pluginEnv) AIAsk(ctx context.Context, in plugins.AIAsk) (string, error) {
	if e.readAll {
		return "", ErrForbidden
	}
	if a := e.a; a.Via == "mcp" && !e.s.AIEnabled(ctx) {
		return "", errAIDisabled()
	}
	var system []string
	if strings.TrimSpace(in.System) != "" {
		system = []string{in.System}
	}
	text, err := e.s.BackgroundAsk(ctx, e.p, "plugin:"+e.ap.row.ID, system, in.Prompt, in.MaxTokens)
	if errors.Is(err, ErrNoBackgroundAI) {
		return "", invalid("validation.plugin_ai_unavailable", nil, "the project has no AI for background jobs (instance AI, organization setting or monthly budget)")
	}
	if err != nil {
		return "", err
	}
	e.s.event(ctx, e.a, "plugin.ai", e.p.ID, map[string]any{"plugin": e.ap.row.ID, "prompt": len(in.Prompt), "answer": len(text)})
	return text, nil
}

// pluginDocSaved tells the plugin that adds a document's type that the
// document was saved (export doc_saved), e.g. to keep entries of the graph in
// step with it. It runs with the rights of the person who saved, through the
// plugin's permissions; failures are only logged.
func (s *Service) pluginDocSaved(ctx context.Context, a Actor, p store.Project, doc store.Document) {
	if !isPluginType(doc.Type) {
		return
	}
	_, by, err := s.pluginDocTypes(ctx, p.ID)
	if err != nil {
		return
	}
	ap, ok := by[doc.Type]
	if !ok || ap.pkg.Manifest.Backend == nil || !s.Plugins.Runtime.Has(ctx, ap.pkg, "doc_saved") {
		return
	}
	pa := a
	pa.Plugin = ap.row.ID
	_, err = s.Plugins.Runtime.CallWithin(ctx, ap.pkg, logKey(ctx, ap.row.ID), "doc_saved",
		map[string]any{"type": doc.Type, "id": doc.ID, "slug": doc.Slug, "title": doc.Title, "content": json.RawMessage(doc.Content), "project": p.Slug},
		s.pluginEnv(pa, p, ap), pluginDocTimeout)
	if err != nil {
		slog.Warn("plugin doc_saved", "plugin", ap.row.ID, "doc", doc.ID, "err", err)
	}
}

// renderPluginDoc draws a plugin document as a cleaned SVG (export
// doc_render) for publications, the offline copy and printing; options are
// the plugin's own (e.g. a room to cut the plan to). "" without a picture.
func (s *Service) renderPluginDoc(ctx context.Context, p store.Project, doc store.Document, options, locale string, width int, public bool, pub []store.Document) (string, error) {
	_, by, err := s.pluginDocTypes(ctx, p.ID)
	if err != nil {
		return "", err
	}
	ap, ok := by[doc.Type]
	if !ok || ap.pkg.Manifest.Backend == nil || !s.Plugins.Runtime.Has(ctx, ap.pkg, "doc_render") {
		return "", nil
	}
	if locale == "" {
		locale = "en"
	}
	stamp, err := s.ownDocsStamp(ctx, p, ap, public, pub)
	if err != nil {
		return "", err
	}
	h := sha256.Sum256([]byte(ap.row.SHA256 + "\x00doc\x00" + doc.ID + "\x00" + fmt.Sprint(doc.Version) + "\x00" + string(doc.Content) + "\x00" + options + "\x00" + locale + "\x00" + fmt.Sprint(width) + "\x00" + fmt.Sprint(public) + "\x00" + stamp))
	key := hex.EncodeToString(h[:])
	if r, ok := blockCache.get(key); ok {
		return r.SVG, nil
	}
	env := s.pluginEnv(Actor{Plugin: ap.row.ID}, p, ap)
	env.readAll, env.public, env.pubDocs = true, public, pub
	raw, err := s.Plugins.Runtime.CallWithin(ctx, ap.pkg, logKey(ctx, ap.row.ID), "doc_render",
		map[string]any{"type": doc.Type, "id": doc.ID, "slug": doc.Slug, "title": doc.Title, "content": json.RawMessage(doc.Content), "options": options,
			"project": p.Slug, "locale": locale, "width": width, "public": public}, env, pluginBlockTimeout)
	if err != nil {
		return "", err
	}
	var out struct {
		SVG string `json:"svg"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || out.SVG == "" {
		return "", err
	}
	if len(out.SVG) > pluginBlockMaxSVG {
		return "", errors.New("the picture is larger than 1 MB")
	}
	clean, err := cleanSVG([]byte(out.SVG))
	if err != nil {
		return "", err
	}
	blockCache.put(key, PluginBlockResult{SVG: string(clean)})
	return string(clean), nil
}

// RenderPluginDoc draws a plugin document for people who can read it.
func (s *Service) RenderPluginDoc(ctx context.Context, a Actor, ref, docRef, options, locale string, width int) (string, error) {
	p, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleVisitor)
	if err != nil {
		return "", err
	}
	svg, err := s.renderPluginDoc(ctx, p, doc, options, locale, width, false, nil)
	return FileRefs(svg, appFileURL), err
}

// PublicPluginDoc draws a plugin document for a publication, a shared page
// or the offline copy: it reads only the given (published) documents, and
// files becomes their address there.
func (s *Service) PublicPluginDoc(ctx context.Context, p store.Project, doc store.Document, pub []store.Document, options, locale string, files func(id string) string) string {
	svg, err := s.renderPluginDoc(ctx, p, doc, options, locale, 960, true, pub)
	if err != nil {
		slog.Warn("plugin doc_render", "doc", doc.ID, "err", err)
	}
	return FileRefs(svg, files)
}

// ownDocsStamp changes when documents of the plugin's own types change, so
// pictures that read them are drawn again.
func (s *Service) ownDocsStamp(ctx context.Context, p store.Project, ap activePlugin, public bool, pub []store.Document) (string, error) {
	types := []string{}
	for _, d := range ap.pkg.Manifest.Contributes.DocumentTypes {
		types = append(types, d.ID)
	}
	if len(types) == 0 || !ap.pkg.Manifest.CanRead("docs") {
		return "", nil
	}
	if public {
		var b strings.Builder
		for _, d := range pub {
			if slices.Contains(types, d.Type) {
				fmt.Fprintf(&b, "%s:%d;", d.ID, d.Version)
			}
		}
		return b.String(), nil
	}
	return s.DB.DocTypesStamp(ctx, p.ID, types)
}
