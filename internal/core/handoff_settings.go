package core

import (
	"context"
	"strconv"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
)

// Settings around binding instructions and runs (ADR-0094, Jan's answers of
// 2026-11-30): an organization's own binding text next to the pages marked
// binding for it, the default budget of runs per instance and organization,
// and whether AI clients may start hand-offs.

const (
	settingRunBudget   = "run_budget_cents" // instance default per run
	defaultRunBudget   = 500
	maxOrgInstructions = 60000
)

// Who may start a hand-off or run besides people (handoff_settings.ai_start).
const (
	AIStartOff     = "off"     // AI clients only preview
	AIStartSuggest = "suggest" // a suggestion people accept
	AIStartDirect  = "direct"  // AI clients start it
	AIStartAuto    = "auto"    // like the project's AI write mode
)

func orgSettingKey(kind, orgID string) string { return kind + ":" + orgID }

// OrgInstructions is an organization's own binding text and the pages of
// its projects that are binding for the whole organization.
type OrgInstructions struct {
	Text      string        `json:"text"`
	Pages     []BindingPage `json:"pages"`
	CanEdit   bool          `json:"canEdit"`
	UpdatedAt string        `json:"updatedAt,omitempty"`
}

func (s *Service) orgInstructionsText(ctx context.Context, orgID string) string {
	if orgID == "" {
		return ""
	}
	v, _ := s.DB.Setting(ctx, orgSettingKey("org_instructions", orgID), "")
	return v
}

// OrgAIInstructions returns them (members of the organization).
func (s *Service) OrgAIInstructions(ctx context.Context, a Actor, ref string) (OrgInstructions, error) {
	o, err := s.org(ctx, a, ref, store.OrgMemberRole)
	if err != nil {
		return OrgInstructions{}, err
	}
	out := OrgInstructions{Text: s.orgInstructionsText(ctx, o.ID), Pages: []BindingPage{}, CanEdit: o.Role == store.OrgAdmin && a.Via != "mcp"}
	pages, err := s.DB.BindingPages(ctx, "", o.ID)
	if err != nil {
		return out, err
	}
	for _, bp := range pages {
		out.Pages = append(out.Pages, BindingPage{Ref: bp.Project + "/" + bp.Slug, Title: bp.Title, Scope: bp.Scope, Version: bp.Version,
			URL: s.absLink("/p/" + bp.Project + "/d/" + bp.Slug)})
	}
	return out, nil
}

// SetOrgAIInstructions changes the organization's own text (its admins, not AI clients).
func (s *Service) SetOrgAIInstructions(ctx context.Context, a Actor, ref, text string) (OrgInstructions, error) {
	if a.Via == "mcp" || a.Plugin != "" {
		return OrgInstructions{}, ErrForbidden
	}
	o, err := s.org(ctx, a, ref, store.OrgAdmin)
	if err != nil {
		return OrgInstructions{}, err
	}
	text = strings.TrimSpace(text)
	if len(text) > maxOrgInstructions {
		return OrgInstructions{}, invalid("validation.too_long", map[string]any{"field": "instructions", "max": maxOrgInstructions}, "the instructions are too long")
	}
	if err := s.DB.SetSetting(ctx, orgSettingKey("org_instructions", o.ID), text, a.String()); err != nil {
		return OrgInstructions{}, err
	}
	s.event(ctx, a, "org.instructions", o.ID, map[string]any{"length": len(text)})
	return s.OrgAIInstructions(ctx, a, o.ID)
}

// RunDefaults are the default budget of runs for an organization.
type RunDefaults struct {
	// BudgetCents is the organization's own default (0: the instance's).
	BudgetCents int `json:"budgetCents"`
	// Instance is the instance's default.
	Instance int  `json:"instance"`
	CanEdit  bool `json:"canEdit"`
}

func (s *Service) instanceRunBudget(ctx context.Context) int {
	v, _ := s.DB.Setting(ctx, settingRunBudget, "")
	if n, err := strconv.Atoi(v); err == nil && n > 0 {
		return n
	}
	return defaultRunBudget
}

func (s *Service) orgRunBudget(ctx context.Context, orgID string) int {
	if orgID == "" {
		return 0
	}
	v, _ := s.DB.Setting(ctx, orgSettingKey("org_run_budget", orgID), "")
	n, _ := strconv.Atoi(v)
	return n
}

// runBudget is the budget of a run: the project's, else the
// organization's, else the instance's.
func (s *Service) runBudget(ctx context.Context, p store.Project, project int) int {
	if project > 0 {
		return project
	}
	if n := s.orgRunBudget(ctx, p.OrgID); n > 0 {
		return n
	}
	return s.instanceRunBudget(ctx)
}

// OrgRunDefaults returns them (members).
func (s *Service) OrgRunDefaults(ctx context.Context, a Actor, ref string) (RunDefaults, error) {
	o, err := s.org(ctx, a, ref, store.OrgMemberRole)
	if err != nil {
		return RunDefaults{}, err
	}
	return RunDefaults{BudgetCents: s.orgRunBudget(ctx, o.ID), Instance: s.instanceRunBudget(ctx), CanEdit: o.Role == store.OrgAdmin && a.Via != "mcp"}, nil
}

func checkBudget(cents int) error {
	if cents < 0 || cents > 100000 {
		return invalid("validation.run_budget", nil, "the budget per run must be between 0.01 and 1000")
	}
	return nil
}

// SetOrgRunDefaults changes the organization's default (admins; 0 = the instance's).
func (s *Service) SetOrgRunDefaults(ctx context.Context, a Actor, ref string, cents int) (RunDefaults, error) {
	if a.Via == "mcp" || a.Plugin != "" {
		return RunDefaults{}, ErrForbidden
	}
	o, err := s.org(ctx, a, ref, store.OrgAdmin)
	if err != nil {
		return RunDefaults{}, err
	}
	if err := checkBudget(cents); err != nil {
		return RunDefaults{}, err
	}
	if err := s.DB.SetSetting(ctx, orgSettingKey("org_run_budget", o.ID), strconv.Itoa(cents), a.String()); err != nil {
		return RunDefaults{}, err
	}
	s.event(ctx, a, "org.run_budget", o.ID, map[string]any{"cents": cents})
	return s.OrgRunDefaults(ctx, a, o.ID)
}

// aiMayStart tells how an AI client's request to start a hand-off is
// handled: "" (refused), "suggest" or "direct".
func (s *Service) aiMayStart(ctx context.Context, a Actor, p store.Project, setting string) string {
	switch setting {
	case AIStartDirect:
		return AIStartDirect
	case AIStartSuggest:
		return AIStartSuggest
	case AIStartAuto:
		if p.AIWriteMode == "suggest" || s.fourEyes(ctx, p) || !s.can(ctx, a, s.projectRole(ctx, a, p), PermAIWrite) {
			return AIStartSuggest
		}
		return AIStartDirect
	}
	return ""
}
