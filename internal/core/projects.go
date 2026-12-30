package core

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/phoedox/phoedox/internal/graph"
	"github.com/phoedox/phoedox/internal/store"
)

var colorRe = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)

// ProjectInput creates or updates a project.
type ProjectInput struct {
	Name         string `json:"name"`
	Slug         string `json:"slug,omitempty"`
	Short        string `json:"short,omitempty"`
	Description  string `json:"description,omitempty"`
	PrimaryColor string `json:"primaryColor,omitempty"`
	AIWriteMode  string `json:"aiWriteMode,omitempty"` // off | read | suggest | direct
	// Org is the organization (slug or id); "" = personal, nil = unchanged.
	Org *string `json:"org,omitempty"`
	// MainLocale and Locales make the project multilingual (ADR-0028); nil = unchanged.
	MainLocale *string   `json:"mainLocale,omitempty"`
	Locales    *[]string `json:"locales,omitempty"`
	// Features switches optional tabs on (ADR-0032); nil = unchanged (none for new projects).
	Features *[]string `json:"features,omitempty"`
	// CommentsOff and AttachmentsOff hide comments and attachments on the
	// project's pages by default (ADR-0126); nil = unchanged.
	CommentsOff    *bool `json:"commentsOff,omitempty"`
	AttachmentsOff *bool `json:"attachmentsOff,omitempty"`
	// Template fills a new project with starting pages and boards (id from
	// GET /templates), in TemplateLocale ("de" or "en").
	Template       string `json:"template,omitempty"`
	TemplateLocale string `json:"templateLocale,omitempty"`
}

// Features are the optional tabs of a project.
var Features = []string{"decisions", "graph", "model", "files", "calendar", "health"}

func normalizeFeatures(in []string) ([]string, error) {
	out := []string{}
	for _, f := range Features {
		if slices.Contains(in, f) {
			out = append(out, f)
		}
	}
	for _, f := range in {
		if _, moved := movedFeatures[f]; moved {
			// A tab that moved into a plugin (templates, older clients): kept as
			// a marker, the plugin gets enabled for the project (ADR-0088).
			if !slices.Contains(out, f) {
				out = append(out, f)
			}
			continue
		}
		if !slices.Contains(Features, f) {
			return nil, invalid("validation.feature", map[string]any{"feature": f}, "unknown feature %q", f)
		}
	}
	return out, nil
}

// orgFor resolves the organization a project goes to; the actor must be a member.
func (s *Service) orgFor(ctx context.Context, a Actor, ref *string) (string, error) {
	if ref == nil || *ref == "" {
		return "", nil
	}
	o, err := s.org(ctx, a, *ref, "")
	if err != nil {
		// Admins of a service provider may start projects at customers that
		// allow it (ADR-0073).
		if c, cerr := s.DB.OrgFor(ctx, *ref, ""); cerr == nil && s.DB.ProviderAdmin(ctx, c.ID, a.User.ID) {
			if !s.DB.ProviderMayCreate(ctx, c.ID, a.User.ID) {
				return "", invalid("validation.provider_no_create", map[string]any{"org": c.Name}, "%s does not let its service providers create projects", c.Name)
			}
			return c.ID, nil
		}
		return "", invalid("validation.org_unknown", map[string]any{"org": *ref}, "organization %q not found", *ref)
	}
	return o.ID, nil
}

func (in *ProjectInput) normalize() error {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return invalid("validation.name_required", nil, "name is required")
	}
	if in.Slug == "" {
		in.Slug = graph.Slugify(in.Name)
	}
	if err := graph.ValidateSlug(in.Slug); err != nil {
		return invalid("validation.slug", nil, "slug: %v", err)
	}
	if in.Short == "" {
		in.Short = shortOf(in.Name)
	}
	in.Short = strings.ToUpper(in.Short)
	if len([]rune(in.Short)) > 3 {
		return invalid("validation.short", nil, "short must have at most 3 characters")
	}
	if in.PrimaryColor == "" {
		in.PrimaryColor = "#F26A1B"
	}
	if !colorRe.MatchString(in.PrimaryColor) {
		return invalid("validation.color", nil, "primaryColor must look like #F26A1B")
	}
	if in.AIWriteMode == "" {
		in.AIWriteMode = "suggest"
	}
	switch in.AIWriteMode {
	case AIOff, AIRead, AISuggest, AIDirect:
	default:
		return invalid("validation.ai_write_mode", nil, "aiWriteMode must be off, read, suggest or direct")
	}
	return nil
}

