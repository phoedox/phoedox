// Package core contains the business logic: permissions, validation,
// mention extraction and the suggestion workflow for AI clients.
// HTTP and MCP are thin layers on top of it.
package core

import (
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"github.com/phoedox/phoedox/internal/ai"
	"github.com/phoedox/phoedox/internal/blob"
	"github.com/phoedox/phoedox/internal/botcheck"
	"github.com/phoedox/phoedox/internal/jobs"
	"github.com/phoedox/phoedox/internal/mail"
	"github.com/phoedox/phoedox/internal/preview"
	"github.com/phoedox/phoedox/internal/render"
	"github.com/phoedox/phoedox/internal/scan"
	"sync"
	"sync/atomic"
	"time"

	"github.com/phoedox/phoedox/internal/graph"
	"github.com/phoedox/phoedox/internal/requests"
	"github.com/phoedox/phoedox/internal/secret"
	"github.com/phoedox/phoedox/internal/store"
)

var (
	// ErrForbidden: the actor may not do this.
	ErrForbidden = errors.New("forbidden")
	// ErrNotFound: missing or not visible (we do not reveal which).
	ErrNotFound = store.ErrNotFound
	// ErrConflict: duplicate slug or stale version.
	ErrConflict = store.ErrConflict
)

// InvalidError describes bad input. Key and Params let the web app show a
// translated message; Msg is the English fallback (also used for MCP).
type InvalidError struct {
	Key    string         `json:"key"`
	Params map[string]any `json:"params,omitempty"`
	Msg    string         `json:"error"`
}

func (e *InvalidError) Error() string { return e.Msg }

// Invalid builds an InvalidError for other packages (auth, server).
func Invalid(key string, params map[string]any, format string, args ...any) error {
	return invalid(key, params, format, args...)
}

func invalid(key string, params map[string]any, format string, args ...any) error {
	return &InvalidError{Key: key, Params: params, Msg: fmt.Sprintf(format, args...)}
}

// Actor is whoever performs an action.
type Actor struct {
	User    store.User
	Via     string // web | token | mcp | cli
	TokenID string
	// Scope narrows the rights of tokens and OAuth grants (nil = full).
	Scope *Scope
	// Plugin is set while a plugin acts for the user; it never has more
	// rights than the user (and an AI client stays an AI client).
	Plugin string
}

// String is the actor as stored in events and versions.
func (a Actor) String() string {
	if a.Plugin != "" {
		return "plugin:" + a.User.ID + ":" + a.Plugin
	}
	switch a.Via {
	case "mcp":
		return "mcp:" + a.User.ID + ":" + a.TokenID
	case ViaMCPApp: // a click in a view inside an AI chat (ADR-0133)
		return "mcpapp:" + a.User.ID + ":" + a.TokenID
	case "token":
		return "token:" + a.User.ID + ":" + a.TokenID
	case "cli":
		return "cli"
	case "system":
		return "system"
	case "agent":
		return "agent:" + a.TokenID
	case "rule":
		return "rule:" + a.TokenID
	case "code":
		return "code:" + a.TokenID // a pull request of a code connection
	default:
		return "user:" + a.User.ID
	}
}

