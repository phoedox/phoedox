package core

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/phoedox/phoedox/internal/graph"
	"github.com/phoedox/phoedox/internal/store"
)

// OrgInput creates or changes an organization.
type OrgInput struct {
	Name      string `json:"name,omitempty"`
	Slug      string `json:"slug,omitempty"`
	UsageType string `json:"usageType,omitempty"` // system admins only
	AIEnabled *bool  `json:"aiEnabled,omitempty"` // org admins
	QuotaMB   *int   `json:"quotaMb,omitempty"`   // org admins, below the instance limit
	// AppDomainAllowed allows the app on an own domain (system admins).
	AppDomainAllowed *bool `json:"appDomainAllowed,omitempty"`
	// DiscoveryOff forbids network discovery in all projects (org admins).
	DiscoveryOff *bool `json:"discoveryOff,omitempty"`
	// MaxVisibility caps project visibility (org admins, ADR-0100): public,
	// or org (public projects are then readable by all members only).
	MaxVisibility *string `json:"maxVisibility,omitempty"`
	AdminEmail    string  `json:"adminEmail,omitempty"` // first admin when creating (default: creator)
	// AI chat (ADR-0066): switch and budgets in cents per month; a negative
	// budget goes back to the default. AIChatCap is for system admins.
	AIChat           *bool `json:"aiChat,omitempty"`
	AIChatBudget     *int  `json:"aiChatBudget,omitempty"`
	AIChatUserBudget *int  `json:"aiChatUserBudget,omitempty"`
	AIChatCap        *int  `json:"aiChatCap,omitempty"`
	// AIChatModel is the organization's default model ("" = the instance's).
	AIChatModel *string `json:"aiChatModel,omitempty"`
	// Prices (usage-prices-concept): PricesHiddenAdmin and IncludedTokens
	// are for system admins, PricesHidden and Warn for organization admins.
	PricesHiddenAdmin *bool   `json:"pricesHiddenAdmin,omitempty"`
	PricesHidden      *bool   `json:"pricesHidden,omitempty"`
	IncludedTokens    *int64  `json:"includedTokens,omitempty"`
	Warn              *string `json:"warn,omitempty"`
	// AIRequests lets members ask for more AI usage (organization admins).
	AIRequests *bool `json:"aiRequests,omitempty"`
}

// OrgDetail is an organization with members and groups (for its members).
type OrgDetail struct {
	store.Org
	Members []store.OrgMember `json:"members"`
	Groups  []store.Group     `json:"groups"`
}

func (s *Service) fullUser(a Actor) error {
	if a.Via == "mcp" || a.Restricted() {
		return ErrForbidden
	}
	return nil
}

// org loads an organization; need is "" (any member), member or admin.
// System admins may do everything.
func (s *Service) org(ctx context.Context, a Actor, ref, need string) (store.Org, error) {
	o, err := s.DB.OrgFor(ctx, ref, a.User.ID)
	if err != nil {
		return o, err
	}
	if a.User.IsAdmin {
		if o.Role == "" {
			o.Role = store.OrgAdmin
		}
		return o, nil
	}
	if o.Role == "" {
		return o, ErrNotFound
	}
	if need == store.OrgAdmin && o.Role != store.OrgAdmin {
		return o, ErrForbidden
	}
	return o, nil
}

// Orgs lists the actor's organizations (all for system admins).
func (s *Service) Orgs(ctx context.Context, a Actor) ([]store.Org, error) {
	if a.Via == "mcp" {
		return nil, ErrForbidden
	}
	os, err := s.DB.ListOrgs(ctx, a.User.ID, a.User.IsAdmin)
	if err != nil {
		return nil, err
	}
	if a.User.IsAdmin {
		for i := range os {
			if os[i].Role == "" {
				os[i].Role = store.OrgAdmin
			}
		}
	}
	return os, nil
}

