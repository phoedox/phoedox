package core

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/phoedox/phoedox/internal/requests"
	"github.com/phoedox/phoedox/internal/secret"
	"github.com/phoedox/phoedox/internal/store"
)

// fakeGitHub keeps branches, files, issues and pull requests in memory.
type fakeGitHub struct {
	mu       sync.Mutex
	branches map[string]bool
	files    map[string]string // branch:path -> content
	issues   []map[string]any
	comments []string
	pulls    []map[string]any
	commits  int
	labels   []any
	blobs    map[string]string
	trees    map[string][]map[string]any
	ctrees   map[string]string // commit -> tree
	n        int
}

func (g *fakeGitHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	defer g.mu.Unlock()
	p := r.URL.Path
	const repo = "/repos/acme/app"
	body := map[string]any{}
	if r.Body != nil {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
	}
	send := func(code int, v any) {
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(v)
	}
	switch {
	case p == repo && r.Method == http.MethodGet:
		send(200, map[string]any{"default_branch": "main"})
	case strings.HasPrefix(p, repo+"/branches/"):
		if g.branches[strings.TrimPrefix(p, repo+"/branches/")] {
			send(200, map[string]any{})
		} else {
			send(404, map[string]any{"message": "Branch not found"})
		}
	case strings.HasPrefix(p, repo+"/git/ref/heads/"):
		send(200, map[string]any{"object": map[string]any{"sha": "head-" + strings.TrimPrefix(p, repo+"/git/ref/heads/")}})
	case strings.HasPrefix(p, repo+"/git/commits/") && r.Method == http.MethodGet:
		send(200, map[string]any{"tree": map[string]any{"sha": "base-tree"}})
	case p == repo+"/git/blobs":
		g.n++
		sha := "blob-" + strconv.Itoa(g.n)
		raw, _ := base64.StdEncoding.DecodeString(body["content"].(string))
		g.blobs[sha] = string(raw)
		send(201, map[string]any{"sha": sha})
	case p == repo+"/git/trees":
		g.n++
		sha := "tree-" + strconv.Itoa(g.n)
		for _, e := range body["tree"].([]any) {
			g.trees[sha] = append(g.trees[sha], e.(map[string]any))
		}
		send(201, map[string]any{"sha": sha})
	case p == repo+"/git/commits" && r.Method == http.MethodPost:
		g.n++
		sha := "commit-" + strconv.Itoa(g.n)
		g.ctrees[sha] = body["tree"].(string)
		send(201, map[string]any{"sha": sha})
	case strings.HasPrefix(p, repo+"/git/refs/heads/") && r.Method == http.MethodPatch:
		branch := strings.TrimPrefix(p, repo+"/git/refs/heads/")
		for _, e := range g.trees[g.ctrees[body["sha"].(string)]] {
			if sha, ok := e["sha"].(string); ok {
				g.files[branch+":"+e["path"].(string)] = g.blobs[sha]
			} else {
				delete(g.files, branch+":"+e["path"].(string))
			}
		}
		g.commits++
		send(200, map[string]any{})
	case strings.HasPrefix(p, repo+"/tarball/"):
		branch := strings.TrimPrefix(p, repo+"/tarball/")
		var buf bytes.Buffer
		gz := gzip.NewWriter(&buf)
		tw := tar.NewWriter(gz)
		for k, v := range g.files {
			if name, ok := strings.CutPrefix(k, branch+":"); ok {
				_ = tw.WriteHeader(&tar.Header{Name: "acme-app-1234/" + name, Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len(v))})
				_, _ = tw.Write([]byte(v))
			}
		}
		_ = tw.Close()
		_ = gz.Close()
		w.WriteHeader(200)
		_, _ = w.Write(buf.Bytes())
	case p == repo+"/pulls" && r.Method == http.MethodPost:
		pr := map[string]any{"number": 100 + len(g.pulls), "html_url": "https://github.com/acme/app/pull/" + strconv.Itoa(100+len(g.pulls)), "state": "open",
			"title": body["title"], "body": body["body"], "head": map[string]any{"ref": body["head"]}}
		g.pulls = append(g.pulls, pr)
		send(201, pr)
	case p == repo+"/git/refs" && r.Method == http.MethodPost:
		name := strings.TrimPrefix(body["ref"].(string), "refs/heads/")
		g.branches[name] = true
		for k, v := range g.files {
			if strings.HasPrefix(k, "main:") {
				g.files[name+":"+strings.TrimPrefix(k, "main:")] = v
			}
		}
		send(201, map[string]any{})
	case strings.HasPrefix(p, repo+"/contents/"):
		path := strings.TrimPrefix(p, repo+"/contents/")
		if r.Method == http.MethodGet {
			c, ok := g.files[r.URL.Query().Get("ref")+":"+path]
			if !ok {
				send(404, map[string]any{"message": "Not Found"})
				return
			}
			send(200, map[string]any{"type": "file", "sha": "s-" + path, "content": base64.StdEncoding.EncodeToString([]byte(c))})
			return
		}
		raw, _ := base64.StdEncoding.DecodeString(body["content"].(string))
		g.files[body["branch"].(string)+":"+path] = string(raw)
		g.commits++
		send(201, map[string]any{})
	case p == repo+"/issues" && r.Method == http.MethodPost:
		n := len(g.issues) + 41
		g.labels = append(g.labels, body["labels"])
		iss := map[string]any{"number": n, "html_url": "https://github.com/acme/app/issues/" + strconv.Itoa(n), "state": "open", "title": body["title"], "body": body["body"]}
		g.issues = append(g.issues, iss)
		send(201, iss)
	case strings.HasPrefix(p, repo+"/issues/") && strings.HasSuffix(p, "/comments"):
		g.comments = append(g.comments, body["body"].(string))
		send(201, map[string]any{})
	case strings.HasPrefix(p, repo+"/issues/"):
		for _, iss := range g.issues {
			if repo+"/issues/"+strconv.Itoa(iss["number"].(int)) == p {
				send(200, iss)
				return
			}
		}
		send(404, map[string]any{})
	case p == repo+"/pulls":
		send(200, g.pulls)
	case strings.HasPrefix(p, repo+"/pulls/"):
		for _, pr := range g.pulls {
			if repo+"/pulls/"+strconv.Itoa(pr["number"].(int)) == p {
				send(200, pr)
				return
			}
		}
		send(404, map[string]any{})
	default:
		send(404, map[string]any{"message": "unexpected " + r.Method + " " + p})
	}
}

