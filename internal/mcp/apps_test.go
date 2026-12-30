package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	phxauth "github.com/phoedox/phoedox/internal/auth"
	"github.com/phoedox/phoedox/internal/core"
	"github.com/phoedox/phoedox/internal/store"
)

func TestMCPApps(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, store.SQLite, filepath.Join(t.TempDir(), "m.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a := &phxauth.Auth{DB: db}
	u, _ := a.CreateUser(ctx, "owner@example.org", "Owner", "sehr-geheimes-passwort", false)
	other, _ := a.CreateUser(ctx, "other@example.org", "Other", "sehr-geheimes-passwort", false)
	_, token, _ := a.CreateToken(ctx, u.ID, "Claude", "write", nil)
	_, otherToken, _ := a.CreateToken(ctx, other.ID, "Claude", "write", nil)
	svc := core.New(db)
	svc.PublicURL = "https://docs.example.org"
	web := core.Actor{User: u, Via: "web"}
	// AI clients may only read here: clicks in views are the person's own.
	p, err := svc.CreateProject(ctx, web, core.ProjectInput{Name: "Haus", AIWriteMode: "read"})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.SetMember(ctx, web, p.Slug, other.Email, store.RoleEditor); err != nil {
		t.Fatal(err)
	}
	b, err := svc.CreateDocument(ctx, web, p.Slug, core.DocumentInput{Type: store.DocBoard, Title: "Todo"})
	if err != nil {
		t.Fatal(err)
	}
	task, err := svc.CreateTask(ctx, web, p.Slug, b.Document.ID, core.TaskInput{Title: "Filter tauschen", Subtasks: []store.Subtask{{Title: "Filter kaufen"}}})
	if err != nil {
		t.Fatal(err)
	}
	page, err := svc.CreateDocument(ctx, web, p.Slug, core.DocumentInput{Type: store.DocMarkdown, Title: "Checkliste",
		Markdown: "# Herbst\n\n- [ ] Dachrinne\n- [x] Heizung entlüften\n\n```\n- [ ] kein Eintrag\n```\n"})
	if err != nil {
		t.Fatal(err)
	}
	dec, err := svc.CreateDocument(ctx, web, p.Slug, core.DocumentInput{Type: store.DocADR, Title: "Heizung",
		ADR: &core.ADR{Status: "proposed", Context: "Die alte Heizung ist kaputt.", Options: []core.ADROption{{Title: "Wärmepumpe"}, {Title: "Gas"}}}})
	if err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(Handler(svc, a, "test", nil))
	defer srv.Close()
	connect := func(tok string) *sdk.ClientSession {
		client := sdk.NewClient(&sdk.Implementation{Name: "test", Version: "1"}, nil)
		s, err := client.Connect(ctx, &sdk.StreamableClientTransport{Endpoint: srv.URL, HTTPClient: &http.Client{Transport: bearer{tok, http.DefaultTransport}}}, nil)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	session := connect(token)
	defer session.Close()

	// Tools link to the view; view_action is only for views.
	tools, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, tl := range tools.Tools {
		ui, _ := tl.Meta["ui"].(map[string]any)
		switch tl.Name {
		case "show_board", "show_page", "show_app", "show_graph":
			if ui["resourceUri"] != viewURI || tl.Meta["ui/resourceUri"] != viewURI {
				t.Errorf("%s: meta %v", tl.Name, tl.Meta)
			}
			seen[tl.Name] = true
		case "view_action":
			if v, _ := ui["visibility"].([]any); len(v) != 1 || v[0] != "app" {
				t.Errorf("view_action must be app-only: %v", tl.Meta)
			}
			seen[tl.Name] = true
		}
	}
	if len(seen) != 5 {
		t.Fatalf("view tools: %v", seen)
	}

	// The view is one HTML page with everything inlined.
	rr, err := session.ReadResource(ctx, &sdk.ReadResourceParams{URI: viewURI})
	if err != nil || len(rr.Contents) != 1 || rr.Contents[0].MIMEType != viewMIME {
		t.Fatalf("view resource: %v %+v", err, rr)
	}
	html := rr.Contents[0].Text
	for _, want := range []string{"ui/initialize", "--accent:", "view_action", ".cols"} {
		if !strings.Contains(html, want) {
			t.Errorf("view lacks %q", want)
		}
	}
	if strings.Contains(html, "/*JS*/") || strings.Contains(html, "@font-face") || strings.Contains(html, "<script src") {
		t.Error("view must inline its script and load no fonts")
	}
	if ui, _ := rr.Contents[0].Meta["ui"].(map[string]any); ui == nil || ui["prefersBorder"] != true {
		t.Errorf("view meta: %v", rr.Contents[0].Meta)
	}

	callOn := func(s *sdk.ClientSession, name string, args map[string]any) (*sdk.CallToolResult, map[string]any) {
		t.Helper()
		res, err := s.CallTool(ctx, &sdk.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		var data map[string]any
		if res.StructuredContent != nil {
			raw, _ := json.Marshal(res.StructuredContent)
			_ = json.Unmarshal(raw, &data)
		}
		return res, data
	}
	call := func(name string, args map[string]any) (*sdk.CallToolResult, map[string]any) {
		t.Helper()
		res, data := callOn(session, name, args)
		if res.IsError {
			t.Fatalf("%s: %s", name, res.Content[0].(*sdk.TextContent).Text)
		}
		return res, data
	}
	errText := func(res *sdk.CallToolResult) string {
		if !res.IsError {
			return ""
		}
		return res.Content[0].(*sdk.TextContent).Text
	}

	// Board: text for the model, data and a token for the view.
	res, data := call("show_board", map[string]any{"project": p.Slug, "board": b.Document.ID})
	text := res.Content[0].(*sdk.TextContent).Text
	tok, _ := res.Meta[viewTokenKey].(string)
	if data["view"] != "board" || tok == "" || !strings.Contains(text, "Filter tauschen") || data["canEdit"] != true {
		t.Fatalf("show_board: %s %v %v", text, data, res.Meta)
	}
	if strings.Contains(text, tok) {
		t.Fatal("the token must not reach the model")
	}
	// The AI client itself may not change cards in this project …
	if r, _ := callOn(session, "update_task", map[string]any{"project": p.Slug, "id": task.ID, "column": "done"}); !r.IsError {
		t.Fatal("AI read mode must refuse update_task")
	}
	// … but the person's click in the view moves the card.
	_, data = call("view_action", map[string]any{"token": tok, "action": "move_task", "task": task.ID, "column": "done"})
	if cards, _ := data["cards"].([]any); len(cards) != 1 || cards[0].(map[string]any)["column"] != "done" {
		t.Fatalf("move: %v", data)
	}
	sub := data["cards"].([]any)[0].(map[string]any)["subtasks"].([]any)[0].(map[string]any)
	_, data = call("view_action", map[string]any{"token": tok, "action": "subtask", "task": task.ID, "subtask": sub["id"], "done": true})
	if s := data["cards"].([]any)[0].(map[string]any)["subtasks"].([]any)[0].(map[string]any); s["done"] != true {
		t.Fatalf("subtask: %v", s)
	}
	// The event names the MCP App as the channel and the person as actor.
	events, err := svc.AuditLog(ctx, web, p.Slug, core.AuditQuery{Via: core.ViaMCPApp})
	if err != nil || len(events) < 2 || events[0].Who != "Owner" || events[0].Via != core.ViaMCPApp {
		t.Fatalf("audit: %v %+v", err, events)
	}

	// A token only works for its own kind of view, person and tenant.
	if r, _ := callOn(session, "view_action", map[string]any{"token": tok, "action": "decide", "choice": "o1"}); r.IsError == false {
		t.Fatal("a board token must not decide")
	}
	other2 := connect(otherToken)
	defer other2.Close()
	if r, _ := callOn(other2, "view_action", map[string]any{"token": tok, "action": "move_task", "task": task.ID, "column": "todo"}); !strings.Contains(errText(r), "forbidden") {
		t.Fatalf("someone else's token: %v", errText(r))
	}
	if r, _ := callOn(session, "view_action", map[string]any{"token": "bogus", "action": "move_task", "task": task.ID, "column": "todo"}); !r.IsError {
		t.Fatal("bogus token")
	}

	// Page: rendered HTML; ticking the n-th box changes the Markdown.
	res, data = call("show_page", map[string]any{"project": p.Slug, "document": page.Document.Slug})
	tok, _ = res.Meta[viewTokenKey].(string)
	if data["view"] != "page" || data["tasks"] != float64(2) || !strings.Contains(data["html"].(string), "<h1") || !strings.Contains(res.Content[0].(*sdk.TextContent).Text, "Dachrinne") {
		t.Fatalf("show_page: %v", data)
	}
	if strings.Count(data["html"].(string), `type="checkbox"`) != 2 {
		t.Fatalf("checkboxes in page HTML: %s", data["html"])
	}
	_, data = call("view_action", map[string]any{"token": tok, "action": "tick", "n": 0, "checked": true, "count": 2, "version": data["version"]})
	got, _ := svc.Document(ctx, web, p.Slug, page.Document.ID)
	if !strings.Contains(string(got.Content), `- [x] Dachrinne`) || !strings.Contains(string(got.Content), "- [ ] kein Eintrag") {
		t.Fatalf("tick: %s", got.Content)
	}
	if r, _ := callOn(session, "view_action", map[string]any{"token": tok, "action": "tick", "n": 0, "checked": false, "count": 3, "version": data["version"]}); !r.IsError {
		t.Fatal("a stale checkbox count must be refused")
	}

	// Decision: options; the person chooses one.
	res, data = call("show_page", map[string]any{"project": p.Slug, "document": "ADR-0001"})
	tok, _ = res.Meta[viewTokenKey].(string)
	opts, _ := data["options"].([]any)
	if data["view"] != "decision" || data["number"] != "ADR-0001" || len(opts) != 2 || dec.Document == nil {
		t.Fatalf("show decision: %v", data)
	}
	_, data = call("view_action", map[string]any{"token": tok, "action": "decide", "choice": opts[0].(map[string]any)["id"], "comment": "leiser"})
	if data["status"] != "accepted" || len(data["chosen"].([]any)) != 1 {
		t.Fatalf("decide: %v", data)
	}

	// Graph and board through show_page.
	if _, data = call("show_page", map[string]any{"project": p.Slug, "document": b.Document.Slug}); data["view"] != "board" {
		t.Fatalf("show_page of a board: %v", data["view"])
	}
	if _, err := svc.UpsertEntity(ctx, web, p.Slug, core.EntityInput{Kind: "room", Name: "Keller"}); err != nil {
		t.Fatal(err)
	}
	if _, data = call("show_graph", map[string]any{"project": p.Slug}); data["view"] != "graph" || len(data["nodes"].([]any)) != 1 {
		t.Fatalf("show_graph: %v", data)
	}
	if _, data = call("show_graph", map[string]any{"project": p.Slug, "entity": "keller"}); data["focus"] == "" {
		t.Fatalf("show_graph focus: %v", data)
	}

	// AI access off: the view's token no longer works either.
	if _, err := svc.UpdateProject(ctx, web, p.Slug, core.ProjectInput{Name: p.Name, AIWriteMode: core.AIOff}); err != nil {
		t.Fatal(err)
	}
	if r, _ := callOn(session, "view_action", map[string]any{"token": tok, "action": "decide", "choice": "none"}); !r.IsError {
		t.Fatal("AI access off must stop view clicks")
	}
}

func TestToggleTaskMarker(t *testing.T) {
	md := "- [ ] a\n> - [X] b\n1. [ ] c\n~~~\n- [ ] d\n~~~\n- [] e\n"
	if n := len(core.TaskMarkers(md)); n != 3 {
		t.Fatalf("markers: %d", n)
	}
	out, ok := core.ToggleTaskMarker(md, 1, false, 3)
	if !ok || !strings.Contains(out, "> - [ ] b") {
		t.Fatalf("toggle: %v %q", ok, out)
	}
	if _, ok := core.ToggleTaskMarker(md, 3, true, 3); ok {
		t.Fatal("out of range")
	}
}