// CreateOrg creates an organization (system admins only).
func (s *Service) CreateOrg(ctx context.Context, a Actor, in OrgInput) (store.Org, error) {
	if !a.User.IsAdmin || s.fullUser(a) != nil {
		return store.Org{}, ErrForbidden
	}
	if _, ok := s.TheOrg(ctx); ok {
		return store.Org{}, invalid("validation.single_org", nil, "this instance runs for one organization")
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 100 {
		return store.Org{}, invalid("validation.name_required", nil, "name is required")
	}
	if in.Slug == "" {
		in.Slug = graph.Slugify(in.Name)
	}
	if err := graph.ValidateSlug(in.Slug); err != nil {
		return store.Org{}, invalid("validation.slug", nil, "slug: %v", err)
	}
	if in.UsageType == "" {
		in.UsageType = "commercial"
	}
	if in.UsageType != "commercial" && in.UsageType != "noncommercial" {
		return store.Org{}, invalid("validation.usage_type", nil, "usage type must be commercial or noncommercial")
	}
	admin := a.User.ID
	if in.AdminEmail != "" {
		u, err := s.DB.UserByEmail(ctx, strings.TrimSpace(in.AdminEmail))
		if err != nil {
			return store.Org{}, invalid("validation.user_not_found", map[string]any{"email": in.AdminEmail}, "no user with email %s", in.AdminEmail)
		}
		admin = u.ID
	}
	o, err := s.DB.CreateOrg(ctx, store.Org{ID: newID(), Name: in.Name, Slug: in.Slug, UsageType: in.UsageType}, admin)
	if errors.Is(err, store.ErrConflict) {
		return o, invalid("validation.slug_taken", nil, "slug is taken")
	}
	if err != nil {
		return o, err
	}
	s.event(ctx, a, "org.create", o.ID, in)
	return o, nil
}

// Org returns an organization with members and groups (members only).
func (s *Service) Org(ctx context.Context, a Actor, ref string) (OrgDetail, error) {
	if a.Via == "mcp" {
		return OrgDetail{}, ErrForbidden
	}
	o, err := s.org(ctx, a, ref, "")
	if err != nil {
		return OrgDetail{}, err
	}
	ms, err := s.DB.OrgMembers(ctx, o.ID)
	if err != nil {
		return OrgDetail{}, err
	}
	gs, err := s.DB.Groups(ctx, o.ID)
	return OrgDetail{Org: o, Members: ms, Groups: gs}, err
}

// UpdateOrg changes name, AI switch and quota (org admins) and the usage
// type (system admins only).
func (s *Service) UpdateOrg(ctx context.Context, a Actor, ref string, in OrgInput) (store.Org, error) {
	if err := s.fullUser(a); err != nil {
		return store.Org{}, err
	}
	o, err := s.org(ctx, a, ref, store.OrgAdmin)
	if err != nil {
		return o, err
	}
	if n := strings.TrimSpace(in.Name); n != "" {
		o.Name = n
	}
	if in.UsageType != "" && in.UsageType != o.UsageType {
		if !a.User.IsAdmin {
			return o, ErrForbidden
		}
		if in.UsageType != "commercial" && in.UsageType != "noncommercial" {
			return o, invalid("validation.usage_type", nil, "usage type must be commercial or noncommercial")
		}
		o.UsageType = in.UsageType
	}
	if in.AppDomainAllowed != nil && *in.AppDomainAllowed != o.AppDomainAllowed {
		if !a.User.IsAdmin {
			return o, ErrForbidden
		}
		o.AppDomainAllowed = *in.AppDomainAllowed
	}
	if in.AIEnabled != nil {
		o.AIEnabled = *in.AIEnabled
	}
	if in.DiscoveryOff != nil {
		o.DiscoveryOff = *in.DiscoveryOff
	}
	if in.MaxVisibility != nil {
		if *in.MaxVisibility != store.VisibilityPublic && *in.MaxVisibility != store.VisibilityOrg {
			return o, invalid("validation.max_visibility", nil, "the cap must be public or org")
		}
		o.MaxVisibility = *in.MaxVisibility
	}
	if in.QuotaMB != nil {
		max := s.instanceQuotaMB(ctx)
		if *in.QuotaMB < 0 || (max > 0 && *in.QuotaMB > max) {
			return o, invalid("validation.quota_above_max", map[string]any{"max": max}, "the quota must be between 0 and %d MB", max)
		}
		o.QuotaMB = *in.QuotaMB
	}
	if err := s.applyOrgAIChat(ctx, a, &o, in); err != nil {
		return o, err
	}
	if err := applyOrgPrices(a, &o, in); err != nil {
		return o, err
	}
	if err := s.DB.UpdateOrg(ctx, o); err != nil {
		return o, err
	}
	s.event(ctx, a, "org.update", o.ID, in)
	return o, nil
}

// SetOrgMember adds a user (by email) or changes their role (org admins).
func (s *Service) SetOrgMember(ctx context.Context, a Actor, ref, email, role string) error {
	if err := s.fullUser(a); err != nil {
		return err
	}
	o, err := s.org(ctx, a, ref, store.OrgAdmin)
	if err != nil {
		return err
	}
	if role != store.OrgAdmin && role != store.OrgMemberRole {
		return invalid("validation.role", nil, "role must be admin or member")
	}
	u, err := s.DB.UserByEmail(ctx, strings.TrimSpace(email))
	if err != nil {
		return invalid("validation.user_not_found", map[string]any{"email": email}, "no user with email %s", email)
	}
	if role != store.OrgAdmin {
		if err := s.keepOrgAdmin(ctx, o.ID, u.ID); err != nil {
			return err
		}
	}
	if err := s.DB.SetOrgMember(ctx, o.ID, u.ID, role); err != nil {
		return err
	}
	s.event(ctx, a, "org.member", o.ID, map[string]string{"user": u.ID, "role": role})
	return nil
}

// RemoveOrgMember removes a user from an organization and its groups.
func (s *Service) RemoveOrgMember(ctx context.Context, a Actor, ref, userID string) error {
	if err := s.fullUser(a); err != nil {
		return err
	}
	o, err := s.org(ctx, a, ref, store.OrgAdmin)
	if err != nil {
		return err
	}
	if err := s.keepOrgAdmin(ctx, o.ID, userID); err != nil {
		return err
	}
	if err := s.DB.RemoveOrgMember(ctx, o.ID, userID); err != nil {
		return err
	}
	s.event(ctx, a, "org.member_remove", o.ID, map[string]string{"user": userID})
	return nil
}

func (s *Service) keepOrgAdmin(ctx context.Context, orgID, userID string) error {
	ms, err := s.DB.OrgMembers(ctx, orgID)
	if err != nil {
		return err
	}
	for _, m := range ms {
		if m.UserID == userID && m.Role == store.OrgAdmin {
			if n, err := s.DB.CountOrgAdmins(ctx, orgID); err != nil || n <= 1 {
				return invalid("validation.last_org_admin", nil, "an organization needs at least one admin")
			}
		}
	}
	return nil
}

// GroupInput creates or changes a group.
type GroupInput struct {
	Name      string `json:"name"`
	OIDCGroup string `json:"oidcGroup"`
}

// SaveGroup creates (id "") or changes a group (org admins).
func (s *Service) SaveGroup(ctx context.Context, a Actor, ref, id string, in GroupInput) (store.Group, error) {
	if err := s.fullUser(a); err != nil {
		return store.Group{}, err
	}
	o, err := s.org(ctx, a, ref, store.OrgAdmin)
	if err != nil {
		return store.Group{}, err
	}
	in.Name, in.OIDCGroup = strings.TrimSpace(in.Name), strings.TrimSpace(in.OIDCGroup)
	if in.Name == "" || len(in.Name) > 100 || len(in.OIDCGroup) > 200 {
		return store.Group{}, invalid("validation.name_required", nil, "name is required")
	}
	if in.OIDCGroup != "" && !s.SSOGroupsAllowed(ctx) {
		// Keep a mapping that exists; only setting a new one needs the license.
		if cur, err := s.DB.GetGroup(ctx, id); id == "" || err != nil || cur.OIDCGroup != in.OIDCGroup {
			return store.Group{}, invalid("validation.license_feature", map[string]any{"feature": FeatureSSOGroups}, "groups from SSO need a license in the single-organization edition")
		}
	}
	g := store.Group{ID: id, OrgID: o.ID, Name: in.Name, OIDCGroup: in.OIDCGroup}
	if id == "" {
		g.ID = newID()
	} else if cur, err := s.DB.GetGroup(ctx, id); err != nil || cur.OrgID != o.ID {
		return g, ErrNotFound
	}
	if err := s.DB.SaveGroup(ctx, g); errors.Is(err, store.ErrConflict) {
		return g, invalid("validation.group_taken", nil, "a group with this name exists")
	} else if err != nil {
		return g, err
	}
	s.event(ctx, a, "group.save", g.ID, in)
	return g, nil
}

// DeleteGroup deletes a group with its grants (org admins).
func (s *Service) DeleteGroup(ctx context.Context, a Actor, ref, id string) error {
	g, err := s.groupIn(ctx, a, ref, id)
	if err != nil {
		return err
	}
	if err := s.DB.DeleteGroup(ctx, g.ID); err != nil {
		return err
	}
	s.event(ctx, a, "group.delete", g.ID, nil)
	return nil
}

// SetGroupMember adds or removes an organization member (org admins).
func (s *Service) SetGroupMember(ctx context.Context, a Actor, ref, id, email string, on bool) error {
	g, err := s.groupIn(ctx, a, ref, id)
	if err != nil {
		return err
	}
	u, err := s.DB.UserByEmail(ctx, strings.TrimSpace(email))
	if err != nil {
		return invalid("validation.user_not_found", map[string]any{"email": email}, "no user with email %s", email)
	}
	if on {
		ms, err := s.DB.OrgMembers(ctx, g.OrgID)
		if err != nil {
			return err
		}
		member := false
		for _, m := range ms {
			member = member || m.UserID == u.ID
		}
		if !member {
			return invalid("validation.not_org_member", map[string]any{"email": email}, "%s is not a member of the organization", email)
		}
	}
	if err := s.DB.SetGroupMember(ctx, g.ID, u.ID, "manual", on); err != nil {
		return err
	}
	s.event(ctx, a, "group.member", g.ID, map[string]any{"user": u.ID, "on": on})
	return nil
}

func (s *Service) groupIn(ctx context.Context, a Actor, ref, id string) (store.Group, error) {
	if err := s.fullUser(a); err != nil {
		return store.Group{}, err
	}
	o, err := s.org(ctx, a, ref, store.OrgAdmin)
	if err != nil {
		return store.Group{}, err
	}
	g, err := s.DB.GetGroup(ctx, id)
	if err != nil || g.OrgID != o.ID {
		return g, ErrNotFound
	}
	return g, nil
}

// ProjectGroups lists the groups with access to a project (readers).
func (s *Service) ProjectGroups(ctx context.Context, a Actor, ref string) ([]store.ProjectGroup, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return nil, err
	}
	return s.DB.ProjectGroups(ctx, p.ID)
}

