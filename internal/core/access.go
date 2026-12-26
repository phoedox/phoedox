package core

import (
	"context"
	"slices"
	"strconv"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
)

// Scope narrows what a token or an OAuth grant may do. A nil scope means
// the full rights of the user.
type Scope struct {
	ReadOnly bool
	// Projects lists the allowed project ids; empty means all.
	Projects []string
}

// NewScope builds a scope from stored access and projects (nil if full).
func NewScope(access string, projects []string) *Scope {
	if access != store.AccessRead && len(projects) == 0 {
		return nil
	}
	return &Scope{ReadOnly: access == store.AccessRead, Projects: projects}
}

func (sc *Scope) allows(projectID string) bool {
	return sc == nil || len(sc.Projects) == 0 || slices.Contains(sc.Projects, projectID)
}

// Restricted reports whether the actor works with less than the user's
// rights (then account and admin changes are refused).
func (a Actor) Restricted() bool { return a.Scope != nil }

// OAuth reports whether the actor is an app connected with OAuth.
func (a Actor) OAuth() bool { return strings.HasPrefix(a.TokenID, "oauth:") }

// AI access modes of a project (column ai_write_mode).
const (
	AIOff     = "off"     // AI clients do not see the project
	AIRead    = "read"    // AI clients may only read
	AISuggest = "suggest" // writes become suggestions (default)
	AIDirect  = "direct"  // writes apply directly
)

const settingAI = "ai_enabled"

// AIEnabled reports whether AI clients (MCP) may be used on this instance.
// Later this becomes a setting of each organization.
func (s *Service) AIEnabled(ctx context.Context) bool {
	v, err := s.DB.Setting(ctx, settingAI, "true")
	return err != nil || v != "false"
}

// InstanceSettings are the settings a system admin can change.
type InstanceSettings struct {
	AIEnabled bool `json:"aiEnabled"`
	// QuotaProjectMB limits the stored files of each project (0 = no limit).
	QuotaProjectMB int `json:"quotaProjectMb"`
	// MaxFileCeilingMB is the largest file per upload a project's owners may
	// allow (ADR-0130); DefaultFileMB is the default without a project setting.
	MaxFileCeilingMB int `json:"maxFileCeilingMb"`
	DefaultFileMB    int `json:"defaultFileMb"`
	// VulnCheck sends reported package lists to osv.dev once a day to find
	// known vulnerabilities (off by default: the lists leave the instance).
	VulnCheck bool `json:"vulnCheck"`
	// PluginBeta offers pre-release versions of store plugins.
	PluginBeta bool `json:"pluginBeta"`
	// Signup lets anyone register with a confirmed e-mail address (ADR-0057).
	Signup bool `json:"signup"`
	// PublicProjects lets project owners make projects public (ADR-0100).
	PublicProjects bool `json:"publicProjects"`
	// RunBudgetCents is the default budget of a coding agent's run (ADR-0094).
	RunBudgetCents int `json:"runBudgetCents"`
	// Vault is the external vault for environment secrets.
	Vault VaultConfig `json:"vault"`
	// AIChat holds switch and budgets of the AI chat (ADR-0066).
	AIChat AIChatSettings `json:"aiChat"`
	// Tools tells which file tools were found (PDF previews, OCR, virus scan); read only.
	Tools map[string]bool `json:"tools,omitempty"`
}

// SettingsPatch changes some instance settings.
type SettingsPatch struct {
	AIEnabled        *bool        `json:"aiEnabled,omitempty"`
	QuotaProjectMB   *int         `json:"quotaProjectMb,omitempty"`
	MaxFileCeilingMB *int         `json:"maxFileCeilingMb,omitempty"`
	VulnCheck        *bool        `json:"vulnCheck,omitempty"`
	PluginBeta       *bool        `json:"pluginBeta,omitempty"`
	Signup           *bool        `json:"signup,omitempty"`
	PublicProjects   *bool        `json:"publicProjects,omitempty"`
	RunBudgetCents   *int         `json:"runBudgetCents,omitempty"`
	VaultKind        *string      `json:"vaultKind,omitempty"`
	VaultURL         *string      `json:"vaultUrl,omitempty"`
	VaultToken       *string      `json:"vaultToken,omitempty"` // write-only
	AIChat           *AIChatPatch `json:"aiChat,omitempty"`
}

