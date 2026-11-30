package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
	"github.com/phoedox/phoedox/resources"
)

// Hand-off to Git (ADR-0094, stage 4 "in the customer's CI"): Phoedox
// writes an implementation package for an entry (usually a process of the
// BPMN plugin) to a branch of a connected repository, together with the
// binding instructions as AGENTS.md and CLAUDE.md, and opens an issue for
// the coding agent of the customer's CI (Claude Code action, Copilot coding
// agent, Gitea Actions …). The pull request that follows is found by its
// branch or by the issue it names and is linked to the hand-off's card.
// The code never passes through Phoedox.

// Kinds and relations of the BPMN and requirements plugins the package
// reads; other entries are handed off with their direct relations only.
const (
	relStepOf        = "step_of"
	relFlowsTo       = "flows_to"
	relPerformedBy   = "performed_by"
	relUsesSystem    = "uses_system"
	relSatisfies     = "satisfies"
	relRequirementOf = "requirement_of"
	kindRequirement  = "requirement"

	// HandoffDir is the folder of the packages in the repository.
	HandoffDir = "docs/phoedox"

	managedBegin = "<!-- phoedox:begin -->"
	managedEnd   = "<!-- phoedox:end -->"
)

// Hand-off modes of a project.
const (
	HandoffCI      = "ci"
	HandoffPhoedox = "phoedox"
	HandoffBoth    = "both"
)

// HandoffFile is a file the hand-off writes to the repository.
type HandoffFile struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// HandoffPackage is what a hand-off writes: the package page, the binding
// instructions and the issue.
type HandoffPackage struct {
	Entity       string        `json:"entity"`
	Title        string        `json:"title"`
	Branch       string        `json:"branch"`
	Base         string        `json:"base,omitempty"`
	Path         string        `json:"path"`
	Markdown     string        `json:"markdown"`
	IssueTitle   string        `json:"issueTitle"`
	IssueBody    string        `json:"issueBody"`
	Files        []HandoffFile `json:"files"`
	Steps        int           `json:"steps"`
	Requirements int           `json:"requirements"`
	Screens      int           `json:"screens"`
	Binding      int           `json:"binding"`
	Approved     int           `json:"approved"` // prototypes approved in their current version
	Hash         string        `json:"hash"`
}

// HandoffInput starts a hand-off of an entry.
type HandoffInput struct {
	Entity string `json:"entity"`
	Repo   string `json:"repo,omitempty"` // id or owner/name; default from the settings
	Title  string `json:"title,omitempty"`
	Notes  string `json:"notes,omitempty"`
	Base   string `json:"base,omitempty"`
	DryRun bool   `json:"dryRun,omitempty"`
	// Mode: ci (an issue for the customer's CI) or phoedox (Phoedox runs the
	// coding agent on a runner); default from the project's settings.
	Mode string `json:"mode,omitempty"`
	// Model of the coding agent ("provider/model" of the project's models);
	// default the project's default model (mode phoedox).
	Model string `json:"model,omitempty"`
}

// HandoffResult is a hand-off (or, for a dry run, only its package) and
// the earlier hand-offs of the entry.
type HandoffResult struct {
	Package HandoffPackage  `json:"package"`
	Handoff *store.Handoff  `json:"handoff,omitempty"`
	Updated bool            `json:"updated,omitempty"`
	Earlier []store.Handoff `json:"earlier"`
	// Run is the run of the coding agent (mode phoedox).
	Run *store.Run `json:"run,omitempty"`
	// Suggestion: an AI client's request to start, waiting for a person.
	Suggestion *store.Suggestion `json:"suggestion,omitempty"`
	Settings   HandoffSettingsV  `json:"settings"`
}

// HandoffSettingsV are the settings as clients see them.
type HandoffSettingsV struct {
	store.HandoffSettings
	Repos []store.CodeRepo `json:"repos"`
	// RunBudget is the budget a run gets (the project's, else the
	// organization's, else the instance's); InheritedBudget what it would
	// be without the project's own.
	RunBudget       int `json:"runBudget"`
	InheritedBudget int `json:"inheritedBudget"`
	// Models are the project's AI models for runs (default first).
	Models       []ChatModel `json:"models,omitempty"`
	DefaultModel string      `json:"defaultModel,omitempty"`
}

