package core

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/phoedox/phoedox/internal/plugins"
	"github.com/phoedox/phoedox/internal/store"
)

// Page templates and importers of plugins (ADR-0098).

// PluginPageInfo is a page template of an active plugin.
type PluginPageInfo struct {
	Plugin      string                   `json:"plugin"`
	ID          string                   `json:"id"`
	Label       string                   `json:"label"`
	Description string                   `json:"description,omitempty"`
	Icon        string                   `json:"icon,omitempty"`
	Template    string                   `json:"template"`
	I18n        map[string]plugins.Texts `json:"i18n,omitempty"`
	// Kinds are the entry kinds the template asks for ({{entity:<kind>}}).
	Kinds []string `json:"kinds,omitempty"`
	// Preview and PreviewDark are the addresses of the plugin's pictures.
	Preview     string `json:"preview,omitempty"`
	PreviewDark string `json:"previewDark,omitempty"`
}

// PluginImporterInfo is an import dialog entry of an active plugin.
type PluginImporterInfo struct {
	Plugin string `json:"plugin"`
	// PluginName is the plugin's name, the heading of its group in the dialog.
	PluginName  string                   `json:"pluginName"`
	ID          string                   `json:"id"`
	Label       string                   `json:"label"`
	Description string                   `json:"description,omitempty"`
	Icon        string                   `json:"icon,omitempty"`
	Accept      []string                 `json:"accept,omitempty"`
	Sources     []string                 `json:"sources"`
	I18n        map[string]plugins.Texts `json:"i18n,omitempty"`
}

// ImportInput is a file given to a plugin importer.
type ImportInput struct {
	Content string `json:"content"`
	// ContentBase64 is the file for binary formats (Excel, PDF, Word …);
	// Content is empty then.
	ContentBase64 string `json:"content_base64,omitempty"`
	Filename      string `json:"filename"`
	DryRun        bool   `json:"dry_run"`
}

func (s *Service) sortedActive(ctx context.Context, projectID string) ([]activePlugin, error) {
	list, err := s.activePlugins(ctx, projectID)
	if err != nil {
		return nil, err
	}
	slices.SortFunc(list, func(a, b activePlugin) int { return strings.Compare(a.row.ID, b.row.ID) })
	return list, nil
}

// PluginPages lists the page templates of the project's active plugins.
func (s *Service) PluginPages(ctx context.Context, a Actor, ref string) ([]PluginPageInfo, error) {
	p, err := s.project(ctx, a, ref, store.RoleDoc)
	if err != nil {
		return nil, err
	}
	list, err := s.sortedActive(ctx, p.ID)
	if err != nil {
		return nil, err
	}
	out := []PluginPageInfo{}
	for _, ap := range list {
		for _, pg := range ap.pkg.Manifest.Contributes.Pages {
			info := PluginPageInfo{Plugin: ap.row.ID, ID: pg.ID, Label: pg.Label, Description: pg.Description, Icon: pg.Icon, Template: pg.Template, I18n: pg.I18n}
			base := "/api/v1/plugins/" + ap.row.ID + "/" + ap.row.Version + "/files/"
			if _, ok := ap.pkg.File(pg.Preview); ok && pg.Preview != "" {
				info.Preview = base + strings.TrimPrefix(pg.Preview, "./")
			}
			if _, ok := ap.pkg.File(pg.PreviewDark); ok && pg.PreviewDark != "" && info.Preview != "" {
				info.PreviewDark = base + strings.TrimPrefix(pg.PreviewDark, "./")
			}
			for _, m := range plugins.EntityPlaceholder.FindAllStringSubmatch(pg.Template, -1) {
				if !slices.Contains(info.Kinds, m[1]) {
					info.Kinds = append(info.Kinds, m[1])
				}
			}
			out = append(out, info)
		}
	}
	return out, nil
}

// PluginImporters lists the importers of the project's active plugins.
func (s *Service) PluginImporters(ctx context.Context, a Actor, ref string) ([]PluginImporterInfo, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return nil, err
	}
	list, err := s.sortedActive(ctx, p.ID)
	if err != nil {
		return nil, err
	}
	out := []PluginImporterInfo{}
	for _, ap := range list {
		for _, im := range ap.pkg.Manifest.Contributes.Importers {
			src := im.Sources
			if len(src) == 0 {
				src = []string{"file"}
			}
			out = append(out, PluginImporterInfo{Plugin: ap.row.ID, PluginName: ap.pkg.Manifest.Name, ID: im.ID, Label: im.Label, Description: im.Description, Icon: im.Icon, Accept: im.Accept, Sources: src, I18n: im.I18n})
		}
	}
	return out, nil
}

// RunImporter gives a file to a plugin importer: with DryRun it only
// counts. Imports need edit rights; the plugin writes as the person.
func (s *Service) RunImporter(ctx context.Context, a Actor, ref, pluginID, importerID string, in ImportInput) (json.RawMessage, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return nil, err
	}
	ap, err := s.activePlugin(ctx, p.ID, pluginID)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(ap.pkg.Manifest.Contributes.Importers, func(im plugins.ImporterDef) bool { return im.ID == importerID })
	if i < 0 {
		return nil, ErrNotFound
	}
	im := ap.pkg.Manifest.Contributes.Importers[i]
	t := slices.IndexFunc(ap.pkg.Manifest.Contributes.MCPTools, func(d plugins.ToolDef) bool { return d.Name == im.Tool })
	if t < 0 {
		return nil, ErrNotFound
	}
	if strings.TrimSpace(in.Content) == "" && in.ContentBase64 == "" {
		return nil, invalid("validation.import_empty", nil, "the file is empty")
	}
	args, err := json.Marshal(in)
	if err != nil {
		return nil, err
	}
	out, err := s.runPluginTool(ctx, a, p, ap, ap.pkg.Manifest.Contributes.MCPTools[t], args)
	if err == nil && !in.DryRun {
		s.event(ctx, a, "plugin.import", p.ID, map[string]string{"plugin": pluginID, "importer": importerID, "file": in.Filename})
	}
	return out, err
}