const (
	settingQuota = "quota_project_mb"
	// settingFileCeiling is the largest file a project's owners may allow
	// per upload (MB, ADR-0130).
	settingFileCeiling = "max_file_ceiling_mb"
	settingSignup      = "signup"
)

// SignupOpen tells whether anyone may register (instance setting; the
// default comes from PHOEDOX_SIGNUP).
func (s *Service) SignupOpen(ctx context.Context) bool {
	v, err := s.DB.Setting(ctx, settingSignup, strconv.FormatBool(s.SignupDefault))
	if err != nil {
		return s.SignupDefault
	}
	return v == "true"
}

// defaultFileCeilingMB is the ceiling for a project's largest file until the
// system admin sets one; maxFileCeilingMB the highest ceiling allowed.
const (
	defaultFileCeilingMB = 1024
	maxFileCeilingMB     = 100 * 1024
)

// fileCeilingMB is the largest file per upload a project's owners may
// allow: the admin setting, never below the instance default.
func (s *Service) fileCeilingMB(ctx context.Context) int {
	v, _ := s.DB.Setting(ctx, settingFileCeiling, strconv.Itoa(defaultFileCeilingMB))
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		n = defaultFileCeilingMB
	}
	return max(n, int(s.maxUpload()>>20))
}

func (s *Service) instanceQuotaMB(ctx context.Context) int {
	v, _ := s.DB.Setting(ctx, settingQuota, "0")
	n, _ := strconv.Atoi(v)
	return n
}

func (s *Service) settings(ctx context.Context) InstanceSettings {
	tools := s.Preview.Available()
	tools["virus_scan"] = s.Scanner != nil
	vault, _ := s.vaultConfig(ctx)
	return InstanceSettings{AIEnabled: s.AIEnabled(ctx), QuotaProjectMB: s.instanceQuotaMB(ctx), MaxFileCeilingMB: s.fileCeilingMB(ctx), DefaultFileMB: int(s.maxUpload() >> 20), VulnCheck: s.vulnCheckOn(ctx), PluginBeta: s.pluginChannel(ctx) == "beta", Signup: s.SignupOpen(ctx), PublicProjects: s.publicProjectsOn(ctx), RunBudgetCents: s.instanceRunBudget(ctx), Vault: vault, AIChat: s.aiChatSettings(ctx), Tools: tools}
}

// Settings returns the instance settings (admins only).
func (s *Service) Settings(ctx context.Context, a Actor) (InstanceSettings, error) {
	if !a.User.IsAdmin || a.Via == "mcp" || a.Restricted() {
		return InstanceSettings{}, ErrForbidden
	}
	return s.settings(ctx), nil
}

