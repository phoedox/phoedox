package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/phoedox/phoedox/internal/ai"
	"github.com/phoedox/phoedox/internal/store"
	"github.com/phoedox/phoedox/resources"
)

// Hand-off through Phoedox (ADR-0094, stage 6): the coding agent's loop runs
// here with the project's AI (background budget, ADR-0077) and a budget and
// step limit per run. Its file and command tools run on a runner the
// customer starts (cmd/phoedox-runner): it connects outbound, gets the
// branch's source from Phoedox (the repository token stays here), works in
// a throw-away folder and sends back the changed files. Phoedox commits them
// to the hand-off branch and opens the pull request; people review it.

// RunnerOp is work for a runner.
type RunnerOp struct {
	ID   string `json:"id"`
	Run  string `json:"run"`
	Kind string `json:"kind"` // checkout | tool | collect | cleanup
	// Tool and Input for kind tool.
	Tool  string          `json:"tool,omitempty"`
	Input json.RawMessage `json:"input,omitempty"`
	// Source is the API path of the source archive (kind checkout).
	Source string `json:"source,omitempty"`
}

// RunnerResult is a runner's answer to an op.
type RunnerResult struct {
	OK      bool         `json:"ok"`
	Output  string       `json:"output,omitempty"`
	Changes []FileChange `json:"changes,omitempty"` // kind collect
}

// RunnerHello is what a runner says about itself when it asks for work.
type RunnerHello struct {
	Version  string `json:"version"`
	Hostname string `json:"hostname"`
	Commands bool   `json:"commands"`
}

// Limits of a run.
const (
	runnerOnline   = 75 * time.Second // a runner asks every 25 s at most
	runnerOpWait   = 3 * time.Minute
	runnerCheckout = 10 * time.Minute
	maxRunArchive  = 200 << 20
	maxRunChanges  = 20 << 20
	runTurnTokens  = 8000
	maxRunLog      = 400
)

// runnerHub hands ops to runners waiting for work and results back to the
// run that waits for them (in memory: one Phoedox process runs the loops).
type runnerHub struct {
	mu      sync.Mutex
	queues  map[string]chan RunnerOp
	waits   map[string]chan RunnerResult
	owner   map[string]string // op id -> runner id
	cancels map[string]context.CancelFunc
}

func (s *Service) hub() *runnerHub {
	s.runnerOnce.Do(func() {
		s.runners = &runnerHub{queues: map[string]chan RunnerOp{}, waits: map[string]chan RunnerResult{}, owner: map[string]string{}, cancels: map[string]context.CancelFunc{}}
	})
	return s.runners
}

func (h *runnerHub) queue(runner string) chan RunnerOp {
	h.mu.Lock()
	defer h.mu.Unlock()
	q := h.queues[runner]
	if q == nil {
		q = make(chan RunnerOp, 16)
		h.queues[runner] = q
	}
	return q
}

// call sends an op to a runner and waits for its result.
func (s *Service) runnerCall(ctx context.Context, runner string, op RunnerOp, wait time.Duration) (RunnerResult, error) {
	h := s.hub()
	op.ID = newID()
	ch := make(chan RunnerResult, 1)
	h.mu.Lock()
	h.waits[op.ID], h.owner[op.ID] = ch, runner
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.waits, op.ID)
		delete(h.owner, op.ID)
		h.mu.Unlock()
	}()
	select {
	case h.queue(runner) <- op:
	case <-ctx.Done():
		return RunnerResult{}, ctx.Err()
	}
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case r := <-ch:
		return r, nil
	case <-t.C:
		return RunnerResult{}, errors.New("the runner did not answer in time")
	case <-ctx.Done():
		return RunnerResult{}, ctx.Err()
	}
}

func (s *Service) runnerOf(ctx context.Context, token string) (store.Runner, context.Context, error) {
	r, err := s.DB.RunnerByToken(ctx, hashToken(strings.TrimSpace(token)))
	if err != nil {
		return r, ctx, ErrForbidden
	}
	return r, store.WithTenant(ctx, r.TenantID), nil
}

