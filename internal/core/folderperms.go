package core

import (
	"context"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
)

// Folder permissions (ADR-0093): rules on a category or folder, inherited
// by its documents next to project and document permissions. For a page,
// a document grant wins, then the rule of the deepest folder that has one
// for the person (their own rule, else the strongest of their groups, else
// the rule for everyone); "none" hides the folder's pages in lists,
// search, MCP and files. Owners always see everything. Managing rules is
// the enterprise feature folder_permissions; existing rules always apply.

// folderOf finds the rule of the deepest folder of a category that has one.
func folderOf(rules map[string]string, category string) (string, bool) {
	for c := strings.Trim(category, "/"); c != ""; {
		if r, ok := rules[c]; ok {
			return r, true
		}
		i := strings.LastIndex(c, "/")
		if i < 0 {
			break
		}
		c = c[:i]
	}
	return "", false
}

// folderRole applies folder rules to a base role (the project role):
// the deepest rule replaces it, "none" removes it.
func folderRole(rules map[string]string, category, base string) string {
	if len(rules) == 0 {
		return base
	}
	r, ok := folderOf(rules, category)
	if !ok {
		return base
	}
	if r == "none" {
		return ""
	}
	return r
}

// folderRules loads the rules that apply to the actor (nil when none).
func (s *Service) folderRules(ctx context.Context, a Actor, p store.Project) (map[string]string, error) {
	if a.User.ID == "" {
		return nil, nil
	}
	if p.Role == store.RoleVisitor {
		// Visitors are not in the project: folders closed for everyone stay
		// closed, other rules do not raise them (ADR-0100).
		closed, err := s.DB.ClosedFolders(ctx, p.ID)
		if err != nil || len(closed) == 0 {
			return nil, err
		}
		rules := map[string]string{}
		for f, c := range closed {
			rules[f] = store.RoleVisitor
			if c {
				rules[f] = "none"
			}
		}
		return rules, nil
	}
	return s.DB.FolderRules(ctx, p.ID, a.User.ID, p.Role != store.RoleDoc)
}

// closedFolder tells, for pages shown outside the project (publications,
// share links of a project), whether a category lies in a folder closed
// for everyone.
func (s *Service) closedFolder(ctx context.Context, projectID string) func(category string) bool {
	closed, _ := s.DB.ClosedFolders(ctx, projectID)
	return func(category string) bool {
		if len(closed) == 0 {
			return false
		}
		for c := strings.Trim(category, "/"); c != ""; {
			if v, ok := closed[c]; ok {
				return v
			}
			i := strings.LastIndex(c, "/")
			if i < 0 {
				break
			}
			c = c[:i]
		}
		return false
	}
}

// folderEditable checks that the actor may write pages into a folder.
func (s *Service) folderEditable(ctx context.Context, a Actor, p store.Project, category string) error {
	if p.Role == store.RoleOwner {
		return nil
	}
	rules, err := s.folderRules(ctx, a, p)
	if err != nil {
		return err
	}
	base := p.Role
	if base == store.RoleDoc {
		base = ""
	}
	if rank[folderRole(rules, category, base)] < rank[store.RoleEditor] {
		return ErrForbidden
	}
	return nil
}

// FolderRuleInput sets a rule: Email or Group names who (both empty =
// everyone in the project); Role is none, reader or editor ("" removes it).
type FolderRuleInput struct {
	Folder string `json:"folder"`
	Email  string `json:"email,omitempty"`
	Group  string `json:"group,omitempty"`
	Role   string `json:"role"`
}

// FolderRulesView lists folder rules and whether new ones can be set here.
type FolderRulesView struct {
	Rules     []store.FolderGrant `json:"rules"`
	Available bool                `json:"available"`
}