// UpdateSettings changes the instance settings (admins only, not via AI).
func (s *Service) UpdateSettings(ctx context.Context, a Actor, in SettingsPatch) (InstanceSettings, error) {
	if !a.User.IsAdmin || a.Via == "mcp" || a.Restricted() {
		return InstanceSettings{}, ErrForbidden
	}
	if in.QuotaProjectMB != nil && (*in.QuotaProjectMB < 0 || *in.QuotaProjectMB > 100_000_000) {
		return InstanceSettings{}, invalid("validation.quota", nil, "quota must be between 0 and 100000000 MB")
	}
	if c := in.MaxFileCeilingMB; c != nil && (*c < 1 || *c > maxFileCeilingMB) {
		return InstanceSettings{}, invalid("validation.max_file_ceiling", map[string]any{"max": maxFileCeilingMB}, "the ceiling must be between 1 and %d MB", maxFileCeilingMB)
	}
	if err := s.saveAIChatSettings(ctx, a, in.AIChat); err != nil {
		return InstanceSettings{}, err
	}
	if in.AIEnabled != nil {
		if err := s.DB.SetSetting(ctx, settingAI, strconv.FormatBool(*in.AIEnabled), a.String()); err != nil {
			return InstanceSettings{}, err
		}
	}
	if in.VaultKind != nil || in.VaultURL != nil || in.VaultToken != nil {
		if err := s.saveVaultConfig(ctx, a, in.VaultKind, in.VaultURL, in.VaultToken); err != nil {
			return InstanceSettings{}, err
		}
	}
	if in.PluginBeta != nil {
		if err := s.DB.SetSetting(ctx, settingPluginBeta, strconv.FormatBool(*in.PluginBeta), a.String()); err != nil {
			return InstanceSettings{}, err
		}
	}
	if in.Signup != nil {
		if err := s.DB.SetSetting(ctx, settingSignup, strconv.FormatBool(*in.Signup), a.String()); err != nil {
			return InstanceSettings{}, err
		}
	}
	if in.PublicProjects != nil {
		if err := s.DB.SetSetting(ctx, settingPublicProjects, strconv.FormatBool(*in.PublicProjects), a.String()); err != nil {
			return InstanceSettings{}, err
		}
	}
	if in.RunBudgetCents != nil {
		if *in.RunBudgetCents < 1 {
			return InstanceSettings{}, invalid("validation.run_budget", nil, "the budget per run must be between 0.01 and 1000")
		}
		if err := checkBudget(*in.RunBudgetCents); err != nil {
			return InstanceSettings{}, err
		}
		if err := s.DB.SetSetting(ctx, settingRunBudget, strconv.Itoa(*in.RunBudgetCents), a.String()); err != nil {
			return InstanceSettings{}, err
		}
	}
	if in.VulnCheck != nil {
		if err := s.DB.SetSetting(ctx, settingVulnCheck, strconv.FormatBool(*in.VulnCheck), a.String()); err != nil {
			return InstanceSettings{}, err
		}
	}
	if in.MaxFileCeilingMB != nil {
		if err := s.DB.SetSetting(ctx, settingFileCeiling, strconv.Itoa(*in.MaxFileCeilingMB), a.String()); err != nil {
			return InstanceSettings{}, err
		}
	}
	if in.QuotaProjectMB != nil {
		if err := s.DB.SetSetting(ctx, settingQuota, strconv.Itoa(*in.QuotaProjectMB), a.String()); err != nil {
			return InstanceSettings{}, err
		}
	}
	s.event(ctx, a, "instance.settings", "", in)
	return s.settings(ctx), nil
}

// TokenScope checks a requested access level and project list for a new
// token or OAuth grant and returns the project ids. Only projects the
// actor can read may be chosen.
func (s *Service) TokenScope(ctx context.Context, a Actor, access string, projects []string) (string, []string, error) {
	switch access {
	case "", store.AccessWrite:
		access = store.AccessWrite
	case store.AccessRead:
	default:
		return "", nil, invalid("validation.access", nil, "access must be read or write")
	}
	var ids []string
	for _, ref := range projects {
		p, err := s.project(ctx, Actor{User: a.User, Via: "web"}, ref, store.RoleReader)
		if err != nil {
			return "", nil, invalid("validation.project_unknown", map[string]any{"project": ref}, "unknown project %s", ref)
		}
		if !slices.Contains(ids, p.ID) {
			ids = append(ids, p.ID)
		}
	}
	return access, ids, nil
}

// errAIDisabled is returned to AI clients when AI access is switched off.
func errAIDisabled() error {
	return invalid("validation.ai_disabled", nil, "AI access is disabled on this instance")
}

// filterProjects keeps the projects the actor may see.
func (s *Service) visible(a Actor, p store.Project) bool {
	if !a.Scope.allows(p.ID) {
		return false
	}
	return a.Via != "mcp" || p.AIWriteMode != AIOff
}

// VerifyAudit checks the audit log's hash chain of this tenant (admins).
func (s *Service) VerifyAudit(ctx context.Context, a Actor) (store.ChainReport, error) {
	if err := s.adminOnly(a); err != nil {
		return store.ChainReport{}, err
	}
	r, err := s.DB.VerifyEventChain(ctx)
	if err == nil {
		s.event(ctx, a, "audit.verify", "", map[string]any{"ok": r.OK, "checked": r.Checked, "broken": r.Broken})
	}
	return r, err
}
