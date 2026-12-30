package core

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/phoedox/phoedox/internal/ai"
	"github.com/phoedox/phoedox/internal/requests"
	"github.com/phoedox/phoedox/internal/runner"
	"github.com/phoedox/phoedox/internal/secret"
	"github.com/phoedox/phoedox/internal/store"
)

// scriptAI answers with prepared turns: tool calls first, then finish.
type scriptAI struct {
	mu    sync.Mutex
	turns [][]ai.ToolCall
	seen  []ai.Request
}

func (f *scriptAI) Models(context.Context) ([]string, error) { return []string{"claude-opus-5-5"}, nil }

func (f *scriptAI) Stream(ctx context.Context, req ai.Request, emit func(ai.Event)) (ai.Turn, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seen = append(f.seen, req)
	var calls []ai.ToolCall
	if len(f.turns) > 0 {
		calls, f.turns = f.turns[0], f.turns[1:]
	}
	blocks := []map[string]any{{"type": "text", "text": "Working on it."}}
	for _, c := range calls {
		blocks = append(blocks, map[string]any{"type": "tool_use", "id": c.ID, "name": c.Name, "input": json.RawMessage(c.Input)})
	}
	raw, _ := json.Marshal(map[string]any{"role": "assistant", "content": blocks})
	stop := "end_turn"
	if len(calls) > 0 {
		stop = ai.StopToolUse
	}
	return ai.Turn{Message: raw, Calls: calls, Stop: stop, Usage: ai.Usage{Model: "claude-opus-5-5", Input: 2000, Output: 300}}, nil
}

func call(id, name string, in map[string]any) ai.ToolCall {
	b, _ := json.Marshal(in)
	return ai.ToolCall{ID: id, Name: name, Input: b}
}

// fakeRunner works like phoedox-runner, in the test's process.
func fakeRunner(ctx context.Context, t *testing.T, s *Service, token, dir string) {
	spaces := map[string]*runner.Workspace{}
	for ctx.Err() == nil {
		ops, err := s.RunnerPoll(ctx, token, RunnerHello{Version: "test", Hostname: "ci"}, 200*time.Millisecond)
		if err != nil {
			if ctx.Err() == nil { // errors after the test stopped the runner are expected
				t.Errorf("poll: %v", err)
			}
			return
		}
		for _, op := range ops {
			var res RunnerResult
			switch op.Kind {
			case "checkout":
				ws, _ := runner.New(dir+"/"+op.Run, false)
				var buf bytes.Buffer
				if err := s.RunSource(ctx, token, op.Run, &buf); err != nil {
					res.Output = err.Error()
					break
				}
				n, err := ws.Extract(&buf)
				spaces[op.Run], res.OK, res.Output = ws, err == nil, strings.TrimSpace(strings.Repeat("x", 0)+"checked out "+string(rune('0'+n)))
			case "tool":
				res.Output, res.OK = spaces[op.Run].Do(ctx, op.Tool, op.Input)
			case "collect":
				ch, _ := spaces[op.Run].Changes()
				for _, c := range ch {
					res.Changes = append(res.Changes, FileChange{Path: c.Path, Content: c.Content, Deleted: c.Deleted})
				}
				res.OK = true
			case "cleanup":
				res.OK = true
			}
			_ = s.RunnerReply(ctx, token, op.ID, res)
		}
	}
}