func shortOf(name string) string {
	var out []rune
	for _, w := range strings.Fields(name) {
		out = append(out, []rune(w)[0])
		if len(out) == 2 {
			break
		}
	}
	if len(out) == 1 && len([]rune(name)) > 1 {
		out = append(out, []rune(name)[1])
	}
	return string(out)
}

// CreateProject creates a project owned by the actor.
func (s *Service) CreateProject(ctx context.Context, a Actor, in ProjectInput) (store.Project, error) {
	if a.Via == "mcp" && !s.AIEnabled(ctx) {
		return store.Project{}, errAIDisabled()
	}
	if a.Restricted() {
		return store.Project{}, ErrForbidden
	}
	aiGiven := in.AIWriteMode != ""
	if err := in.normalize(); err != nil {
		return store.Project{}, err
	}
	if s.SingleOrg && (in.Org == nil || *in.Org == "") {
		// Single-organization mode: new projects belong to the organization.
		if err := s.JoinTheOrg(ctx, a.User); err != nil {
			return store.Project{}, err
		}
		if o, ok := s.TheOrg(ctx); ok {
			in.Org = &o.ID
		}
	}
	orgID, err := s.orgFor(ctx, a, in.Org)
	if err != nil {
		return store.Project{}, err
	}
	if a.Via == "mcp" && orgID != "" {
		// An organization that keeps AI clients out would hide the new
		// project from the client that just made it.
		if o, err := s.DB.OrgFor(ctx, orgID, ""); err == nil && !o.AIEnabled {
			return store.Project{}, invalid("validation.org_ai_disabled", map[string]any{"org": o.Name}, "%s does not allow AI clients", o.Name)
		}
	}
	// Defaults of the organization or the creator (ADR-0132); what the call
	// asks for explicitly wins, tabs of a template or an AI client add up.
	defs := s.defaultsFor(ctx, a.User.ID, orgID)
	if !aiGiven && defs.AIWriteMode != "" {
		in.AIWriteMode = defs.AIWriteMode
	}
	if in.CommentsOff == nil {
		in.CommentsOff = &defs.CommentsOff
	}
	if in.AttachmentsOff == nil {
		in.AttachmentsOff = &defs.AttachmentsOff
	}
	mainLocale, locales := defs.MainLocale, defs.Locales
	if in.MainLocale != nil || in.Locales != nil {
		mainLocale, locales = "", nil
		if in.MainLocale != nil {
			mainLocale = *in.MainLocale
		}
		if in.Locales != nil {
			locales = *in.Locales
		}
	}
	if mainLocale, locales, err = normalizeLocales(mainLocale, locales); err != nil {
		return store.Project{}, err
	}
	features := []string{}
	var tpl Template
	var tplProject store.Project
	if strings.HasPrefix(in.Template, "project:") {
		if tplProject, err = s.templateSource(ctx, a, in.Template); err != nil {
			return store.Project{}, err
		}
		if in.Features == nil {
			in.Features = &tplProject.Features
		}
	} else if in.Template != "" {
		var ok bool
		if tpl, ok = loadTemplate(in.Template, in.TemplateLocale); !ok {
			return store.Project{}, invalid("validation.template", map[string]any{"template": in.Template}, "unknown template %q", in.Template)
		}
		if in.Features == nil {
			in.Features = &tpl.Features
		}
	}
	want := slices.Clone(defs.Features)
	if in.Features != nil {
		want = append(want, *in.Features...)
	}
	if features, err = normalizeFeatures(want); err != nil {
		return store.Project{}, err
	}
	p, err := s.DB.CreateProject(ctx, store.Project{ID: newID(), Slug: in.Slug, Name: in.Name, Short: in.Short,
		Description: in.Description, PrimaryColor: in.PrimaryColor, AIWriteMode: in.AIWriteMode, OwnerID: a.User.ID, OrgID: orgID, Features: features,
		MainLocale: mainLocale, Locales: locales, CommentsOff: *in.CommentsOff, AttachmentsOff: *in.AttachmentsOff})
	if err != nil {
		return p, err
	}
	s.event(ctx, a, "project.create", p.ID, in)
	if tpl.ID != "" {
		s.applyTemplate(ctx, a, p, tpl)
	}
	if tplProject.ID != "" {
		s.copyTemplateProject(ctx, a, p, tplProject)
	}
	s.enableMovedFeatures(ctx, a, p)
	if full, err := s.DB.ProjectFor(ctx, p.ID, a.User.ID); err == nil {
		full.Role = store.RoleOwner
		p = full
	}
	if defs.Visibility != "" {
		// Only where the instance and the organization allow it; otherwise the project stays private.
		if v := s.visibilityView(ctx, p); slices.Contains(v.Choices, defs.Visibility) {
			if err := s.DB.SetProjectVisibility(ctx, p.ID, defs.Visibility); err == nil {
				s.event(ctx, a, "project.visibility", p.ID, map[string]string{"visibility": defs.Visibility, "from": "defaults"})
				p.Visibility = defs.Visibility
			}
		}
	}
	return p, nil
}