// SetProjectGroup gives a group of the project's organization a role ("" removes it; owners).
func (s *Service) SetProjectGroup(ctx context.Context, a Actor, ref, groupID, role string) error {
	if err := s.fullUser(a); err != nil {
		return err
	}
	p, err := s.manageMembers(ctx, a, ref)
	if err != nil {
		return err
	}
	g, err := s.DB.GetGroup(ctx, groupID)
	if err != nil || g.OrgID == "" || g.OrgID != p.OrgID {
		return invalid("validation.group_org", nil, "only groups of the project's organization")
	}
	custom := ""
	if role != "" {
		if role, custom, err = s.resolveRole(ctx, p, role); err != nil {
			return err
		}
	}
	if role != "" && role != store.RoleReader && role != store.RoleEditor && role != store.RoleOwner {
		return invalid("validation.role", nil, "role must be reader, editor or owner")
	}
	if p.Role != store.RoleOwner {
		cur, _ := s.DB.ProjectGroups(ctx, p.ID)
		if role == store.RoleOwner || slices.ContainsFunc(cur, func(x store.ProjectGroup) bool { return x.GroupID == g.ID && x.Role == store.RoleOwner }) {
			return ErrForbidden // only owners make or change owner groups
		}
	}
	if err := s.DB.SetProjectGroup(ctx, p.ID, g.ID, role); err != nil {
		return err
	}
	if role != "" {
		if err := s.DB.SetGroupCustomRole(ctx, p.ID, g.ID, custom); err != nil {
			return err
		}
	}
	s.event(ctx, a, "project.group", p.ID, map[string]string{"group": g.ID, "role": role, "customRole": custom})
	return nil
}

// SyncOIDCGroups applies the groups an identity provider reports for a user.
func (s *Service) SyncOIDCGroups(ctx context.Context, userID string, groups []string) error {
	return s.DB.SyncOIDCGroups(ctx, userID, groups)
}