// Stage 6 of ADR-0094: the coding agent's loop in Phoedox, its tools on a
// runner, one commit on the hand-off branch and a pull request.
func TestHandoffThroughPhoedox(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	s.Box, _ = secret.New(make([]byte, 32))
	g := newFakeGitHub(map[string]string{"main:README.md": "# App\n", "main:old.txt": "remove me"})
	srv := httptest.NewTLSServer(g)
	defer srv.Close()
	s.RequestPolicy = requests.Policy{AllowPrivate: true, RootCAs: srv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs}
	f := &scriptAI{turns: [][]ai.ToolCall{
		{call("t1", "read_file", map[string]any{"path": "docs/phoedox/claims.md"}), call("t2", "list_files", map[string]any{})},
		{call("t3", "write_file", map[string]any{"path": "src/claims.go", "content": "package claims\n"}), call("t4", "delete_file", map[string]any{"path": "old.txt"}),
			call("t5", "write_file", map[string]any{"path": "../escape", "content": "x"}), call("t6", "run_command", map[string]any{"command": "rm -rf /"})},
		{call("t7", "finish", map[string]any{"summary": "Claims form built; R1 covered by a test."})},
	}}
	s.AI = f

	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Claims"})
	if err != nil {
		t.Fatal(err)
	}
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	_ = s.SetVariable(ctx, owner, p.Slug, "gh_token", "tok-1", true)
	repo := store.CodeRepo{ID: newID(), ProjectID: p.ID, Provider: "github", WebURL: "https://github.com/acme/app", APIURL: srv.URL, Owner: "acme", Name: "app", TokenVar: "gh_token", CreatedBy: owner.User.ID}
	if err := s.DB.AddCodeRepo(ctx, repo); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.DB.UpsertEntity(ctx, store.Entity{ID: newID(), ProjectID: p.ID, Kind: "process", Slug: "claims", Name: "Claims", Attrs: store.JSON(`{}`), Source: "plugin"}); err != nil {
		t.Fatal(err)
	}

	// Runners: owners add them (token once), AI clients and readers cannot.
	if _, err := s.AddRunner(ctx, Actor{User: owner.User, Via: "mcp"}, p.Slug, "ci"); err == nil {
		t.Fatal("AI client added a runner")
	}
	if _, err := s.AddRunner(ctx, reader, p.Slug, "ci"); err == nil {
		t.Fatal("reader added a runner")
	}
	rn, err := s.AddRunner(ctx, owner, p.Slug, "build box")
	if err != nil || !strings.HasPrefix(rn.Token, "phxr_") {
		t.Fatalf("runner: %+v %v", rn, err)
	}
	if _, err := s.RunnerPoll(ctx, "phxr_wrong", RunnerHello{}, 0); err == nil {
		t.Fatal("wrong token accepted")
	}

	// The project hands off through Phoedox; without a runner online it says so.
	if _, err := s.SaveHandoffSettings(ctx, owner, p.Slug, HandoffSettingsInput{Mode: "phoedox", RepoID: repo.ID, RunMaxSteps: 5}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveHandoffSettings(ctx, owner, p.Slug, HandoffSettingsInput{Mode: "phoedox", RepoID: repo.ID, RunMaxSteps: 1}); invalidKey(err) != "validation.run_steps" {
		t.Fatalf("step limit check: %v", err)
	}
	if _, err := s.CreateHandoff(ctx, owner, p.Slug, HandoffInput{Entity: "claims"}); invalidKey(err) != "validation.runner_offline" {
		t.Fatalf("offline runner: %v", err)
	}
	rctx, stop := context.WithCancel(ctx)
	runnerDone := make(chan struct{})
	defer func() { stop(); <-runnerDone }()
	go func() { defer close(runnerDone); fakeRunner(rctx, t, s, rn.Token, t.TempDir()) }()
	time.Sleep(50 * time.Millisecond)
	if list, _ := s.Runners(ctx, owner, p.Slug); len(list) != 1 || !list[0].Online || list[0].Token != "" {
		t.Fatalf("runners: %+v", list)
	}

	res, err := s.CreateHandoff(ctx, owner, p.Slug, HandoffInput{Entity: "claims", Notes: "Keep it small."})
	if err != nil {
		t.Fatal(err)
	}
	if res.Run == nil || res.Handoff.Mode != HandoffPhoedox || res.Handoff.IssueNumber != 0 || len(g.issues) != 0 {
		t.Fatalf("hand-off: %+v %+v", res.Handoff, res.Run)
	}
	var run store.Run
	for i := 0; i < 200; i++ {
		run, _ = s.DB.GetRun(ctx, p.ID, res.Run.ID)
		if run.Status != "queued" && run.Status != "running" {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if run.Status != "done" || run.Steps != 3 || run.Summary != "Claims form built; R1 covered by a test." || run.CostMicros <= 0 || run.Model == "" {
		t.Fatalf("run: %+v\n%s", run, run.Log)
	}
	// The package was readable, unsafe paths and commands were refused, one commit landed.
	if got := g.files["phoedox/claims:src/claims.go"]; got != "package claims\n" {
		t.Fatalf("committed file: %q (%v)", got, g.files)
	}
	if _, ok := g.files["phoedox/claims:old.txt"]; ok {
		t.Fatal("deleted file still there")
	}
	if _, ok := g.files["phoedox/claims:escape"]; ok {
		t.Fatal("unsafe path committed")
	}
	if !strings.Contains(string(run.Log), "src/claims.go") || !strings.Contains(string(run.Log), "pull request #100") {
		t.Fatalf("log: %s", run.Log)
	}
	f.mu.Lock()
	last := f.seen[len(f.seen)-1]
	f.mu.Unlock()
	hist, _ := json.Marshal(last.History)
	if !strings.Contains(string(hist), "commands are not allowed") || !strings.Contains(string(hist), "paths must not contain") || !strings.Contains(string(hist), "Implementation package") {
		t.Fatalf("tool results to the AI: %s", hist)
	}
	if len(last.Tools) == 0 || slicesContainTool(last.Tools, "run_command") {
		t.Fatalf("tools: run_command offered without permission")
	}
	if len(g.pulls) != 1 || g.pulls[0]["head"].(map[string]any)["ref"] != "phoedox/claims" || !strings.Contains(g.pulls[0]["body"].(string), "Claims form built") {
		t.Fatalf("pull request: %+v", g.pulls)
	}
	h, _ := s.DB.GetHandoff(ctx, p.ID, res.Handoff.ID)
	if h.Status != "pr" || h.PRNumber != 100 {
		t.Fatalf("hand-off after run: %+v", h)
	}
	if runs, err := s.Runs(ctx, reader, p.Slug, h.ID); err != nil || len(runs) != 1 {
		t.Fatalf("runs for readers: %v %d", err, len(runs))
	}
	// AI clients cannot start runs.
	if _, err := s.CreateHandoff(ctx, Actor{User: owner.User, Via: "mcp"}, p.Slug, HandoffInput{Entity: "claims"}); invalidKey(err) != "validation.handoff_people" {
		t.Fatalf("AI client started a run: %v", err)
	}
}

func slicesContainTool(tools []ai.Tool, name string) bool {
	for _, t := range tools {
		if t.Name == name {
			return true
		}
	}
	return false
}

func TestCleanChanges(t *testing.T) {
	if _, err := cleanChanges([]FileChange{{Path: "a/../../x"}}); err == nil {
		t.Fatal("escaping path accepted")
	}
	if _, err := cleanChanges([]FileChange{{Path: ".git/config"}}); err == nil {
		t.Fatal(".git accepted")
	}
	out, err := cleanChanges([]FileChange{{Path: "src\\main.go", Content: []byte("x")}, {Path: "./b.txt", Deleted: true}})
	if err != nil || out[0].Path != "src/main.go" || out[1].Path != "b.txt" {
		t.Fatalf("clean: %+v %v", out, err)
	}
}
