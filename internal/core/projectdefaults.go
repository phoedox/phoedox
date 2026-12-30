package core

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/phoedox/phoedox/internal/store"
)

// ProjectDefaults are the settings new projects start with (ADR-0132). A
// person sets them for their personal projects, an organization's admins for
// the organization's projects. Empty values keep the built-in defaults.
type ProjectDefaults struct {
	// Features are the optional tabs switched on; a template or an AI client
	// may switch on more.
	Features       []string `json:"features"`
	CommentsOff    bool     `json:"commentsOff"`
	AttachmentsOff bool     `json:"attachmentsOff"`
	// AIWriteMode: off, read, suggest or direct ("" = suggest).
	AIWriteMode string `json:"aiWriteMode"`
	// Visibility: private, org (organizations only) or public ("" = private).
	Visibility string   `json:"visibility"`
	MainLocale string   `json:"mainLocale"`
	Locales    []string `json:"locales"`
}

// ProjectDefaultsView is what the settings pages show: the defaults and
// whether any are set.
type ProjectDefaultsView struct {
	Defaults ProjectDefaults `json:"defaults"`
	Set      bool            `json:"set"`
}

func (d *ProjectDefaults) normalize(org bool) error {
	var err error
	if d.Features, err = normalizeFeatures(d.Features); err != nil {
		return err
	}
	// Only the tabs of today: markers of tabs that moved into plugins are for templates.
	d.Features = slices.DeleteFunc(d.Features, func(f string) bool { return !slices.Contains(Features, f) })
	switch d.AIWriteMode {
	case "", AIOff, AIRead, AISuggest, AIDirect:
	default:
		return invalid("validation.ai_write_mode", nil, "aiWriteMode must be off, read, suggest or direct")
	}
	switch d.Visibility {
	case "", store.VisibilityPrivate, store.VisibilityPublic:
	case store.VisibilityOrg:
		if !org {
			return invalid("validation.visibility_org", nil, "only projects of an organization can be open to its members")
		}
	default:
		return invalid("validation.visibility", nil, "visibility must be private, org or public")
	}
	if d.Visibility == store.VisibilityPrivate {
		d.Visibility = ""
	}
	d.MainLocale, d.Locales, err = normalizeLocales(d.MainLocale, d.Locales)
	return err
}

func (d ProjectDefaults) empty() bool {
	return len(d.Features) == 0 && !d.CommentsOff && !d.AttachmentsOff && d.AIWriteMode == "" && d.Visibility == "" && d.MainLocale == ""
}

func parseDefaults(s string) (ProjectDefaults, bool) {
	d := ProjectDefaults{Features: []string{}, Locales: []string{}}
	if s == "" || json.Unmarshal([]byte(s), &d) != nil {
		return ProjectDefaults{Features: []string{}, Locales: []string{}}, false
	}
	if d.Features == nil {
		d.Features = []string{}
	}
	if d.Locales == nil {
		d.Locales = []string{}
	}
	return d, true
}

func encodeDefaults(d ProjectDefaults) string {
	if d.empty() {
		return ""
	}
	b, _ := json.Marshal(d)
	return string(b)
}

// MyProjectDefaults returns the defaults for the actor's new personal projects.
func (s *Service) MyProjectDefaults(ctx context.Context, a Actor) (ProjectDefaultsView, error) {
	raw, err := s.DB.UserProjectDefaults(ctx, a.User.ID)
	if err != nil {
		return ProjectDefaultsView{}, err
	}
	d, set := parseDefaults(raw)
	return ProjectDefaultsView{Defaults: d, Set: set}, nil
}

// SetMyProjectDefaults stores them; only in person (AI clients and plugins
// could otherwise widen the access of future projects).
func (s *Service) SetMyProjectDefaults(ctx context.Context, a Actor, d ProjectDefaults) (ProjectDefaultsView, error) {
	if err := s.fullUser(a); err != nil || a.Plugin != "" {
		return ProjectDefaultsView{}, ErrForbidden
	}
	if err := d.normalize(false); err != nil {
		return ProjectDefaultsView{}, err
	}
	raw := encodeDefaults(d)
	if err := s.DB.SaveUserProjectDefaults(ctx, a.User.ID, raw); err != nil {
		return ProjectDefaultsView{}, err
	}
	s.event(ctx, a, "user.project_defaults", a.User.ID, d)
	out, set := parseDefaults(raw)
	return ProjectDefaultsView{Defaults: out, Set: set}, nil
}

// OrgProjectDefaults returns an organization's defaults for its new projects (members read them).
func (s *Service) OrgProjectDefaults(ctx context.Context, a Actor, ref string) (ProjectDefaultsView, error) {
	o, err := s.org(ctx, a, ref, "")
	if err != nil {
		return ProjectDefaultsView{}, err
	}
	raw, err := s.DB.OrgProjectDefaults(ctx, o.ID)
	if err != nil {
		return ProjectDefaultsView{}, err
	}
	d, set := parseDefaults(raw)
	return ProjectDefaultsView{Defaults: d, Set: set}, nil
}

// SetOrgProjectDefaults stores them (the organization's admins, in person).
func (s *Service) SetOrgProjectDefaults(ctx context.Context, a Actor, ref string, d ProjectDefaults) (ProjectDefaultsView, error) {
	if err := s.fullUser(a); err != nil || a.Plugin != "" {
		return ProjectDefaultsView{}, ErrForbidden
	}
	o, err := s.org(ctx, a, ref, store.OrgAdmin)
	if err != nil {
		return ProjectDefaultsView{}, err
	}
	if err := d.normalize(true); err != nil {
		return ProjectDefaultsView{}, err
	}
	raw := encodeDefaults(d)
	if err := s.DB.SaveOrgProjectDefaults(ctx, o.ID, raw); err != nil {
		return ProjectDefaultsView{}, err
	}
	s.event(ctx, a, "org.project_defaults", o.ID, d)
	out, set := parseDefaults(raw)
	return ProjectDefaultsView{Defaults: out, Set: set}, nil
}

// defaultsFor picks the defaults of a new project: the organization's when
// it set any, otherwise the creator's own.
func (s *Service) defaultsFor(ctx context.Context, userID, orgID string) ProjectDefaults {
	if orgID != "" {
		if raw, err := s.DB.OrgProjectDefaults(ctx, orgID); err == nil {
			if d, ok := parseDefaults(raw); ok {
				return d
			}
		}
	}
	raw, _ := s.DB.UserProjectDefaults(ctx, userID)
	d, _ := parseDefaults(raw)
	return d
}