// HandoffSettingsInput changes a project's hand-off settings.
type HandoffSettingsInput struct {
	Mode      string   `json:"mode"`
	RepoID    string   `json:"repoId"`
	Base      string   `json:"base"`
	Labels    []string `json:"labels"`
	Assignees []string `json:"assignees"`
	Mention   string   `json:"mention"`
	Board     string   `json:"board"`
	Column    string   `json:"column"`
	// Limits of each run through Phoedox; 0 keeps the current value.
	// RunBudgetCents: nil keeps the current value, 0 inherits the default.
	RunBudgetCents *int `json:"runBudgetCents,omitempty"`
	// AIStart: off, suggest, direct or auto; "" keeps the current value.
	AIStart     string `json:"aiStart,omitempty"`
	RunMaxSteps int    `json:"runMaxSteps,omitempty"`
}

// HandoffSettings returns a project's hand-off settings (editors).
func (s *Service) HandoffSettings(ctx context.Context, a Actor, ref string) (HandoffSettingsV, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return HandoffSettingsV{}, err
	}
	return s.handoffSettings(ctx, p)
}

func (s *Service) handoffSettings(ctx context.Context, p store.Project) (HandoffSettingsV, error) {
	st, err := s.DB.GetHandoffSettings(ctx, p.ID)
	if err != nil {
		return HandoffSettingsV{}, err
	}
	repos, err := s.DB.CodeRepos(ctx, p.ID)
	if err != nil {
		return HandoffSettingsV{}, err
	}
	out := HandoffSettingsV{HandoffSettings: st, Repos: repos, RunBudget: s.runBudget(ctx, p, st.RunBudgetCents), InheritedBudget: s.runBudget(ctx, p, 0)}
	out.Models = s.projectModels(ctx, p)
	out.DefaultModel = s.defaultModel(ctx, p, out.Models)
	return out, nil
}

var loginRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.\[\]-]{0,62}$`)

// SaveHandoffSettings changes them (owners, not AI clients).
func (s *Service) SaveHandoffSettings(ctx context.Context, a Actor, ref string, in HandoffSettingsInput) (HandoffSettingsV, error) {
	if a.Via == "mcp" || a.Plugin != "" {
		return HandoffSettingsV{}, ErrForbidden
	}
	p, err := s.project(ctx, a, ref, store.RoleOwner)
	if err != nil {
		return HandoffSettingsV{}, err
	}
	switch in.Mode {
	case HandoffCI, HandoffPhoedox, HandoffBoth:
	case "":
		in.Mode = HandoffCI
	default:
		return HandoffSettingsV{}, invalid("validation.handoff_mode", nil, "mode must be ci, phoedox or both")
	}
	cur, err := s.DB.GetHandoffSettings(ctx, p.ID)
	if err != nil {
		return HandoffSettingsV{}, err
	}
	st := store.HandoffSettings{ProjectID: p.ID, Mode: in.Mode, Base: strings.TrimSpace(in.Base), Mention: strings.TrimSpace(in.Mention), Column: strings.TrimSpace(in.Column),
		RunBudgetCents: cur.RunBudgetCents, RunMaxSteps: cur.RunMaxSteps, AIStart: cur.AIStart}
	if in.RunBudgetCents != nil {
		if err := checkBudget(*in.RunBudgetCents); err != nil {
			return HandoffSettingsV{}, err
		}
		st.RunBudgetCents = *in.RunBudgetCents
	}
	switch in.AIStart {
	case "":
	case AIStartOff, AIStartSuggest, AIStartDirect, AIStartAuto:
		st.AIStart = in.AIStart
	default:
		return HandoffSettingsV{}, invalid("validation.handoff_ai_start", nil, "aiStart must be off, suggest, direct or auto")
	}
	if st.AIStart == "" {
		st.AIStart = AIStartOff
	}
	if in.RunMaxSteps != 0 {
		if in.RunMaxSteps < 5 || in.RunMaxSteps > 500 {
			return HandoffSettingsV{}, invalid("validation.run_steps", nil, "the steps per run must be between 5 and 500")
		}
		st.RunMaxSteps = in.RunMaxSteps
	}
	if in.RepoID != "" {
		r, err := s.findRepo(ctx, p, in.RepoID)
		if err != nil {
			return HandoffSettingsV{}, err
		}
		st.RepoID = r.ID
	}
	if st.Base != "" && !validBranch(st.Base) {
		return HandoffSettingsV{}, invalid("validation.handoff_branch", map[string]any{"branch": st.Base}, "%q is not a branch name", st.Base)
	}
	if len([]rune(st.Mention)) > 200 {
		return HandoffSettingsV{}, invalid("validation.too_long", map[string]any{"field": "mention", "max": 200}, "the mention is longer than 200 characters")
	}
	for _, l := range in.Labels {
		if l = strings.TrimSpace(l); l != "" && !strings.Contains(l, ",") && len(st.Labels) < 10 {
			st.Labels = append(st.Labels, l)
		}
	}
	for _, l := range in.Assignees {
		if l = strings.TrimPrefix(strings.TrimSpace(l), "@"); l == "" {
			continue
		}
		if !loginRe.MatchString(l) {
			return HandoffSettingsV{}, invalid("validation.handoff_assignee", map[string]any{"name": l}, "%q is not a user name", l)
		}
		if len(st.Assignees) < 10 {
			st.Assignees = append(st.Assignees, l)
		}
	}
	if in.Board != "" {
		_, doc, err := s.boardAccess(ctx, a, p.Slug, in.Board, store.RoleEditor)
		if err != nil {
			return HandoffSettingsV{}, err
		}
		st.BoardID = doc.ID
		if st.Column != "" {
			if _, ok := boardOf(doc).column(st.Column); !ok {
				return HandoffSettingsV{}, invalid("validation.board_column_unknown", map[string]any{"column": st.Column}, "unknown column %q", st.Column)
			}
		}
	} else {
		st.Column = ""
	}
	if err := s.DB.SaveHandoffSettings(ctx, st); err != nil {
		return HandoffSettingsV{}, err
	}
	s.event(ctx, a, "handoff.settings", p.ID, map[string]any{"mode": st.Mode, "repo": st.RepoID, "labels": st.Labels, "assignees": st.Assignees, "board": st.BoardID,
		"runBudgetCents": st.RunBudgetCents, "runMaxSteps": st.RunMaxSteps, "aiStart": st.AIStart})
	return s.handoffSettings(ctx, p)
}

var branchRe = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,100}$`)

func validBranch(b string) bool {
	return branchRe.MatchString(b) && !strings.Contains(b, "..") && !strings.HasPrefix(b, "/") && !strings.HasSuffix(b, "/") && !strings.HasSuffix(b, ".lock")
}

// Handoffs lists the hand-offs of a project or of one entry (readers).
func (s *Service) Handoffs(ctx context.Context, a Actor, ref, entRef string) ([]store.Handoff, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return nil, err
	}
	id := ""
	if entRef != "" {
		e, err := s.DB.GetEntity(ctx, p.ID, entRef)
		if err != nil {
			return nil, err
		}
		id = e.ID
	}
	return s.DB.Handoffs(ctx, p.ID, id)
}

// --- the package -------------------------------------------------------------

func jsonAttr(attrs store.JSON, key string) string {
	var m map[string]any
	if json.Unmarshal(attrs, &m) != nil {
		return ""
	}
	switch v := m[key].(type) {
	case string:
		return v
	case float64:
		return strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%f", v), "0"), ".")
	}
	return ""
}

func jsonAttrNum(attrs store.JSON, key string) float64 {
	var m map[string]any
	if json.Unmarshal(attrs, &m) != nil {
		return 0
	}
	if v, ok := m[key].(float64); ok {
		return v
	}
	return 0
}

// cell makes text safe for a Markdown table cell.
func cell(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	return strings.ReplaceAll(s, "|", "\\|")
}

