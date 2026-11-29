package core

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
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
				Plugin: ap.row.ID, Version: ap.row.Version, Element: d.Element, Frontend: pluginFrontendURL(ap), Wide: d.Wide})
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

// DocsList lists the project's documents for a plugin (docs:read).
func (e *pluginEnv) DocsList(ctx context.Context, typ string) (any, error) {
	if e.readAll {
		return nil, ErrForbidden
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
		return nil, ErrForbidden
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