// RunnerPoll hands the next op to a runner, waiting up to wait for one.
func (s *Service) RunnerPoll(ctx context.Context, token string, hello RunnerHello, wait time.Duration) ([]RunnerOp, error) {
	r, ctx, err := s.runnerOf(ctx, token)
	if err != nil {
		return nil, err
	}
	_ = s.DB.RunnerSeen(ctx, r.ID, trimTo(hello.Version, 40), trimTo(hello.Hostname, 120), hello.Commands)
	wait = min(max(wait, 0), 25*time.Second)
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case op := <-s.hub().queue(r.ID):
		return []RunnerOp{op}, nil
	case <-t.C:
		return []RunnerOp{}, nil
	case <-ctx.Done():
		return []RunnerOp{}, nil
	}
}

// RunnerReply takes a runner's result for one of its ops.
func (s *Service) RunnerReply(ctx context.Context, token, opID string, res RunnerResult) error {
	r, _, err := s.runnerOf(ctx, token)
	if err != nil {
		return err
	}
	h := s.hub()
	h.mu.Lock()
	ch, owner := h.waits[opID], h.owner[opID]
	h.mu.Unlock()
	if ch == nil || owner != r.ID {
		return ErrNotFound
	}
	select {
	case ch <- res:
	default:
	}
	return nil
}

// RunSource streams the source of a running run's branch to its runner.
func (s *Service) RunSource(ctx context.Context, token, runID string, w io.Writer) error {
	r, ctx, err := s.runnerOf(ctx, token)
	if err != nil {
		return err
	}
	run, err := s.DB.GetRun(ctx, r.ProjectID, runID)
	if err != nil || run.RunnerID != r.ID || run.Status != "running" {
		return ErrNotFound
	}
	h, err := s.DB.GetHandoff(ctx, r.ProjectID, run.HandoffID)
	if err != nil {
		return err
	}
	repo, err := s.DB.GetCodeRepo(ctx, r.ProjectID, h.RepoID)
	if err != nil {
		return err
	}
	f, err := s.forge(ctx, repo)
	if err != nil {
		return err
	}
	return f.archive(ctx, h.Branch, w, maxRunArchive)
}

func trimTo(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n]
	}
	return s
}

// --- runners of a project ----------------------------------------------------

// RunnerInfo is a runner with whether it is online.
type RunnerInfo struct {
	store.Runner
	Online bool `json:"online"`
	// Token is shown once, when the runner is added.
	Token string `json:"token,omitempty"`
}

// Runners lists the runners of a project (editors).
func (s *Service) Runners(ctx context.Context, a Actor, ref string) ([]RunnerInfo, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return nil, err
	}
	list, err := s.DB.Runners(ctx, p.ID)
	if err != nil {
		return nil, err
	}
	out := make([]RunnerInfo, len(list))
	for i, r := range list {
		out[i] = RunnerInfo{Runner: r, Online: !r.LastSeen.IsZero() && time.Since(r.LastSeen.Time) < runnerOnline}
	}
	return out, nil
}

// AddRunner registers a runner and returns its token once (owners, people only).
func (s *Service) AddRunner(ctx context.Context, a Actor, ref, name string) (RunnerInfo, error) {
	if a.Via == "mcp" || a.Plugin != "" {
		return RunnerInfo{}, ErrForbidden
	}
	p, err := s.project(ctx, a, ref, store.RoleOwner)
	if err != nil {
		return RunnerInfo{}, err
	}
	if name = strings.TrimSpace(name); name == "" || len([]rune(name)) > 80 {
		return RunnerInfo{}, invalid("validation.runner_name", nil, "a runner needs a name of up to 80 characters")
	}
	token := randomToken("phxr_")
	r := store.Runner{ID: newID(), ProjectID: p.ID, Name: name, TokenHash: hashToken(token), CreatedBy: a.User.ID}
	if err := s.DB.AddRunner(ctx, r); err != nil {
		return RunnerInfo{}, err
	}
	s.event(ctx, a, "runner.add", p.ID, map[string]string{"runner": r.ID, "name": name})
	return RunnerInfo{Runner: r, Token: token}, nil
}