// fillSections replaces {name} with values and keeps a block
// {{#name}}…{{/name}} only when the value is not empty.
func fillSections(tpl string, vars map[string]string) string {
	for k, v := range vars {
		open, end := "{{#"+k+"}}", "{{/"+k+"}}"
		for {
			i := strings.Index(tpl, open)
			if i < 0 {
				break
			}
			j := strings.Index(tpl[i:], end)
			if j < 0 {
				break
			}
			j += i
			if strings.TrimSpace(v) == "" {
				tpl = tpl[:i] + tpl[j+len(end):]
			} else {
				tpl = tpl[:i] + tpl[i+len(open):j] + tpl[j+len(end):]
			}
		}
	}
	pairs := make([]string, 0, 2*len(vars))
	for k, v := range vars {
		pairs = append(pairs, "{"+k+"}", v)
	}
	out := strings.NewReplacer(pairs...).Replace(tpl)
	// Collapse the blank lines that removed blocks leave behind.
	for strings.Contains(out, "\n\n\n") {
		out = strings.ReplaceAll(out, "\n\n\n", "\n\n")
	}
	return strings.TrimSpace(out) + "\n"
}

// mergeManaged puts Phoedox's section into a file people may have written
// themselves: it replaces the section between the markers, or adds it.
func mergeManaged(existing, section string) string {
	block := managedBegin + "\n" + strings.TrimSpace(section) + "\n" + managedEnd + "\n"
	if strings.TrimSpace(existing) == "" {
		return block
	}
	if i := strings.Index(existing, managedBegin); i >= 0 {
		if j := strings.Index(existing[i:], managedEnd); j >= 0 {
			rest := strings.TrimPrefix(existing[i+j+len(managedEnd):], "\n")
			return existing[:i] + block + rest
		}
	}
	return strings.TrimRight(existing, "\n") + "\n\n" + block
}

// handoffPackage builds the package of an entry.
func (s *Service) handoffPackage(ctx context.Context, p store.Project, e store.Entity, title, notes, base string) (HandoffPackage, error) {
	if title = strings.TrimSpace(title); title == "" {
		title = e.Name
	}
	pkg := HandoffPackage{Entity: e.Slug, Title: title, Branch: "phoedox/" + e.Slug, Base: base, Path: HandoffDir + "/" + e.Slug + ".md"}
	pd, err := s.loadProcess(ctx, p, e)
	if err != nil {
		return pkg, err
	}
	protos, err := s.prototypes(ctx, p, pd)
	if err != nil {
		return pkg, err
	}
	var stepRows []string
	for i, st := range pd.steps {
		var next []string
		for _, n := range st.Next {
			if n.Label != "" {
				next = append(next, n.Name+" ("+n.Label+")")
			} else {
				next = append(next, n.Name)
			}
		}
		var screens []string
		for _, sc := range st.Screens {
			screens = append(screens, sc.Screen)
		}
		stepRows = append(stepRows, fmt.Sprintf("| %d | %s | %s | %s | %s | %s | %s |", i+1, cell(st.Name), cell(strings.ReplaceAll(st.Type, "_", " ")),
			cell(strings.Join(st.Roles, ", ")), cell(strings.Join(st.Systems, ", ")), cell(strings.Join(next, "; ")), cell(strings.Join(screens, ", "))))
	}
	var criteria []string
	for _, r := range pd.reqs {
		line := "- [ ] "
		if r.Number != "" {
			line += "**" + r.Number + "** "
		}
		line += r.Text
		var meta []string
		for _, m := range []string{r.Level, r.Regulation} {
			if m != "" {
				meta = append(meta, m)
			}
		}
		if len(r.Steps) > 0 {
			meta = append(meta, "→ "+strings.Join(r.Steps, ", "))
		}
		if len(meta) > 0 {
			line += " _(" + strings.Join(meta, "; ") + ")_"
		}
		criteria = append(criteria, line)
	}
	// Screens: prototypes with their approval, apps as links.
	approval := resources.Prompt("handoff-approval")
	var screens, pages []string
	for _, pr := range protos {
		state := fillSections(sectionOf(approval, pr.Approval.Status), map[string]string{"version": fmt.Sprint(pr.Approval.Version), "decision": pr.Approval.Decision})
		screens = append(screens, fmt.Sprintf("- [%s](%s) – %d screens, %s", pr.Title, pr.URL, pr.Screens, strings.TrimSpace(state)))
		if pr.Approval.Status == "approved" {
			pkg.Approved++
		}
	}
	for _, d := range pd.screens {
		if d.Type == store.DocApp {
			screens = append(screens, fmt.Sprintf("- [%s](%s)", d.Title, s.absLink("/p/"+p.Slug+"/d/"+d.Slug)))
		}
	}
	for _, d := range pd.pages {
		pages = append(pages, fmt.Sprintf("- [%s](%s)", d.Title, s.absLink("/p/"+p.Slug+"/d/"+d.Slug)))
	}
	in, err := s.bindingInstructions(ctx, p)
	if err != nil {
		return pkg, err
	}
	pkg.Steps, pkg.Requirements, pkg.Screens, pkg.Binding = len(pd.steps), len(pd.reqs), len(screens), len(in.Pages)
	baseName := base
	if baseName == "" {
		baseName = "main"
	}
	url := s.absLink("/p/" + p.Slug + "/e/" + e.Slug)
	pkg.Markdown = fillSections(resources.Prompt("handoff-package"), map[string]string{
		"title": title, "project": p.Name, "url": url, "goal": strings.TrimSpace(jsonAttr(e.Attrs, "description")), "notes": strings.TrimSpace(notes),
		"steps": strings.Join(stepRows, "\n"), "criteria": strings.Join(criteria, "\n"), "screens": strings.Join(screens, "\n"),
		"related": strings.Join(pd.related, "\n"), "pages": strings.Join(pages, "\n"), "base": baseName,
	})
	pkg.Files = []HandoffFile{
		{Path: pkg.Path, Content: pkg.Markdown},
		{Path: "AGENTS.md", Content: s.agentsFile(p, in)},
		{Path: "CLAUDE.md", Content: resources.Prompt("handoff-claude")},
	}
	sum := sha256.New()
	for _, f := range pkg.Files {
		sum.Write([]byte(f.Path + "\x00" + f.Content + "\x00"))
	}
	pkg.Hash = hex.EncodeToString(sum.Sum(nil))[:16]
	pkg.IssueTitle = title
	pkg.IssueBody = s.handoffIssue(p, pkg, url, strings.Join(criteria, "\n"), "", nil)
	return pkg, nil
}