// UpdateProject changes settings (owner only). The slug stays.
func (s *Service) UpdateProject(ctx context.Context, a Actor, ref string, in ProjectInput) (store.Project, error) {
	p, err := s.project(ctx, a, ref, store.RoleOwner)
	if err != nil {
		return p, err
	}
	in.Slug = p.Slug
	if err := in.normalize(); err != nil {
		return p, err
	}
	if a.Via == "mcp" && in.AIWriteMode != p.AIWriteMode {
		return p, ErrForbidden // AI clients cannot widen their own access
	}
	if in.Org != nil && *in.Org == "" && s.SingleOrg && p.OrgID != "" {
		in.Org = nil // single-organization mode: projects stay in the organization
	}
	if in.Org != nil {
		if a.Via == "mcp" {
			return p, ErrForbidden
		}
		orgID, err := s.orgFor(ctx, a, in.Org)
		if err != nil {
			return p, err
		}
		p.OrgID = orgID
	}
	p.Name, p.Short, p.Description, p.PrimaryColor, p.AIWriteMode = in.Name, in.Short, in.Description, in.PrimaryColor, in.AIWriteMode
	if in.MainLocale != nil || in.Locales != nil {
		main, others := p.MainLocale, p.Locales
		if in.MainLocale != nil {
			main = *in.MainLocale
		}
		if in.Locales != nil {
			others = *in.Locales
		}
		if p.MainLocale, p.Locales, err = normalizeLocales(main, others); err != nil {
			return p, err
		}
	}
	if in.Features != nil {
		keep := []string{}
		for _, f := range p.Features {
			if _, moved := movedFeatures[f]; moved {
				keep = append(keep, f) // markers of moved tabs stay
			}
		}
		if p.Features, err = normalizeFeatures(append(*in.Features, keep...)); err != nil {
			return p, err
		}
	}
	if in.CommentsOff != nil {
		p.CommentsOff = *in.CommentsOff
	}
	if in.AttachmentsOff != nil {
		p.AttachmentsOff = *in.AttachmentsOff
	}
	if err := s.DB.UpdateProject(ctx, p); err != nil {
		return p, err
	}
	s.event(ctx, a, "project.update", p.ID, in)
	return p, nil
}

// Projects lists projects visible to the actor.
func (s *Service) Projects(ctx context.Context, a Actor) ([]store.Project, error) {
	return s.listProjects(ctx, a, false)
}

// AllProjects lists every project of the instance for system admins: the
// "show all projects" switch in the web (ADR-0059) and all: true over MCP
// (ADR-0102); others get their own projects. Narrowed tokens never see
// more than they allow.
func (s *Service) AllProjects(ctx context.Context, a Actor) ([]store.Project, error) {
	return s.listProjects(ctx, a, a.User.IsAdmin && (a.Via == "web" || a.Via == "mcp") && !a.Restricted())
}

// listProjects lists the projects the actor is a member of (or has single
// documents shared with); all adds every other project for system admins.
// Without all, admins see only their own projects, also on the start page,
// in tasks and over MCP – other people's projects stay out of sight unless
// asked for.
func (s *Service) listProjects(ctx context.Context, a Actor, all bool) ([]store.Project, error) {
	if a.Via == "mcp" && !s.AIEnabled(ctx) {
		return nil, errAIDisabled()
	}
	ps, err := s.DB.ListProjects(ctx, a.User.ID, all)
	if err != nil {
		return nil, err
	}
	out := make([]store.Project, 0, len(ps))
	for _, p := range ps {
		if !s.visible(a, p) || (a.Via == "mcp" && p.OrgID != "" && !p.OrgAI) {
			continue
		}
		if a.User.IsAdmin {
			adminRole(&p)
		}
		out = append(out, p)
	}
	return out, nil
}