// DeleteRunner removes a runner; its token stops working (owners).
func (s *Service) DeleteRunner(ctx context.Context, a Actor, ref, id string) error {
	if a.Via == "mcp" || a.Plugin != "" {
		return ErrForbidden
	}
	p, err := s.project(ctx, a, ref, store.RoleOwner)
	if err != nil {
		return err
	}
	if err := s.DB.DeleteRunner(ctx, p.ID, id); err != nil {
		return err
	}
	s.event(ctx, a, "runner.delete", p.ID, map[string]string{"runner": id})
	return nil
}

// --- runs --------------------------------------------------------------------

// RunLogEntry is one step of a run as people see it.
type RunLogEntry struct {
	At     string `json:"at"`
	Kind   string `json:"kind"` // text | tool | info | error
	Tool   string `json:"tool,omitempty"`
	Text   string `json:"text,omitempty"`
	Failed bool   `json:"failed,omitempty"`
}

// Runs lists the runs of a hand-off (readers).
func (s *Service) Runs(ctx context.Context, a Actor, ref, handoffID string) ([]store.Run, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return nil, err
	}
	if _, err := s.DB.GetHandoff(ctx, p.ID, handoffID); err != nil {
		return nil, err
	}
	return s.DB.HandoffRuns(ctx, handoffID)
}

// CancelRun stops a run (editors): Phoedox's own at once, an external
// tool's by asking it to stop.
func (s *Service) CancelRun(ctx context.Context, a Actor, ref, runID string) error {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return err
	}
	run, err := s.DB.GetRun(ctx, p.ID, runID)
	if err != nil {
		return err
	}
	if run.Source == "external" {
		return s.requestStop(ctx, a, p, run) // the tool stops itself (ADR-0104)
	}
	h := s.hub()
	h.mu.Lock()
	cancel := h.cancels[run.ID]
	h.mu.Unlock()
	if cancel == nil {
		return invalid("validation.run_finished", nil, "the run has finished")
	}
	cancel()
	s.event(ctx, a, "run.cancel", p.ID, map[string]string{"run": run.ID})
	return nil
}

// RecoverRuns marks runs a restart interrupted as failed (at start-up).
func (s *Service) RecoverRuns(ctx context.Context) {
	if err := s.DB.FailUnfinishedRuns(ctx, "Phoedox restarted during the run"); err != nil {
		slog.Warn("recover runs", "err", err)
	}
}

// onlineRunner picks a runner of the project that asked for work lately.
func (s *Service) onlineRunner(ctx context.Context, projectID string) (store.Runner, error) {
	list, err := s.DB.Runners(ctx, projectID)
	if err != nil {
		return store.Runner{}, err
	}
	var best store.Runner
	for _, r := range list {
		if !r.LastSeen.IsZero() && time.Since(r.LastSeen.Time) < runnerOnline && r.LastSeen.After(best.LastSeen.Time) {
			best = r
		}
	}
	if best.ID == "" {
		return best, invalid("validation.runner_offline", nil, "no runner of this project is online; start phoedox-runner with the project's runner token")
	}
	return best, nil
}

// startRun begins a run of the coding agent for a hand-off.
func (s *Service) startRun(ctx context.Context, a Actor, p store.Project, h store.Handoff, sv HandoffSettingsV, pkg HandoffPackage, notes, model string) (store.Run, error) {
	runner, err := s.onlineRunner(ctx, p.ID)
	if err != nil {
		return store.Run{}, err
	}
	m, _, err := s.runModel(ctx, p, model)
	if errors.Is(err, ErrNoBackgroundAI) {
		return store.Run{}, invalid("validation.plugin_ai_unavailable", nil, "the project has no AI for background jobs (instance AI, organization setting or monthly budget)")
	} else if err != nil {
		return store.Run{}, err
	}
	run := store.Run{ID: newID(), ProjectID: p.ID, HandoffID: h.ID, RunnerID: runner.ID, Status: "queued", MaxSteps: max(sv.RunMaxSteps, 1),
		BudgetMicros: int64(s.runBudget(ctx, p, sv.RunBudgetCents)) * 10000, Model: m.Ref, CreatedBy: a.User.ID, CreatedAt: store.Now()}
	if err := s.DB.SaveRun(ctx, run); err != nil {
		return run, err
	}
	s.event(ctx, a, "run.start", p.ID, map[string]any{"run": run.ID, "handoff": h.ID, "runner": runner.ID, "budget": sv.RunBudgetCents, "steps": run.MaxSteps})
	bg, cancel := context.WithTimeout(store.WithTenant(context.WithoutCancel(ctx), store.TenantOf(ctx)), 2*time.Hour)
	s.hub().mu.Lock()
	s.hub().cancels[run.ID] = cancel
	s.hub().mu.Unlock()
	go func() {
		defer func() {
			cancel()
			s.hub().mu.Lock()
			delete(s.hub().cancels, run.ID)
			s.hub().mu.Unlock()
		}()
		s.runAgent(bg, a, p, h, runner, run, pkg, notes)
	}()
	return run, nil
}