// sectionOf returns the text under "## name" of a template.
func sectionOf(tpl, name string) string {
	_, rest, ok := strings.Cut(tpl, "## "+name+"\n")
	if !ok {
		return ""
	}
	body, _, _ := strings.Cut(rest, "\n## ")
	return strings.TrimSpace(body)
}

// handoffIssue writes the issue's text.
func (s *Service) handoffIssue(p store.Project, pkg HandoffPackage, url, criteria, mention string, r *store.CodeRepo) string {
	base := pkg.Base
	if base == "" {
		base = "main"
	}
	pkgURL, agentsURL := pkg.Path, "AGENTS.md"
	if r != nil {
		pkgURL, agentsURL = fileURL(*r, pkg.Branch, pkg.Path), fileURL(*r, pkg.Branch, "AGENTS.md")
	}
	return fillSections(resources.Prompt("handoff-issue"), map[string]string{
		"title": pkg.Title, "project": p.Name, "package": pkg.Path, "package_url": pkgURL, "branch": pkg.Branch, "agents_url": agentsURL,
		"url": url, "criteria": criteria, "base": base, "mention": mention,
	})
}

// fileURL is the web address of a file on a branch.
func fileURL(r store.CodeRepo, branch, path string) string {
	web := strings.TrimRight(r.WebURL, "/")
	if r.Provider == "github" {
		return web + "/blob/" + branch + "/" + path
	}
	return web + "/src/branch/" + branch + "/" + path
}

// --- the hand-off ------------------------------------------------------------