// FolderRules lists a project's folder rules (owners), optionally of one
// folder.
func (s *Service) FolderRules(ctx context.Context, a Actor, ref, folder string) (FolderRulesView, error) {
	p, err := s.project(ctx, a, ref, store.RoleOwner)
	if err != nil {
		return FolderRulesView{}, err
	}
	rules, err := s.DB.FolderGrants(ctx, p.ID, strings.Trim(folder, "/"))
	if err != nil {
		return FolderRulesView{}, err
	}
	v := FolderRulesView{Rules: rules}
	if sub, err := s.projectSubject(ctx, p); err == nil {
		v.Available = s.enterpriseAllowed(ctx, FeatureFolderPermissions, &sub)
	}
	return v, nil
}

// SetFolderRule sets or removes a folder rule (owners; setting needs the
// enterprise feature folder_permissions, removing always works).
func (s *Service) SetFolderRule(ctx context.Context, a Actor, ref string, in FolderRuleInput) ([]store.FolderGrant, error) {
	p, err := s.project(ctx, a, ref, store.RoleOwner)
	if err != nil {
		return nil, err
	}
	if a.Via == "mcp" || a.Plugin != "" {
		return nil, ErrForbidden
	}
	folder := strings.Trim(strings.TrimSpace(in.Folder), "/")
	if folder == "" || len(folder) > 300 {
		return nil, invalid("validation.folder_rule_folder", nil, "which folder?")
	}
	g := store.FolderGrant{ID: newID(), ProjectID: p.ID, Folder: folder, Role: in.Role, CreatedAt: store.Now()}
	switch {
	case in.Email != "" && in.Group != "":
		return nil, invalid("validation.folder_rule_who", nil, "a rule is for one person, one group or everyone")
	case in.Email != "":
		u, err := s.DB.UserByEmail(ctx, strings.TrimSpace(in.Email))
		if err != nil {
			return nil, invalid("validation.folder_rule_user", map[string]any{"email": in.Email}, "no account with this e-mail")
		}
		g.UserID = u.ID
	case in.Group != "":
		grp, err := s.DB.GetGroup(ctx, in.Group)
		if err != nil || grp.OrgID == "" || grp.OrgID != p.OrgID {
			return nil, invalid("validation.group_org", nil, "only groups of the project's organization")
		}
		g.GroupID = grp.ID
	}
	if in.Role == "" {
		list, err := s.DB.FolderGrants(ctx, p.ID, folder)
		if err != nil {
			return nil, err
		}
		for _, x := range list {
			if x.UserID == g.UserID && x.GroupID == g.GroupID {
				if err := s.DB.DeleteFolderGrant(ctx, p.ID, x.ID); err != nil {
					return nil, err
				}
			}
		}
		s.event(ctx, a, "folder.rule_remove", p.ID, map[string]string{"folder": folder, "user": g.UserID, "group": g.GroupID})
		return s.DB.FolderGrants(ctx, p.ID, folder)
	}
	if in.Role != "none" && in.Role != store.RoleReader && in.Role != store.RoleEditor {
		return nil, invalid("validation.folder_rule_role", nil, "the role must be none, reader or editor")
	}
	sub, err := s.projectSubject(ctx, p)
	if err != nil {
		return nil, err
	}
	if err := s.requireEnterprise(ctx, FeatureFolderPermissions, &sub); err != nil {
		return nil, err
	}
	if err := s.DB.SetFolderGrant(ctx, g); err != nil {
		return nil, err
	}
	s.event(ctx, a, "folder.rule_set", p.ID, map[string]string{"folder": folder, "user": g.UserID, "group": g.GroupID, "role": g.Role})
	s.contentChanged(ctx, a, p.ID)
	return s.DB.FolderGrants(ctx, p.ID, folder)
}

// DeleteFolderRule removes a rule by id (owners).
func (s *Service) DeleteFolderRule(ctx context.Context, a Actor, ref, id string) error {
	p, err := s.project(ctx, a, ref, store.RoleOwner)
	if err != nil {
		return err
	}
	if a.Via == "mcp" || a.Plugin != "" {
		return ErrForbidden
	}
	if err := s.DB.DeleteFolderGrant(ctx, p.ID, id); err != nil {
		return err
	}
	s.event(ctx, a, "folder.rule_remove", p.ID, map[string]string{"id": id})
	return nil
}
