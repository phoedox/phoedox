package core

import (
	"context"

	"github.com/phoedox/phoedox/internal/store"
)

// Public projects (ADR-0100): a project is private (members only), org
// (all members of its organization read it as readers) or public (everyone
// reads it: signed-in people as visitors in the app, people without an
// account in the read-only public view). Organization admins can cap
// public to org; system admins can switch public projects off for the
// instance. Visitors are not members: they see pages, decisions, boards,
// entries and the graph, but no members, comments, files outside pages,
// environment, checks, devices or apps, and they run nothing.

const settingPublicProjects = "public_projects"

// publicProjectsOn tells whether projects may be public on this instance.
func (s *Service) publicProjectsOn(ctx context.Context) bool {
	v, err := s.DB.Setting(ctx, settingPublicProjects, "true")
	return err != nil || v != "false"
}

// openToVisitors tells whether everyone may read a project.
func (s *Service) openToVisitors(ctx context.Context, p store.Project) bool {
	return p.EffectiveVisibility() == store.VisibilityPublic && s.publicProjectsOn(ctx)
}

// VisibilityView is a project's visibility and what may be chosen.
type VisibilityView struct {
	Visibility string `json:"visibility"`
	// Effective is the visibility that applies after the organization's cap
	// and the instance switch.
	Effective string `json:"effective"`
	// Choices are the visibilities the owner can choose here.
	Choices []string `json:"choices"`
	// Capped: the organization allows at most its members.
	Capped bool `json:"capped,omitempty"`
	// PublicOff: system admins switched public projects off.
	PublicOff bool `json:"publicOff,omitempty"`
}

func (s *Service) visibilityView(ctx context.Context, p store.Project) VisibilityView {
	if p.Visibility == "" {
		p.Visibility = store.VisibilityPrivate
	}
	v := VisibilityView{Visibility: p.Visibility, Effective: p.EffectiveVisibility(), Choices: []string{store.VisibilityPrivate}}
	if p.OrgID != "" {
		v.Choices = append(v.Choices, store.VisibilityOrg)
		v.Capped = p.MaxVisibility == store.VisibilityOrg
	}
	v.PublicOff = !s.publicProjectsOn(ctx)
	if !v.Capped && !v.PublicOff {
		v.Choices = append(v.Choices, store.VisibilityPublic)
	}
	if v.Effective == store.VisibilityPublic && v.PublicOff {
		v.Effective = store.VisibilityPrivate
	}
	return v
}

// ProjectVisibility returns who can read a project (members).
func (s *Service) ProjectVisibility(ctx context.Context, a Actor, ref string) (VisibilityView, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return VisibilityView{}, err
	}
	return s.visibilityView(ctx, p), nil
}

// SetProjectVisibility changes who can read a project (owners, in person).
func (s *Service) SetProjectVisibility(ctx context.Context, a Actor, ref, v string) (VisibilityView, error) {
	p, err := s.project(ctx, a, ref, store.RoleOwner)
	if err != nil {
		return VisibilityView{}, err
	}
	if a.Via == "mcp" || a.Plugin != "" || a.Restricted() {
		return VisibilityView{}, ErrForbidden
	}
	cur := s.visibilityView(ctx, p)
	ok := false
	for _, c := range cur.Choices {
		ok = ok || c == v
	}
	if !ok {
		switch {
		case v == store.VisibilityPublic && cur.Capped:
			return cur, invalid("validation.visibility_capped", nil, "the organization allows at most its members")
		case v == store.VisibilityPublic && cur.PublicOff:
			return cur, invalid("validation.public_projects_off", nil, "public projects are switched off on this instance")
		case v == store.VisibilityOrg:
			return cur, invalid("validation.visibility_org", nil, "only projects of an organization can be open to its members")
		}
		return cur, invalid("validation.visibility", nil, "visibility must be private, org or public")
	}
	if err := s.DB.SetProjectVisibility(ctx, p.ID, v); err != nil {
		return cur, err
	}
	s.event(ctx, a, "project.visibility", p.ID, map[string]string{"visibility": v})
	p.Visibility = v
	return s.visibilityView(ctx, p), nil
}

// publicProject loads a project that everyone may read (for the public view
// without an account).
func (s *Service) publicProject(ctx context.Context, ref string) (store.Project, error) {
	p, err := s.DB.ProjectFor(ctx, ref, "")
	if err != nil || !s.openToVisitors(ctx, p) {
		return store.Project{}, ErrNotFound
	}
	return p, nil
}

// PublicView is what people without an account see of a public project.
type PublicView struct {
	Project struct {
		Slug         string `json:"slug"`
		Name         string `json:"name"`
		PrimaryColor string `json:"primaryColor"`
		Description  string `json:"description,omitempty"`
	} `json:"project"`
	Documents []store.Document `json:"documents"`
}

// Public opens a public project without an account.
func (s *Service) Public(ctx context.Context, ref string) (PublicView, error) {
	p, err := s.publicProject(ctx, ref)
	if err != nil {
		return PublicView{}, err
	}
	docs, err := s.openDocs(ctx, p.ID, "")
	if err != nil {
		return PublicView{}, err
	}
	var v PublicView
	v.Project.Slug, v.Project.Name, v.Project.PrimaryColor, v.Project.Description = p.Slug, p.Name, p.PrimaryColor, p.Description
	for i := range docs {
		docs[i].Content = nil
		docs[i].CreatedBy = ""
	}
	v.Documents = docs
	return v, nil
}

// PublicDocument returns one page of a public project with content.
func (s *Service) PublicDocument(ctx context.Context, ref, docRef string) (store.Document, error) {
	p, err := s.publicProject(ctx, ref)
	if err != nil {
		return store.Document{}, err
	}
	return s.openDocument(ctx, p.ID, "", docRef)
}

// PublicFile serves a file attached to a page of a public project.
func (s *Service) PublicFile(ctx context.Context, ref, id string, preview bool) (FileContent, error) {
	p, err := s.publicProject(ctx, ref)
	if err != nil {
		return FileContent{}, err
	}
	return s.openDocFile(ctx, p.ID, "", id, preview)
}