// Service bundles the core operations.
type Service struct {
	DB *store.DB
	// Renderer is the headless Chrome service (ADR-0095; not configured: nil
	// or no URL); RendererTarget is where it reaches Phoedox ("" = PublicURL).
	Renderer       *render.Renderer
	RendererTarget string
	// LiveViewers counts people who have a document open in the live
	// editor (nil: unknown, e.g. in tests).
	LiveViewers func(documentID string) int
	// readingSeen throttles readings per series (tenant|entity|metric → time.Time).
	readingSeen sync.Map
	// prChecked throttles pull request checks per repository (id → time.Time).
	prChecked sync.Map
	// runners hands work to the runners of coding agents (ADR-0094).
	runners    *runnerHub
	runnerOnce sync.Once
	// trackerAPI points tracker addresses at test servers (tests only).
	trackerAPI map[string]string
	// PaymentsBaseURL replaces the payment provider's API address (tests).
	PaymentsBaseURL string
	paymentMu       sync.Mutex
	paymentHandlers map[string]PaymentHandler
	// MaxDepth limits traversals (admin setting, default 6).
	MaxDepth int
	// Box decrypts project secrets for request blocks.
	Box *secret.Box
	// Bot is the bot protection (nil = off, e.g. in tests).
	Bot *botcheck.Service
	// UserContent serves apps on their own domain (nil = off).
	UserContent UserContent
	// SingleOrg runs the instance for one organization (ADR-0092);
	// SingleOrgName names it when it is created.
	SingleOrg     bool
	SingleOrgName string
	// Instance license (ADR-0092): trusted store keys, the file from
	// PHOEDOX_LICENSE_FILE ("" = uploaded in the app) and the domain the
	// license must name.
	LicenseKeys   map[string]ed25519.PublicKey
	LicenseFile   string
	LicenseDomain string

	vaults vaultCache
	// RequestPolicy limits which addresses request blocks may reach.
	RequestPolicy requests.Policy
	// OnContentChange is called when a document's content changed outside
	// the live editor (the realtime hub resets live sessions).
	OnContentChange func(ctx context.Context, documentID, by string, ai bool)
	// OnDraftEnd is called when a draft was published, cancelled or its page
	// deleted (reason); live editors leave the edit mode.
	// HashPassword and VerifyPassword are set by the app (internal/auth);
	// publications use them for their passwords.
	HashPassword   func(string) (string, error)
	VerifyPassword func(hash, pw string) bool
	OnDraftEnd     func(ctx context.Context, documentID, reason, by string)
	// Mail sends reminders about forgotten drafts; PublicURL builds links in
	// them, DefaultLocale picks the language for users without one.
	Mail          mail.Sender
	PublicURL     string
	DefaultLocale string
	// Blobs stores file contents; TempDir holds uploads while they are
	// hashed; MaxUpload limits one file (bytes).
	Blobs   blob.Store
	TempDir string
	// BackupDays: how long deleted data can still be found in backups
	// (shown when deleting an account).
	BackupDays int
	// TrashDays: how long deleted pages and projects stay restorable (0 = forever).
	TrashDays int
	// RunTranscriptDays: how long transcripts of finished runs stay (0 = forever, ADR-0104).
	RunTranscriptDays int
	// PaidFeatures maps paid features to the date they become paid
	// (PHOEDOX_PAID_FEATURES, ADR-0061); empty = everything free.
	PaidFeatures map[string]time.Time
	// AI is the model provider of the AI chat (nil = not configured);
	// AIPrice overrides the built-in price of its model (ADR-0066).
	AI      ai.Provider
	AIPrice *ai.Price
	// AIEnvModel is the model of the built-in provider (PHOEDOX_AI_MODEL).
	AIEnvModel string
	// SignupDefault opens self sign-up unless an admin changed it (PHOEDOX_SIGNUP=open).
	SignupDefault bool
	// AgentReleases is the base URL of agent releases (…/download/<tag>/<asset>);
	// AgentReleaseDir caches downloaded binaries.
	AgentReleases   string
	AgentReleaseDir string
	// OSVURL is the vulnerability database (default https://api.osv.dev).
	OSVURL string
	// LookupTXT resolves DNS TXT records (nil = system resolver; tests replace it).
	LookupTXT func(ctx context.Context, name string) ([]string, error)
	// gitAllowFile allows file:// repositories (tests only).
	gitAllowFile bool
	MaxUpload    int64
	// Jobs runs background work (previews, text extraction); nil runs it inline.
	Jobs *jobs.Queue
	// Preview makes preview images and extracts text (external tools optional).
	Preview preview.Tools
	// Scanner checks uploads for malware; nil skips the check.
	Scanner scan.Scanner
	// Plugins configures the plugin runtime (zero = plugins off).
	Plugins PluginConfig

	plugCache pluginCache
	pluginGen atomic.Int64
	schedMu   sync.Mutex
	schedLast map[string]time.Time
	checkMu   sync.Mutex
	vapidMu   sync.Mutex
	boards    boardFeed
	projects  feed[ProjectChange]
	runFeed   feed[RunStreamItem]
	// projectLog lets clients poll for project changes when the stream cannot reach them.
	projectLog projectLog
	appFeed    feed[AppChange]
	releases   releaseCache

	// SyncNotify sends ntfy and web push before notify returns (tests).
	SyncNotify bool
}

// New returns a service with defaults.
func New(db *store.DB) *Service {
	s := &Service{DB: db, MaxDepth: 6, Preview: preview.Tools{MaxPixels: 60_000_000, MaxText: 2 << 20, Size: 480, MaxPages: 20, Timeout: 90 * time.Second}}
	s.OnPayment("ai_credits", s.creditsPaid)
	s.OnPayment("feedback_storage", s.feedbackStoragePaid)
	return s
}

var rank = map[string]int{store.RoleDoc: 0, store.RoleVisitor: 1, store.RoleReader: 2, store.RoleEditor: 3, store.RoleOwner: 4}

// project loads a project and checks that the actor has at least role need.
// need may be store.RoleDoc for functions that also serve people who only
// have single documents shared with them.
func (s *Service) project(ctx context.Context, a Actor, ref, need string) (store.Project, error) {
	p, err := s.DB.ProjectFor(ctx, ref, a.User.ID)
	if err != nil {
		return p, err
	}
	// Narrowed tokens and AI clients are checked before anything else,
	// also for admins.
	if !s.visible(a, p) {
		return p, ErrNotFound
	}
	if a.Via == "mcp" && !s.AIEnabled(ctx) {
		return p, errAIDisabled()
	}
	if a.Via == "mcp" && p.OrgID != "" && !p.OrgAI {
		return p, invalid("validation.org_ai_disabled", map[string]any{"org": p.OrgName}, "%s does not allow AI clients", p.OrgName)
	}
	if s.readOnly(a, p) && rank[need] > rank[store.RoleReader] {
		return p, ErrForbidden
	}
	if a.User.IsAdmin {
		adminRole(&p)
		return p, nil
	}
	if rank[p.Role] < rank[store.RoleVisitor] && s.openToVisitors(ctx, p) {
		p.Role = store.RoleVisitor // public project (ADR-0100)
	}
	if p.Role == "" {
		return p, ErrNotFound
	}
	if rank[p.Role] < rank[need] {
		if p.Role == store.RoleDoc {
			return p, ErrNotFound // only single documents are shared: the rest stays invisible
		}
		return p, ErrForbidden
	}
	return p, nil
}