// CreateHandoff hands an entry off to the customer's CI: branch with the
// package, AGENTS.md and CLAUDE.md, an issue for the coding agent and a card.
// A dry run returns the package only; AI clients and plugins may only do
// dry runs, people start the hand-off.
func (s *Service) CreateHandoff(ctx context.Context, a Actor, ref string, in HandoffInput) (HandoffResult, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return HandoffResult{}, err
	}
	if !in.DryRun && a.Plugin != "" {
		return HandoffResult{}, invalid("validation.handoff_people", nil, "plugins only prepare a hand-off (dry run); a person starts it in Phoedox")
	}
	if !in.DryRun && a.Via == "mcp" {
		// AI clients start hand-offs only where the project allows it.
		st, err := s.DB.GetHandoffSettings(ctx, p.ID)
		if err != nil {
			return HandoffResult{}, err
		}
		switch s.aiMayStart(ctx, a, p, st.AIStart) {
		case AIStartDirect:
		case AIStartSuggest:
			in2 := in
			sug, _, err := s.forceSuggest(ctx, a, p, "handoff.create", "Hand-off „"+in.Entity+"“", opPayload{Project: p.ID, Handoff: &in2})
			return HandoffResult{Suggestion: sug}, err
		default:
			return HandoffResult{}, invalid("validation.handoff_people", nil, "AI clients only prepare a hand-off (dry run); a person starts it in Phoedox")
		}
	}
	e, err := s.DB.GetEntity(ctx, p.ID, strings.TrimSpace(in.Entity))
	if err != nil {
		return HandoffResult{}, err
	}
	sv, err := s.handoffSettings(ctx, p)
	if err != nil {
		return HandoffResult{}, err
	}
	res := HandoffResult{Settings: sv}
	if res.Earlier, err = s.DB.Handoffs(ctx, p.ID, e.ID); err != nil {
		return res, err
	}
	mode := in.Mode
	if mode == "" {
		mode = map[bool]string{true: HandoffPhoedox, false: HandoffCI}[sv.Mode == HandoffPhoedox]
	}
	switch {
	case mode != HandoffCI && mode != HandoffPhoedox:
		return res, invalid("validation.handoff_mode", nil, "mode must be ci or phoedox")
	case mode == HandoffCI && sv.Mode == HandoffPhoedox && !in.DryRun:
		return res, invalid("validation.handoff_mode_ci", nil, "this project hands off through Phoedox, not to the customer's CI")
	case mode == HandoffPhoedox && sv.Mode == HandoffCI && !in.DryRun:
		return res, invalid("validation.handoff_mode_phoedox", nil, "this project hands off to the customer's CI; an owner can allow hand-offs through Phoedox")
	}
	var repo *store.CodeRepo
	repoRef := in.Repo
	if repoRef == "" {
		repoRef = sv.RepoID
	}
	if repoRef == "" && len(sv.Repos) == 1 {
		repoRef = sv.Repos[0].ID
	}
	if repoRef != "" {
		r, err := s.findRepo(ctx, p, repoRef)
		if err != nil {
			return res, err
		}
		repo = &r
	}
	base := strings.TrimSpace(in.Base)
	if base == "" {
		base = sv.Base
	}
	if base != "" && !validBranch(base) {
		return res, invalid("validation.handoff_branch", map[string]any{"branch": base}, "%q is not a branch name", base)
	}
	if !in.DryRun {
		if repo == nil {
			return res, invalid("validation.handoff_repo", nil, "connect a repository under Project settings → Code first")
		}
		if repo.TokenVar == "" {
			return res, invalid("validation.handoff_token", map[string]any{"repo": repo.Owner + "/" + repo.Name}, "the repository needs a token with write access")
		}
		if mode == HandoffPhoedox {
			// Check before anything is written: a runner and AI must be there.
			if _, err := s.onlineRunner(ctx, p.ID); err != nil {
				return res, err
			}
			if _, _, err := s.bgModel(ctx, p); err != nil {
				return res, invalid("validation.plugin_ai_unavailable", nil, "the project has no AI for background jobs (instance AI, organization setting or monthly budget)")
			}
		}
	}
	var f forge
	if repo != nil && !in.DryRun {
		if f, err = s.forge(ctx, *repo); err != nil {
			return res, err
		}
		if base == "" {
			if base, err = f.defaultBranch(ctx); err != nil {
				return res, invalid("validation.code_repo_unreachable", map[string]any{"error": err.Error()}, "the repository does not answer: %v", err)
			}
		}
	}
	pkg, err := s.handoffPackage(ctx, p, e, in.Title, in.Notes, base)
	if err != nil {
		return res, err
	}
	url := s.absLink("/p/" + p.Slug + "/e/" + e.Slug)
	criteria := criteriaOf(pkg.Markdown)
	pkg.IssueBody = s.handoffIssue(p, pkg, url, criteria, sv.Mention, repo)
	res.Package = pkg
	if in.DryRun {
		return res, nil
	}
	// An open hand-off of the same entry to the same repository is updated.
	var h store.Handoff
	for _, x := range res.Earlier {
		if x.RepoID == repo.ID && (x.Status == "open" || x.Status == "pr") && x.Mode == mode {
			h = x
			break
		}
	}
	if h.Branch != "" {
		pkg.Branch = h.Branch
	}
	if _, err := f.createBranch(ctx, pkg.Branch, base); err != nil {
		return res, invalid("validation.handoff_failed", map[string]any{"error": err.Error()}, "creating the branch failed: %v", err)
	}
	msg := "docs(phoedox): implementation package for " + pkg.Title
	for _, file := range pkg.Files {
		content := file.Content
		if file.Path == "AGENTS.md" || file.Path == "CLAUDE.md" {
			old, _, _, err := f.readFile(ctx, file.Path, pkg.Branch)
			if err != nil {
				return res, invalid("validation.handoff_failed", map[string]any{"error": err.Error()}, "reading %s failed: %v", file.Path, err)
			}
			if file.Path == "CLAUDE.md" && strings.Contains(old, "@AGENTS.md") && !strings.Contains(old, managedBegin) {
				continue // already points to AGENTS.md
			}
			content = mergeManaged(old, content)
		}
		if _, err := f.writeFile(ctx, file.Path, pkg.Branch, content, msg); err != nil {
			return res, invalid("validation.handoff_failed", map[string]any{"error": err.Error()}, "writing %s failed: %v", file.Path, err)
		}
	}
	if h.ID != "" {
		// Second hand-off: same branch and issue, a comment says what changed.
		res.Updated = true
		if h.IssueNumber > 0 && h.PackageHash != pkg.Hash {
			note := fillSections(resources.Prompt("handoff-updated"), map[string]string{"package": pkg.Path, "package_url": fileURL(*repo, pkg.Branch, pkg.Path), "branch": pkg.Branch})
			if err := f.comment(ctx, h.IssueNumber, note); err != nil {
				slog.Warn("hand-off comment", "repo", h.Repo, "issue", h.IssueNumber, "err", err)
			}
		}
		h.Title, h.PackageHash, h.Error = pkg.Title, pkg.Hash, ""
	} else {
		h = store.Handoff{ID: newID(), ProjectID: p.ID, EntityID: e.ID, EntityName: e.Name, RepoID: repo.ID, Repo: repo.Owner + "/" + repo.Name,
			Mode: mode, Title: pkg.Title, Branch: pkg.Branch, Base: base, Status: "open", PackageHash: pkg.Hash, CreatedBy: a.User.ID}
		link := fmt.Sprintf("[%s](%s) · @%s", pkg.Path, fileURL(*repo, pkg.Branch, pkg.Path), e.Slug)
		if mode == HandoffCI {
			iss, err := f.createIssue(ctx, pkg.IssueTitle, pkg.IssueBody, sv.Labels, sv.Assignees)
			if err != nil {
				return res, invalid("validation.handoff_failed", map[string]any{"error": err.Error()}, "opening the issue failed: %v", err)
			}
			h.IssueNumber, h.IssueURL = iss.Number, iss.HTMLURL
			link = fmt.Sprintf("[%s#%d](%s) · ", h.Repo, iss.Number, iss.HTMLURL) + link
		}
		if sv.BoardID != "" {
			t, err := s.CreateTask(ctx, a, p.Slug, sv.BoardID, TaskInput{Title: pkg.Title, Column: sv.Column, Labels: []string{"hand-off"}, Description: link})
			if err != nil {
				h.Error = "card: " + err.Error()
			} else {
				h.TaskID = t.ID
			}
		}
	}
	if err := s.DB.SaveHandoff(ctx, h); err != nil {
		return res, err
	}
	s.event(ctx, a, "handoff.create", p.ID, map[string]any{"entity": e.Slug, "repo": h.Repo, "branch": h.Branch, "issue": h.IssueNumber, "updated": res.Updated, "hash": pkg.Hash})
	saved, err := s.DB.GetHandoff(ctx, p.ID, h.ID)
	if err != nil {
		return res, err
	}
	res.Handoff = &saved
	if mode == HandoffPhoedox {
		run, err := s.startRun(ctx, a, p, saved, sv, pkg, in.Notes, in.Model)
		if err != nil {
			return res, err
		}
		res.Run = &run
	}
	return res, nil
}