// runModel is the model of a run: one of the project's models by its ref
// ("provider/model"), or the project's default model.
func (s *Service) runModel(ctx context.Context, p store.Project, ref string) (ChatModel, ai.Provider, error) {
	m, client, err := s.bgModel(ctx, p)
	if err != nil || ref == "" || ref == m.Ref {
		return m, client, err
	}
	for _, x := range s.projectModels(ctx, p) {
		if x.Ref == ref {
			c, err := s.aiClient(x.source)
			return x, c, err
		}
	}
	return m, nil, invalid("validation.run_model", map[string]any{"model": ref}, "the project has no model %q", ref)
}

// runTools are the coding agent's tools (all but finish run on the runner).
func runTools(commands bool) []ai.Tool {
	obj := func(props string, req ...string) json.RawMessage {
		r, _ := json.Marshal(req)
		return json.RawMessage(`{"type":"object","properties":{` + props + `},"required":` + string(r) + `}`)
	}
	tools := []ai.Tool{
		{Name: "list_files", Description: "List files and folders under a path of the repository (default the root), up to depth levels deep (default 2).", Schema: obj(`"path":{"type":"string"},"depth":{"type":"integer"}`)},
		{Name: "read_file", Description: "Read a text file of the repository; offset and limit are line numbers (1-based) for long files.", Schema: obj(`"path":{"type":"string"},"offset":{"type":"integer"},"limit":{"type":"integer"}`, "path")},
		{Name: "search", Description: "Search the repository's text files for a regular expression (Go syntax); path limits it to a folder. Returns file:line: text.", Schema: obj(`"pattern":{"type":"string"},"path":{"type":"string"}`, "pattern")},
		{Name: "write_file", Description: "Create or replace a file with the full content.", Schema: obj(`"path":{"type":"string"},"content":{"type":"string"}`, "path", "content")},
		{Name: "edit_file", Description: "Replace one exact occurrence of old with new in a file (old must occur once).", Schema: obj(`"path":{"type":"string"},"old":{"type":"string"},"new":{"type":"string"}`, "path", "old", "new")},
		{Name: "delete_file", Description: "Delete a file.", Schema: obj(`"path":{"type":"string"}`, "path")},
		{Name: "finish", Description: "End the work: summary becomes the pull request's description (what was built, how each acceptance criterion is met or why not, what reviewers should check).", Schema: obj(`"summary":{"type":"string"}`, "summary")},
	}
	if commands {
		tools = append(tools, ai.Tool{Name: "run_command", Description: "Run a shell command in the repository folder (tests, builds, formatters); returns exit code and output. No network access may be assumed.", Schema: obj(`"command":{"type":"string"}`, "command")})
	}
	return tools
}