func TestHandoffToCI(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	s.Box, _ = secret.New(make([]byte, 32))
	g := newFakeGitHub(map[string]string{"main:CLAUDE.md": "# Team rules\n\nUse tabs.\n"})
	srv := httptest.NewTLSServer(g)
	defer srv.Close()
	s.RequestPolicy = requests.Policy{AllowPrivate: true, RootCAs: srv.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs}

	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Claims"})
	if err != nil {
		t.Fatal(err)
	}
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	if err := s.SetVariable(ctx, owner, p.Slug, "gh_token", "tok-1", true); err != nil {
		t.Fatal(err)
	}
	repo := store.CodeRepo{ID: newID(), ProjectID: p.ID, Provider: "github", WebURL: "https://github.com/acme/app", APIURL: srv.URL, Owner: "acme", Name: "app", TokenVar: "gh_token", CreatedBy: owner.User.ID}
	if err := s.DB.AddCodeRepo(ctx, repo); err != nil {
		t.Fatal(err)
	}
	board, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocBoard, Title: "Dev", Board: &Board{}})
	if err != nil {
		t.Fatal(err)
	}

	// A process with two steps, a role, a system and requirements (as the BPMN and requirements plugins write them).
	ent := func(kind, slug, name, attrs string) store.Entity {
		e, _, err := s.DB.UpsertEntity(ctx, store.Entity{ID: newID(), ProjectID: p.ID, Kind: kind, Slug: slug, Name: name, Attrs: store.JSON(attrs), Source: "plugin"})
		if err != nil {
			t.Fatal(err)
		}
		return e
	}
	link := func(from store.Entity, rel string, to store.Entity, attrs string) {
		if attrs == "" {
			attrs = "{}"
		}
		if _, err := s.DB.LinkEntities(ctx, store.Edge{ID: newID(), From: from.ID, Rel: rel, To: to.ID, Attrs: store.JSON(attrs), Source: "plugin"}); err != nil {
			t.Fatal(err)
		}
	}
	proc := ent("process", "claim-handling", "Claim handling", `{"description":"Customers report a damage; the clerk checks and pays it."}`)
	s1 := ent("process_step", "claim-handling-report-damage", "Report damage", `{"order":1,"step_type":"user_task"}`)
	s2 := ent("process_step", "claim-handling-check-claim", "Check claim", `{"order":2,"step_type":"user_task"}`)
	clerk := ent("process_role", "clerk", "Clerk", `{}`)
	crm := ent("process_system", "crm", "CRM", `{}`)
	reg := ent("regulation", "gdpr", "GDPR", `{}`)
	r1 := ent("requirement", "gdpr-art-5", "Data minimisation", `{"number":"Art. 5","text":"Collect only the data | needed.","level":"must"}`)
	r2 := ent("requirement", "gdpr-art-32", "Security", `{"number":"Art. 32","text":"Protect personal data.","level":"must"}`)
	link(s1, relStepOf, proc, "")
	link(s2, relStepOf, proc, "")
	link(s1, relFlowsTo, s2, `{"label":"complete"}`)
	link(s2, relPerformedBy, clerk, "")
	link(s2, relUsesSystem, crm, "")
	link(r1, relRequirementOf, reg, "")
	link(r2, relRequirementOf, reg, "")
	link(s1, relSatisfies, r1, "")
	link(proc, relSatisfies, r2, "")

	// Preview: AI clients and readers can look (editors), nobody writes.
	mcp := Actor{User: owner.User, Via: "mcp"}
	res, err := s.CreateHandoff(ctx, mcp, p.Slug, HandoffInput{Entity: proc.Slug, Notes: "Start with the web form.", DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	md := res.Package.Markdown
	for _, want := range []string{"# Implementation package: Claim handling", "Customers report a damage", "Start with the web form.",
		"| 1 | Report damage | user task |  |  | Check claim (complete) |  |", "| 2 | Check claim | user task | Clerk | CRM |  |  |",
		"- [ ] **Art. 32** Protect personal data. _(must; GDPR)_", "- [ ] **Art. 5** Collect only the data | needed. _(must; GDPR; → Report damage)_"} {
		if !strings.Contains(md, want) {
			t.Errorf("package lacks %q:\n%s", want, md)
		}
	}
	if strings.Contains(md, "{{") || strings.Contains(md, "## Screens") {
		t.Errorf("empty sections or markers left:\n%s", md)
	}
	if res.Package.Steps != 2 || res.Package.Requirements != 2 || len(res.Package.Files) != 3 || g.commits != 0 {
		t.Fatalf("dry run: %+v commits=%d", res.Package, g.commits)
	}
	if _, err := s.CreateHandoff(ctx, mcp, p.Slug, HandoffInput{Entity: proc.Slug}); invalidKey(err) != "validation.handoff_people" {
		t.Fatalf("AI client handed off: %v", err)
	}
	if _, err := s.CreateHandoff(ctx, reader, p.Slug, HandoffInput{Entity: proc.Slug, DryRun: true}); err == nil {
		t.Fatal("reader prepared a hand-off")
	}

	// Settings: owners only, never AI clients.
	if _, err := s.SaveHandoffSettings(ctx, mcp, p.Slug, HandoffSettingsInput{Mode: "ci"}); err == nil {
		t.Fatal("AI client changed the settings")
	}
	if _, err := s.SaveHandoffSettings(ctx, owner, p.Slug, HandoffSettingsInput{Mode: "ci", Assignees: []string{"bad name"}}); invalidKey(err) != "validation.handoff_assignee" {
		t.Fatalf("bad assignee: %v", err)
	}
	if _, err := s.SaveHandoffSettings(ctx, owner, p.Slug, HandoffSettingsInput{Mode: "ci", RepoID: "acme/app", Labels: []string{"claude", " "}, Mention: "@claude", Board: board.Document.Slug}); err != nil {
		t.Fatal(err)
	}

	// The hand-off: branch, package, AGENTS.md, CLAUDE.md merged, issue, card.
	res, err = s.CreateHandoff(ctx, owner, p.Slug, HandoffInput{Entity: proc.Slug})
	if err != nil {
		t.Fatal(err)
	}
	h := res.Handoff
	if h == nil || h.Branch != "phoedox/claim-handling" || h.IssueNumber != 41 || h.TaskID == "" || h.Status != "open" || h.Base != "main" {
		t.Fatalf("hand-off: %+v", h)
	}
	if !g.branches["phoedox/claim-handling"] || !strings.Contains(g.files["phoedox/claim-handling:docs/phoedox/claim-handling.md"], "Check claim") {
		t.Fatalf("branch or package missing: %v", g.files)
	}
	if c := g.files["phoedox/claim-handling:CLAUDE.md"]; !strings.HasPrefix(c, "# Team rules") || !strings.Contains(c, managedBegin+"\n") || !strings.Contains(c, "@AGENTS.md") {
		t.Fatalf("CLAUDE.md not merged: %q", c)
	}
	if !strings.Contains(g.files["phoedox/claim-handling:AGENTS.md"], "Instructions for AI agents") {
		t.Fatalf("AGENTS.md: %q", g.files["phoedox/claim-handling:AGENTS.md"])
	}
	iss := g.issues[0]["body"].(string)
	if !strings.Contains(iss, "@claude please implement") || !strings.Contains(iss, "https://github.com/acme/app/blob/phoedox/claim-handling/docs/phoedox/claim-handling.md") || !strings.Contains(iss, "**Art. 5**") {
		t.Fatalf("issue body:\n%s", iss)
	}
	if l, _ := json.Marshal(g.labels[0]); string(l) != `["claude"]` {
		t.Fatalf("labels: %s", l)
	}

	// Again: the same branch and issue, a comment only when something changed.
	commits := g.commits
	if res, err = s.CreateHandoff(ctx, owner, p.Slug, HandoffInput{Entity: proc.Slug}); err != nil || !res.Updated || len(g.issues) != 1 || g.commits != commits || len(g.comments) != 0 {
		t.Fatalf("unchanged re-hand-off: %+v %v issues=%d commits=%d comments=%d", res.Handoff, err, len(g.issues), g.commits, len(g.comments))
	}
	if res, err = s.CreateHandoff(ctx, owner, p.Slug, HandoffInput{Entity: proc.Slug, Notes: "Also a PDF export."}); err != nil || g.commits != commits+1 || len(g.comments) != 1 {
		t.Fatalf("changed re-hand-off: %v commits=%d comments=%d", err, g.commits, len(g.comments))
	}

	// The coding agent opens a pull request from its own branch that names the issue.
	g.pulls = []map[string]any{
		{"number": 7, "title": "Other", "html_url": "x", "state": "open", "body": "Fixes #4", "head": map[string]any{"ref": "fix/x"}},
		{"number": 8, "title": "Claim handling", "html_url": "https://github.com/acme/app/pull/8", "state": "open", "body": "Fixes #41", "head": map[string]any{"ref": "claude/issue-41-20261129"}},
	}
	s.checkHandoffs(ctx, repo)
	list, err := s.Handoffs(ctx, reader, p.Slug, proc.Slug)
	if err != nil || len(list) != 1 || list[0].PRNumber != 8 || list[0].Status != "pr" {
		t.Fatalf("after pull request: %+v %v", list, err)
	}
	links, _ := s.DB.TaskCodeLinks(ctx, p.ID, h.TaskID)
	if len(links) != 1 || links[0].Kind != "pull" || links[0].Ref != "8" {
		t.Fatalf("card links: %+v", links)
	}
	g.pulls[1]["state"], g.pulls[1]["merged"] = "closed", true
	s.checkHandoffs(ctx, repo)
	if list, _ = s.Handoffs(ctx, reader, p.Slug, ""); list[0].Status != "merged" {
		t.Fatalf("after merge: %+v", list[0])
	}
}

func TestMatchesHandoff(t *testing.T) {
	pr := func(ref, title, body string) forgeIssue {
		x := forgeIssue{Title: title, Body: body}
		x.Head.Ref = ref
		return x
	}
	for _, c := range []struct {
		pr   forgeIssue
		want bool
	}{
		{pr("phoedox/claims", "", ""), true},
		{pr("claude/issue-12-2026", "", ""), true},
		{pr("copilot/fix-12", "Implement claims", "Fixes #12"), true},
		{pr("claude/issue-123", "", "Refs #120"), false},
		{pr("feature", "Closes #121", ""), false},
	} {
		if got := matchesHandoff(c.pr, "phoedox/claims", 12); got != c.want {
			t.Errorf("%+v: %v", c.pr, got)
		}
	}
}

func TestMergeManaged(t *testing.T) {
	if got := mergeManaged("", "A"); got != managedBegin+"\nA\n"+managedEnd+"\n" {
		t.Fatalf("new: %q", got)
	}
	once := mergeManaged("# Own\n", "A")
	twice := mergeManaged(once, "B")
	if !strings.HasPrefix(twice, "# Own\n\n"+managedBegin+"\nB\n") || strings.Count(twice, managedBegin) != 1 || strings.Contains(twice, "\nA\n") {
		t.Fatalf("replace: %q", twice)
	}
}

func newFakeGitHub(files map[string]string) *fakeGitHub {
	return &fakeGitHub{branches: map[string]bool{"main": true}, files: files, blobs: map[string]string{}, trees: map[string][]map[string]any{}, ctrees: map[string]string{}}
}