// criteriaOf takes the acceptance criteria (checklist lines) of a package.
func criteriaOf(md string) string {
	var out []string
	for _, l := range strings.Split(md, "\n") {
		if strings.HasPrefix(l, "- [ ] ") {
			out = append(out, l)
		}
	}
	return strings.Join(out, "\n")
}

// checkHandoffs looks for the pull requests of open hand-offs and follows
// them until they are merged or closed (every five minutes and on webhooks).
func (s *Service) checkHandoffs(ctx context.Context, r store.CodeRepo) {
	list, err := s.DB.OpenHandoffs(ctx, r.ID)
	if err != nil || len(list) == 0 {
		return
	}
	f, err := s.forge(ctx, r)
	if err != nil {
		return
	}
	var pulls []forgeIssue
	listed := false
	for _, h := range list {
		before := h
		if h.PRNumber == 0 {
			if !listed {
				listed = true
				q := "/pulls?state=all&per_page=50&sort=created&direction=desc"
				if r.Provider != "github" {
					q = "/pulls?state=all&limit=50&sort=newest"
				}
				if err := f.call(ctx, http.MethodGet, f.repoPath(q), nil, &pulls); err != nil {
					slog.Warn("hand-off pull requests", "repo", r.Owner+"/"+r.Name, "err", err)
					return
				}
			}
			for _, pr := range pulls {
				if matchesHandoff(pr, h.Branch, h.IssueNumber) {
					h.PRNumber, h.PRURL, h.Status = pr.Number, pr.HTMLURL, "pr"
					if pr.State == "closed" {
						h.Status = map[bool]string{true: "merged", false: "closed"}[pr.merged()]
					}
					s.linkHandoffPR(ctx, r, h, pr)
					break
				}
			}
		} else {
			var pr forgeIssue
			if err := f.call(ctx, http.MethodGet, f.repoPath(fmt.Sprintf("/pulls/%d", h.PRNumber)), nil, &pr); err == nil && pr.State == "closed" {
				h.Status = map[bool]string{true: "merged", false: "closed"}[pr.merged()]
			}
		}
		if h.Status == "open" && h.IssueNumber > 0 {
			// The issue closed without a pull request: the hand-off ends.
			if iss, err := f.issue(ctx, h.IssueNumber); err == nil && iss.State == "closed" {
				h.Status = "closed"
			}
		}
		if h != before {
			if err := s.DB.SaveHandoff(ctx, h); err != nil {
				slog.Warn("hand-off save", "id", h.ID, "err", err)
			}
		}
	}
}

// linkHandoffPR links the pull request to the hand-off's card.
func (s *Service) linkHandoffPR(ctx context.Context, r store.CodeRepo, h store.Handoff, pr forgeIssue) {
	if h.TaskID == "" {
		return
	}
	_, err := s.DB.AddTaskCodeLink(ctx, h.ProjectID, store.TaskCodeLink{ID: newID(), TaskID: h.TaskID, RepoID: r.ID, Kind: "pull",
		Ref: fmt.Sprint(pr.Number), Title: pr.Title, URL: pr.HTMLURL, Auto: true, CreatedBy: "handoff"})
	if err != nil && !errors.Is(err, store.ErrConflict) {
		slog.Warn("hand-off code link", "task", h.TaskID, "err", err)
	}
}