// runAgent is the loop of one run.
func (s *Service) runAgent(ctx context.Context, a Actor, p store.Project, h store.Handoff, runner store.Runner, run store.Run, pkg HandoffPackage, notes string) {
	var logs []RunLogEntry
	add := func(kind, tool, text string, failed bool) {
		if len([]rune(text)) > 600 {
			text = string([]rune(text)[:600]) + "…"
		}
		logs = append(logs, RunLogEntry{At: time.Now().UTC().Format(time.RFC3339), Kind: kind, Tool: tool, Text: text, Failed: failed})
		if len(logs) > maxRunLog {
			logs = logs[len(logs)-maxRunLog:]
		}
		run.Log, _ = json.Marshal(logs)
		s.recordRunLog(context.WithoutCancel(ctx), run, kind, tool, text, failed)
	}
	save := func() {
		if err := s.DB.SaveRun(context.WithoutCancel(ctx), run); err != nil {
			slog.Warn("run save", "run", run.ID, "err", err)
		}
		s.runChanged(run)
	}
	finish := func(status, msg string) {
		run.Status, run.FinishedAt = status, store.Now()
		if msg != "" {
			run.Error = msg
			add("error", "", msg, true)
		}
		save()
		s.event(context.WithoutCancel(ctx), a, "run.finish", p.ID, map[string]any{"run": run.ID, "status": status, "steps": run.Steps, "cost": run.CostMicros})
		s.runnerCall(context.WithoutCancel(ctx), runner.ID, RunnerOp{Run: run.ID, Kind: "cleanup"}, 10*time.Second) //nolint:errcheck // best effort
	}
	run.Status, run.StartedAt = "running", store.Now()
	save()

	// 1. The runner fetches the branch.
	res, err := s.runnerCall(ctx, runner.ID, RunnerOp{Run: run.ID, Kind: "checkout", Source: "/api/v1/runner/runs/" + run.ID + "/source"}, runnerCheckout)
	if err != nil || !res.OK {
		finish(failStatus(ctx), "checkout: "+errText(err, res))
		return
	}
	add("info", "", res.Output, false)
	save()

	// 2. The loop.
	m, client, err := s.runModel(ctx, p, run.Model)
	if err != nil {
		finish("failed", err.Error())
		return
	}
	run.Model = m.Ref
	in, _ := s.bindingInstructions(ctx, p)
	system := []string{resources.Prompt("runner-system")}
	if len(in.Pages) > 0 {
		system = append(system, resources.Prompt("chat-binding")+"\n\n"+in.Markdown)
	}
	task := fillSections(resources.Prompt("runner-task"), map[string]string{"package": pkg.Path, "title": pkg.Title, "branch": h.Branch, "base": h.Base, "notes": strings.TrimSpace(notes)})
	history := []ai.Message{{Raw: ai.UserMessage(task, nil)}}
	tools := runTools(runner.Commands)
	summary := ""
	for done := false; !done; {
		if run.Steps >= run.MaxSteps {
			add("info", "", fmt.Sprintf("step limit of %d reached", run.MaxSteps), false)
			break
		}
		if run.BudgetMicros > 0 && run.CostMicros >= run.BudgetMicros {
			add("info", "", "budget of the run used up", false)
			break
		}
		if _, _, err := s.bgModel(ctx, p); err != nil {
			add("info", "", "the project's background AI budget is used up", false)
			break
		}
		run.Steps++
		turn, err := client.Stream(ctx, ai.Request{Model: m.Model, System: system, History: history, Tools: tools, MaxTokens: runTurnTokens}, func(ai.Event) {})
		if err != nil {
			finish(failStatus(ctx), "AI: "+err.Error())
			return
		}
		run.CostMicros += s.recordBg(ctx, p, "run:"+run.ID, m, turn.Usage)
		history = append(history, ai.Message{Raw: turn.Message, Model: m.Model})
		for _, part := range ai.Parts(turn.Message) {
			if part.Type == "text" && strings.TrimSpace(part.Text) != "" {
				add("text", "", part.Text, false)
			}
		}
		if len(turn.Calls) == 0 {
			break // the model stopped without finish
		}
		var results []ai.ToolResult
		for _, c := range turn.Calls {
			if c.Name == "finish" {
				var v struct {
					Summary string `json:"summary"`
				}
				_ = json.Unmarshal(c.Input, &v)
				summary, done = strings.TrimSpace(v.Summary), true
				results = append(results, ai.ToolResult{ID: c.ID, Content: "ok"})
				continue
			}
			if c.Name == "run_command" && !runner.Commands {
				results = append(results, ai.ToolResult{ID: c.ID, Content: "commands are not allowed on this runner", IsError: true})
				continue
			}
			r, err := s.runnerCall(ctx, runner.ID, RunnerOp{Run: run.ID, Kind: "tool", Tool: c.Name, Input: c.Input}, runnerOpWait)
			if err != nil {
				finish(failStatus(ctx), "runner: "+err.Error())
				return
			}
			add("tool", c.Name, toolLine(c), !r.OK)
			results = append(results, ai.ToolResult{ID: c.ID, Content: r.Output, IsError: !r.OK})
		}
		history = append(history, ai.Message{Raw: ai.UserMessage("", results)})
		save()
	}
	run.Summary = summary

	// 3. Changed files back, one commit, the pull request.
	res, err = s.runnerCall(ctx, runner.ID, RunnerOp{Run: run.ID, Kind: "collect"}, runnerOpWait)
	if err != nil || !res.OK {
		finish(failStatus(ctx), "collect: "+errText(err, res))
		return
	}
	changes, err := cleanChanges(res.Changes)
	if err != nil {
		finish("failed", err.Error())
		return
	}
	if len(changes) == 0 {
		finish("done", "")
		return
	}
	repo, err := s.DB.GetCodeRepo(ctx, p.ID, h.RepoID)
	if err != nil {
		finish("failed", err.Error())
		return
	}
	f, err := s.forge(ctx, repo)
	if err != nil {
		finish("failed", err.Error())
		return
	}
	msg := "feat: " + pkg.Title + "\n\nWritten by the coding agent of Phoedox (run " + run.ID + ")."
	sha, err := f.commitFiles(ctx, h.Branch, msg, changes)
	if err != nil {
		finish("failed", "commit: "+err.Error())
		return
	}
	add("info", "", fmt.Sprintf("%d files committed to %s (%s)", len(changes), h.Branch, shortSHA(sha)), false)
	body := fillSections(resources.Prompt("runner-pr"), map[string]string{"summary": summary, "package": pkg.Path, "url": s.absLink("/p/" + p.Slug + "/e/" + pkg.Entity),
		"criteria": criteriaOf(pkg.Markdown), "run": run.ID, "steps": fmt.Sprint(run.Steps)})
	pr, err := f.createPull(ctx, h.Branch, h.Base, pkg.Title, body)
	if err != nil {
		finish("failed", "pull request: "+err.Error())
		return
	}
	h.PRNumber, h.PRURL, h.Status = pr.Number, pr.HTMLURL, "pr"
	if err := s.DB.SaveHandoff(context.WithoutCancel(ctx), h); err != nil {
		slog.Warn("run hand-off", "run", run.ID, "err", err)
	}
	s.linkHandoffPR(context.WithoutCancel(ctx), repo, h, pr)
	add("info", "", fmt.Sprintf("pull request #%d", pr.Number), false)
	finish("done", "")
}