// adminRole gives system admins owner rights and marks where those rights
// do not come from an own membership.
func adminRole(p *store.Project) {
	p.AdminAccess = rank[p.Role] < rank[store.RoleOwner]
	p.Role = store.RoleOwner
}

func (s *Service) readOnly(a Actor, p store.Project) bool {
	return (a.Scope != nil && a.Scope.ReadOnly) || (a.Via == "mcp" && p.AIWriteMode == AIRead)
}

func maxRole(a, b string) string {
	if a == "" || (b != "" && rank[b] > rank[a]) {
		return b
	}
	return a
}

// docRole is the actor's role for one document: owners see everything;
// restricted documents need a grant; grants can also raise the project role.
func (s *Service) docRole(ctx context.Context, a Actor, p store.Project, doc store.Document) (string, error) {
	if p.Role == store.RoleOwner {
		return store.RoleOwner, nil
	}
	grants, err := s.DB.DocRoles(ctx, p.ID, a.User.ID)
	if err != nil {
		return "", err
	}
	base := p.Role
	if doc.Restricted || base == store.RoleDoc {
		base = ""
	}
	if !doc.Restricted {
		// Folder rules (ADR-0093) refine the project role for the folder's pages.
		rules, err := s.folderRules(ctx, a, p)
		if err != nil {
			return "", err
		}
		if p.Role == store.RoleDoc {
			base = folderRole(rules, doc.Category, "")
		} else {
			base = folderRole(rules, doc.Category, base)
		}
	}
	return maxRole(base, grants[doc.ID]), nil
}

// docAccess loads a document and checks the actor's role for it.
func (s *Service) docAccess(ctx context.Context, a Actor, ref, docRef, need string) (store.Project, store.Document, error) {
	p, err := s.project(ctx, a, ref, store.RoleDoc)
	if err != nil {
		return p, store.Document{}, err
	}
	doc, err := s.findDoc(ctx, p.ID, docRef)
	if err != nil {
		return p, doc, err
	}
	role, err := s.docRole(ctx, a, p, doc)
	if err != nil {
		return p, doc, err
	}
	if role == "" {
		return p, store.Document{}, ErrNotFound
	}
	if rank[role] < rank[need] || (s.readOnly(a, p) && rank[need] > rank[store.RoleReader]) {
		return p, doc, ErrForbidden
	}
	p.Role = role
	return p, doc, nil
}

// docFilter tells which documents of a project the actor may see.
func (s *Service) docFilter(ctx context.Context, a Actor, p store.Project) (func(id string, restricted bool) bool, error) {
	if p.Role == store.RoleOwner {
		return func(string, bool) bool { return true }, nil
	}
	grants, err := s.DB.DocRoles(ctx, p.ID, a.User.ID)
	if err != nil {
		return nil, err
	}
	rules, err := s.folderRules(ctx, a, p)
	if err != nil {
		return nil, err
	}
	var cats map[string]string
	if len(rules) > 0 {
		if cats, err = s.DB.DocCategories(ctx, p.ID); err != nil {
			return nil, err
		}
	}
	return func(id string, restricted bool) bool {
		if grants[id] != "" {
			return true
		}
		if restricted {
			return false
		}
		base := ""
		if p.Role != store.RoleDoc {
			base = p.Role
		}
		if len(rules) > 0 {
			base = folderRole(rules, cats[id], base)
		}
		return base != ""
	}, nil
}

func newID() string { return string(graph.NewID()) }

// eventProject finds the project of an event: from its subject or a
// "project" field of the payload.
func (s *Service) eventProject(ctx context.Context, subject string, payload any) string {
	if p := s.DB.ProjectOfSubject(ctx, subject); p != "" {
		return p
	}
	var ref string
	switch v := payload.(type) {
	case map[string]any:
		ref, _ = v["project"].(string)
	case map[string]string:
		ref = v["project"]
	}
	if ref != "" {
		return s.DB.ProjectOfSubject(ctx, ref)
	}
	return ""
}

func (s *Service) event(ctx context.Context, a Actor, kind, subject string, payload any) {
	project := s.eventProject(ctx, subject, payload)
	actor := a.String()
	// Work through a service provider is logged as such (ADR-0073).
	if project != "" && a.User.ID != "" {
		if via := s.DB.ProviderVia(ctx, project, a.User.ID); via != "" {
			actor += "~provider:" + via
		}
	}
	_ = s.DB.AddProjectEvent(ctx, actor, kind, subject, project, payload)
	s.projectChanged(a, project, kind, subject)
	s.emitWebhooks(ctx, a, kind, subject, payload)
	s.emitPluginEvents(ctx, a, kind, subject, payload)
	s.checkInstructions(ctx, a, kind, subject, project)
}
