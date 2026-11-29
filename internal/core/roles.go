package core

import (
	"context"
	"slices"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
)

// Custom roles (ADR-0093): a role is a named set of permissions of an
// organization. Reader, editor and owner stay built-in roles made from
// these permissions. Holders of a custom role keep the built-in role that
// matches it (reader or editor), so every existing rank check holds; the
// single permissions below are checked where they matter. Creating and
// assigning custom roles is the enterprise feature custom_roles; existing
// assignments always apply.

// Permissions of roles.
const (
	PermRead    = "read"     // see the project's pages and entries
	PermEdit    = "edit"     // change pages, entries and boards
	PermPublish = "publish"  // publish changes (without it, page changes wait in drafts)
	PermDecide  = "decide"   // answer proposed decisions
	PermAIWrite = "ai_write" // one's AI clients write directly (else as suggestions)
	PermPlugins = "plugins"  // switch the project's plugins and their settings
	PermMembers = "members"  // add and change members and groups (not owners)
)

// AllPermissions lists the permissions in display order.
var AllPermissions = []string{PermRead, PermEdit, PermPublish, PermDecide, PermAIWrite, PermPlugins, PermMembers}

// builtinPerms are the permissions of the built-in roles.
var builtinPerms = map[string][]string{
	store.RoleReader: {PermRead},
	store.RoleEditor: {PermRead, PermEdit, PermPublish, PermDecide, PermAIWrite},
	store.RoleOwner:  AllPermissions,
}

// baseRole is the built-in role a custom role's holders get: editor when
// it may edit, else reader.
func baseRole(perms []string) string {
	if slices.Contains(perms, PermEdit) {
		return store.RoleEditor
	}
	return store.RoleReader
}

// can tells whether the actor holds a permission in a project (p as
// returned by s.project: the role there is the person's project role).
// Custom roles give their permissions; built-in assignments (directly or
// through groups) give theirs; a stronger role from elsewhere (provider
// links) gives its built-in permissions.
func (s *Service) can(ctx context.Context, a Actor, p store.Project, perm string) bool {
	if p.Role == store.RoleOwner {
		return true
	}
	custom, plain, err := s.DB.UserCustomRoles(ctx, p.ID, a.User.ID)
	if err != nil || len(custom) == 0 {
		return slices.Contains(builtinPerms[p.Role], perm)
	}
	best := ""
	for _, ps := range custom {
		if slices.Contains(ps, perm) {
			return true
		}
		best = maxRole(best, baseRole(ps))
	}
	for _, r := range plain {
		if slices.Contains(builtinPerms[r], perm) {
			return true
		}
		best = maxRole(best, r)
	}
	if rank[p.Role] > rank[best] {
		return slices.Contains(builtinPerms[p.Role], perm)
	}
	return false
}

// projectRole returns the project with the person's project role (p may
// carry a document's role).
func (s *Service) projectRole(ctx context.Context, a Actor, p store.Project) store.Project {
	if pp, err := s.project(ctx, a, p.ID, store.RoleDoc); err == nil {
		return pp
	}
	return p
}

// mayPublish tells whether page changes may go live directly; without the
// publish permission they wait in a draft for someone who has it.
func (s *Service) mayPublish(ctx context.Context, a Actor, p store.Project) bool {
	return s.can(ctx, a, s.projectRole(ctx, a, p), PermPublish)
}

// canIn loads the project and checks a permission.
func (s *Service) canIn(ctx context.Context, a Actor, ref, perm string) (store.Project, bool, error) {
	p, err := s.project(ctx, a, ref, store.RoleDoc)
	if err != nil {
		return p, false, err
	}
	return p, s.can(ctx, a, p, perm), nil
}

// RoleInput creates or changes a custom role.
type RoleInput struct {
	Name        string   `json:"name"`
	Permissions []string `json:"permissions"`
}

// RolesView lists an organization's roles and whether new ones can be made.
type RolesView struct {
	Roles       []store.Role `json:"roles"`
	Permissions []string     `json:"permissions"`
	Available   bool         `json:"available"`
}

// Roles lists an organization's custom roles (members of the organization).
func (s *Service) Roles(ctx context.Context, a Actor, orgRef string) (RolesView, error) {
	if err := s.fullUser(a); err != nil {
		return RolesView{}, err
	}
	o, err := s.org(ctx, a, orgRef, "")
	if err != nil {
		return RolesView{}, err
	}
	rs, err := s.DB.Roles(ctx, o.ID)
	if err != nil {
		return RolesView{}, err
	}
	sub := orgSubject(o)
	return RolesView{Roles: rs, Permissions: AllPermissions, Available: s.enterpriseAllowed(ctx, FeatureCustomRoles, &sub)}, nil
}