func failStatus(ctx context.Context) string {
	if errors.Is(ctx.Err(), context.Canceled) {
		return "cancelled"
	}
	return "failed"
}

func errText(err error, r RunnerResult) string {
	if err != nil {
		return err.Error()
	}
	return r.Output
}

func shortSHA(s string) string {
	if len(s) > 7 {
		return s[:7]
	}
	return s
}

// toolLine shows a tool call in the run's log (path or command, not content).
func toolLine(c ai.ToolCall) string {
	var v map[string]any
	_ = json.Unmarshal(c.Input, &v)
	for _, k := range []string{"path", "command", "pattern"} {
		if s, ok := v[k].(string); ok && s != "" {
			return s
		}
	}
	return ""
}

// cleanChanges checks the files a runner sends back: relative paths inside
// the repository, nothing in .git, a size limit.
func cleanChanges(in []FileChange) ([]FileChange, error) {
	var out []FileChange
	total := 0
	seen := map[string]bool{}
	for _, c := range in {
		p := path.Clean(strings.ReplaceAll(c.Path, "\\", "/"))
		if p == "." || strings.HasPrefix(p, "/") || strings.HasPrefix(p, "../") || p == ".." || p == ".git" || strings.HasPrefix(p, ".git/") || seen[p] {
			return nil, fmt.Errorf("the runner sent a path that is not allowed: %q", c.Path)
		}
		seen[p] = true
		total += len(c.Content)
		if total > maxRunChanges {
			return nil, fmt.Errorf("the changes are larger than %d MB", maxRunChanges>>20)
		}
		out = append(out, FileChange{Path: p, Content: c.Content, Deleted: c.Deleted})
	}
	return out, nil
}