// Project returns one project if the actor can read it.
func (s *Service) Project(ctx context.Context, a Actor, ref string) (store.Project, error) {
	p, err := s.project(ctx, a, ref, store.RoleDoc)
	if err == nil && p.AdminAccess && a.User.ID != "" && a.Via != "cli" {
		// A system admin opens a project they are not a member of: the
		// owners can see that in the audit log (at most once an hour).
		key := a.User.ID + "|" + p.ID
		now := time.Now()
		if last, ok := adminOpens.Load(key); !ok || now.Sub(last.(time.Time)) > time.Hour {
			adminOpens.Store(key, now)
			s.event(ctx, a, "project.admin_access", p.ID, map[string]any{"project": p.Slug})
		}
	}
	return p, err
}

// adminOpens remembers when a system admin last opened a foreign project.
var adminOpens sync.Map

// Members lists members (readers may see them).
func (s *Service) Members(ctx context.Context, a Actor, ref string) ([]store.Member, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return nil, err
	}
	return s.DB.ListMembers(ctx, p.ID)
}

// SetMember adds or changes a member by email (owner only).
func (s *Service) SetMember(ctx context.Context, a Actor, ref, email, role string) error {
	return s.SetMemberUntil(ctx, a, ref, email, role, time.Time{})
}

// SetMemberUntil adds or changes a member; with an expiry date the member is
// a guest whose access ends then (owner only, not for the owner role).
func (s *Service) SetMemberUntil(ctx context.Context, a Actor, ref, email, role string, until time.Time) error {
	p, err := s.manageMembers(ctx, a, ref)
	if err != nil {
		return err
	}
	role, custom, err := s.resolveRole(ctx, p, role)
	if err != nil {
		return err
	}
	if role != store.RoleReader && role != store.RoleEditor && role != store.RoleOwner {
		return invalid("validation.role", nil, "role must be reader, editor or owner")
	}
	if role == store.RoleOwner && p.Role != store.RoleOwner {
		return ErrForbidden // only owners make owners
	}
	if !until.IsZero() && (role == store.RoleOwner || !until.After(time.Now())) {
		return invalid("validation.guest_until", nil, "guests need a future date and cannot be owners")
	}
	u, err := s.DB.UserByEmail(ctx, strings.TrimSpace(email))
	if err != nil {
		return invalid("validation.user_not_found", map[string]any{"email": email}, "no user with email %s", email)
	}
	if p.Role != store.RoleOwner && s.isOwnerMember(ctx, p.ID, u.ID) {
		return ErrForbidden // members managers do not change owners
	}
	if role != store.RoleOwner || !until.IsZero() {
		if err := s.keepOwner(ctx, p.ID, u.ID); err != nil {
			return err
		}
	}
	var exp store.Time
	if !until.IsZero() {
		exp = store.Time{Time: until.UTC()}
	}
	if err := s.DB.SetMember(ctx, p.ID, u.ID, role, exp); err != nil {
		return err
	}
	if err := s.DB.SetMemberCustomRole(ctx, p.ID, u.ID, custom); err != nil {
		return err
	}
	s.event(ctx, a, "project.member", p.ID, map[string]any{"user": u.ID, "role": role, "customRole": custom, "until": exp})
	return nil
}

// isOwnerMember tells whether a user is a direct owner of a project.
func (s *Service) isOwnerMember(ctx context.Context, projectID, userID string) bool {
	ms, _ := s.DB.ListMembers(ctx, projectID)
	return slices.ContainsFunc(ms, func(m store.Member) bool { return m.UserID == userID && m.Role == store.RoleOwner })
}

// keepOwner refuses to take away the last permanent owner of a project.
func (s *Service) keepOwner(ctx context.Context, projectID, userID string) error {
	ms, err := s.DB.ListMembers(ctx, projectID)
	if err != nil {
		return err
	}
	for _, m := range ms {
		if m.UserID == userID && m.Role == store.RoleOwner && m.ExpiresAt.IsZero() {
			if n, err := s.DB.CountOwners(ctx, projectID); err != nil || n <= 1 {
				return invalid("validation.last_owner", nil, "a project needs at least one owner")
			}
		}
	}
	return nil
}

// RemoveMember removes a direct member (owner only).
func (s *Service) RemoveMember(ctx context.Context, a Actor, ref, userID string) error {
	p, err := s.manageMembers(ctx, a, ref)
	if err != nil {
		return err
	}
	if p.Role != store.RoleOwner && s.isOwnerMember(ctx, p.ID, userID) {
		return ErrForbidden
	}
	if err := s.keepOwner(ctx, p.ID, userID); err != nil {
		return err
	}
	if err := s.DB.RemoveMember(ctx, p.ID, userID); err != nil {
		return err
	}
	s.event(ctx, a, "project.member_remove", p.ID, map[string]string{"user": userID})
	return nil
}