func cleanPerms(in []string) ([]string, error) {
	out := []string{}
	for _, p := range in {
		p = strings.TrimSpace(p)
		if !slices.Contains(AllPermissions, p) {
			return nil, invalid("validation.role_permission", map[string]any{"permission": p}, "unknown permission %q", p)
		}
		if !slices.Contains(out, p) {
			out = append(out, p)
		}
	}
	if !slices.Contains(out, PermRead) {
		out = append([]string{PermRead}, out...) // every role reads
	}
	if slices.Contains(out, PermPublish) && !slices.Contains(out, PermEdit) {
		return nil, invalid("validation.role_publish_edit", nil, "publishing needs the edit permission")
	}
	return out, nil
}

// SaveRole creates (id "") or changes a custom role (organization admins).
func (s *Service) SaveRole(ctx context.Context, a Actor, orgRef, id string, in RoleInput) (store.Role, error) {
	if err := s.fullUser(a); err != nil {
		return store.Role{}, err
	}
	o, err := s.org(ctx, a, orgRef, store.OrgAdmin)
	if err != nil {
		return store.Role{}, err
	}
	sub := orgSubject(o)
	if err := s.requireEnterprise(ctx, FeatureCustomRoles, &sub); err != nil {
		return store.Role{}, err
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 60 {
		return store.Role{}, invalid("validation.role_name", nil, "a role needs a name (at most 60 characters)")
	}
	perms, err := cleanPerms(in.Permissions)
	if err != nil {
		return store.Role{}, err
	}
	r := store.Role{ID: newID(), OrgID: o.ID, Name: name, Permissions: perms, CreatedAt: store.Now()}
	if id != "" {
		cur, err := s.DB.GetRole(ctx, id)
		if err != nil || cur.OrgID != o.ID {
			return store.Role{}, ErrNotFound
		}
		r.ID, r.CreatedAt = cur.ID, cur.CreatedAt
	}
	if err := s.DB.SaveRole(ctx, r); err != nil {
		return r, err
	}
	if id != "" {
		if err := s.DB.SyncRoleBase(ctx, r.ID, baseRole(perms)); err != nil {
			return r, err
		}
	}
	s.event(ctx, a, "org.role_save", r.ID, map[string]any{"org": o.ID, "name": r.Name, "permissions": r.Permissions})
	return r, nil
}

// DeleteRole removes a custom role; its holders keep the matching built-in
// role (organization admins).
func (s *Service) DeleteRole(ctx context.Context, a Actor, orgRef, id string) error {
	if err := s.fullUser(a); err != nil {
		return err
	}
	o, err := s.org(ctx, a, orgRef, store.OrgAdmin)
	if err != nil {
		return err
	}
	if err := s.DB.DeleteRole(ctx, o.ID, id); err != nil {
		return err
	}
	s.event(ctx, a, "org.role_delete", id, map[string]any{"org": o.ID})
	return nil
}

// resolveRole turns a requested role into the built-in role to store and
// the custom role ("" for built-in roles). Custom roles are given as
// "role:<id>" and must belong to the project's organization.
func (s *Service) resolveRole(ctx context.Context, p store.Project, role string) (string, string, error) {
	id, ok := strings.CutPrefix(role, "role:")
	if !ok {
		return role, "", nil
	}
	r, err := s.DB.GetRole(ctx, id)
	if err != nil || p.OrgID == "" || r.OrgID != p.OrgID {
		return "", "", invalid("validation.role_unknown", nil, "unknown role")
	}
	o, err := s.DB.OrgFor(ctx, p.OrgID, "")
	if err != nil {
		return "", "", err
	}
	sub := orgSubject(o)
	if err := s.requireEnterprise(ctx, FeatureCustomRoles, &sub); err != nil {
		return "", "", err
	}
	return baseRole(r.Permissions), r.ID, nil
}

// manageMembers checks the right to change members: owners, or holders of
// the members permission (who cannot touch owners or hand out owner).
func (s *Service) manageMembers(ctx context.Context, a Actor, ref string) (store.Project, error) {
	if a.Via == "mcp" || a.Plugin != "" {
		return store.Project{}, ErrForbidden
	}
	p, ok, err := s.canIn(ctx, a, ref, PermMembers)
	if err != nil {
		return p, err
	}
	if !ok {
		return p, ErrForbidden
	}
	return p, nil
}
