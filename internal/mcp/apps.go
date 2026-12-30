package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/phoedox/phoedox/internal/core"
	"github.com/phoedox/phoedox/internal/publish"
	"github.com/phoedox/phoedox/internal/store"
	"github.com/phoedox/phoedox/resources"
	"github.com/phoedox/phoedox/web"
)

// MCP Apps (ADR-0133): hosts that support the MCP Apps extension
// (io.modelcontextprotocol/ui) show the result of show_board, show_page,
// show_app and show_graph as an interactive view, the resource ui://phoedox/view.html.
// Other clients get the text content. The view gets its data as
// structuredContent and the token for clicks in the result's _meta; clicks
// go through view_action, a tool only views may call.

const (
	viewURI  = "ui://phoedox/view.html"
	viewMIME = "text/html;profile=mcp-app"
	// viewTokenKey is the result _meta key of the token for clicks.
	viewTokenKey = "phoedox/viewToken"
	maxGraph     = 80
)

// uiMeta links a tool to the view. visibility "app" hides a tool from
// the model (only views call it).
func uiMeta(visibility ...string) sdk.Meta {
	ui := map[string]any{"resourceUri": viewURI}
	if len(visibility) > 0 {
		ui["visibility"] = visibility
	}
	// "ui/resourceUri" is the older flat key some hosts still read.
	return sdk.Meta{"ui": ui, "ui/resourceUri": viewURI}
}

// uiView is what a show tool answers: data for the view, text for the
// model and for clients without views, the token for clicks.
type uiView struct {
	Data  map[string]any
	Text  string
	Token string
}

func (v uiView) result() *sdk.CallToolResult {
	res := &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: v.Text}}, StructuredContent: v.Data}
	if v.Token != "" {
		res.Meta = sdk.Meta{viewTokenKey: v.Token}
	}
	return res
}

// viewTool registers a tool whose result a view shows.
func viewTool[In any](s *sdk.Server, name, desc string, meta sdk.Meta, fn func(ctx context.Context, a core.Actor, in In) (uiView, error)) {
	schema, err := inputSchema[In]()
	if err != nil {
		panic("mcp: schema of " + name + ": " + err.Error())
	}
	sdk.AddTool(s, &sdk.Tool{Name: name, Description: desc, InputSchema: schema, Meta: meta}, func(ctx context.Context, req *sdk.CallToolRequest, in In) (*sdk.CallToolResult, any, error) {
		a, err := actorFrom(req)
		if err != nil {
			return nil, nil, err
		}
		v, err := fn(ctx, a, in)
		if err != nil {
			return nil, nil, friendly(err)
		}
		return v.result(), nil, nil
	})
}

func registerApps(s *sdk.Server, svc *core.Service) {
	s.AddResource(&sdk.Resource{URI: viewURI, Name: "phoedox-view", Title: "Phoedox view", MIMEType: viewMIME,
		Description: "Interactive view of Phoedox boards, pages, decisions, apps and the knowledge graph (MCP Apps)."},
		func(ctx context.Context, req *sdk.ReadResourceRequest) (*sdk.ReadResourceResult, error) {
			csp := map[string]any{}
			if frames := svc.AppFrameOrigins(baseOf(ctx)); len(frames) > 0 {
				csp["frameDomains"] = frames
			}
			meta := sdk.Meta{"ui": map[string]any{"csp": csp, "prefersBorder": true}}
			return &sdk.ReadResourceResult{Contents: []*sdk.ResourceContents{{URI: viewURI, MIMEType: viewMIME, Text: web.MCPView(), Meta: meta}}}, nil
		})

	type boardIn struct {
		Project  string `json:"project" jsonschema:"project slug or id"`
		Board    string `json:"board" jsonschema:"board slug or id"`
		Assignee string `json:"assignee,omitempty" jsonschema:"only cards of this person (\"me\", a name or e-mail)"`
	}
	viewTool(s, "show_board", "Show a task board to the person as an interactive view inside the chat (hosts with MCP Apps, e.g. Claude, ChatGPT, VS Code): columns and cards; the person can move cards and tick checklist items themselves. Use it when people want to see or work through a board; to read or change cards yourself use list_tasks and update_task.",
		uiMeta(), func(ctx context.Context, a core.Actor, in boardIn) (uiView, error) {
			return boardView(ctx, svc, a, in.Project, in.Board, in.Assignee)
		})

	type pageIn struct {
		Project  string `json:"project" jsonschema:"project slug or id"`
		Document string `json:"document" jsonschema:"page slug, id or decision number (ADR-0003)"`
	}
	viewTool(s, "show_page", "Show a page or decision to the person as a rendered view inside the chat (hosts with MCP Apps): formatted text, tables and code; the person can tick task list items, and choose an option of a proposed decision themselves. Boards and apps open their own views. Use it when people want to see or decide something; to read the text yourself use get_document.",
		uiMeta(), func(ctx context.Context, a core.Actor, in pageIn) (uiView, error) {
			return pageUIView(ctx, svc, a, in.Project, in.Document)
		})

	type appIn struct {
		Project string `json:"project" jsonschema:"project slug or id"`
		App     string `json:"app" jsonschema:"slug or id of the app document"`
	}
	viewTool(s, "show_app", "Run a Phoedox app (an app document, e.g. a prototype or a small tool) inside the chat (hosts with MCP Apps). Inside the chat the app has no access to project data, devices or AI; the person opens it in Phoedox for that.",
		uiMeta(), func(ctx context.Context, a core.Actor, in appIn) (uiView, error) {
			return appView(ctx, svc, a, in.Project, in.App)
		})

	type graphIn struct {
		Project string `json:"project" jsonschema:"project slug or id"`
		Entity  string `json:"entity,omitempty" jsonschema:"entry slug or id to centre on; empty: the project's best connected entries"`
		Depth   int    `json:"depth,omitempty" jsonschema:"hops around the entry, 1 (default) or 2"`
	}
	viewTool(s, "show_graph", "Show entries of the knowledge graph and their relations as an interactive picture inside the chat (hosts with MCP Apps); the person can click an entry to centre on it. To read relations yourself use traverse or get_entity.",
		uiMeta(), func(ctx context.Context, a core.Actor, in graphIn) (uiView, error) {
			return graphView(ctx, svc, a, in.Project, in.Entity, in.Depth)
		})

	viewTool(s, "view_action", "Only for Phoedox views inside the chat: a click of the person (move a card, tick an item, choose a decision option). AI models must not call it.",
		uiMeta("app"), func(ctx context.Context, a core.Actor, in core.ViewAction) (uiView, error) {
			t, err := svc.DoViewAction(ctx, a, in)
			if err != nil {
				return uiView{}, err
			}
			if t.Kind == core.ViewBoard {
				return boardView(ctx, svc, a, t.Project, t.Doc, "")
			}
			return pageUIView(ctx, svc, a, t.Project, t.Doc)
		})
}

// baseOf is the address the client connected to.
func baseOf(ctx context.Context) string {
	if b, ok := ctx.Value(baseKey{}).(string); ok && b != "" {
		return strings.TrimRight(b, "/")
	}
	if linkSvc != nil {
		return strings.TrimRight(linkSvc.PublicURL, "/")
	}
	return ""
}

func docURL(ctx context.Context, project string, doc store.Document) string {
	return baseOf(ctx) + "/p/" + project + "/d/" + doc.ID
}

func projectInfo(p store.Project) map[string]any {
	return map[string]any{"slug": p.Slug, "name": p.Name}
}

func boardView(ctx context.Context, svc *core.Service, a core.Actor, ref, boardRef, assignee string) (uiView, error) {
	p, err := svc.Project(ctx, a, ref)
	if err != nil {
		return uiView{}, err
	}
	doc, err := svc.Document(ctx, a, p.ID, boardRef)
	if err != nil {
		return uiView{}, err
	}
	if doc.Type != store.DocBoard {
		return uiView{}, core.ErrNotFound
	}
	var b core.Board
	_ = json.Unmarshal(doc.Content, &b)
	tasks, err := svc.Tasks(ctx, a, p.ID, doc.ID, "", assignee, false)
	if err != nil {
		return uiView{}, err
	}
	tok, err := svc.SealView(ctx, a, p.ID, doc.ID, core.ViewBoard)
	if err != nil {
		return uiView{}, err
	}
	base := docURL(ctx, p.Slug, doc)
	cards := make([]map[string]any, 0, len(tasks))
	byCol := map[string][]string{}
	for _, t := range tasks {
		who := t.AssigneeName
		if who == "" {
			who = t.AssigneeText
		}
		subs := make([]map[string]any, len(t.Subtasks))
		for i, st := range t.Subtasks {
			subs[i] = map[string]any{"id": st.ID, "title": st.Title, "done": st.Done}
		}
		cards = append(cards, map[string]any{"id": t.ID, "title": t.Title, "column": t.Column, "position": t.Position, "assignee": who,
			"labels": t.Labels, "due": t.Due, "priority": t.Priority, "subtasks": subs, "url": base + "?task=" + url.QueryEscape(t.ID)})
		byCol[t.Column] = append(byCol[t.Column], t.Title)
	}
	var text strings.Builder
	fmt.Fprintf(&text, "The board %q (project %s) is shown to the person as an interactive view: %s\n", doc.Title, p.Slug, base)
	for _, c := range b.Columns {
		titles := byCol[c.ID]
		more := ""
		if len(titles) > 15 {
			titles, more = titles[:15], fmt.Sprintf(", … (%d more)", len(byCol[c.ID])-15)
		}
		fmt.Fprintf(&text, "- %s (%d): %s%s\n", c.Name, len(byCol[c.ID]), strings.Join(titles, "; "), more)
	}
	return uiView{Token: tok, Text: text.String(), Data: map[string]any{
		"view": "board", "project": projectInfo(p), "title": doc.Title, "url": base,
		"columns": b.Columns, "cards": cards, "canEdit": core.RoleCanEdit(doc.Role) && (a.Scope == nil || !a.Scope.ReadOnly),
	}}, nil
}

// pageLinks turns links between pages into addresses in Phoedox.
func pageLinks(ctx context.Context, project string) publish.Links {
	base := baseOf(ctx)
	return publish.Links{
		Page: func(proj, doc string) string {
			if proj == "" {
				proj = project
			}
			return base + "/p/" + url.PathEscape(proj) + "/d/" + url.PathEscape(doc)
		},
		PageRef: func(ref string) string {
			proj, doc, ok := strings.Cut(ref, "/")
			if !ok {
				proj, doc = project, ref
			}
			return base + "/p/" + url.PathEscape(proj) + "/d/" + url.PathEscape(doc)
		},
	}
}

func pageUIView(ctx context.Context, svc *core.Service, a core.Actor, ref, docRef string) (uiView, error) {
	p, err := svc.Project(ctx, a, ref)
	if err != nil {
		return uiView{}, err
	}
	doc, err := svc.Document(ctx, a, p.ID, docRef)
	if err != nil {
		return uiView{}, err
	}
	switch doc.Type {
	case store.DocBoard:
		return boardView(ctx, svc, a, p.ID, doc.ID, "")
	case store.DocApp:
		return appView(ctx, svc, a, p.ID, doc.ID)
	case store.DocMarkdown, store.DocADR:
	default:
		return uiView{}, errors.New("this document type has no uiView in the chat; share its link instead")
	}
	links := pageLinks(ctx, p.Slug)
	u := docURL(ctx, p.Slug, doc)
	canEdit := core.RoleCanEdit(doc.Role) && (a.Scope == nil || !a.Scope.ReadOnly)
	data := map[string]any{"project": projectInfo(p), "title": doc.Title, "url": u, "version": doc.Version, "canEdit": canEdit}
	var text string
	kind := core.ViewPage
	if doc.Type == store.DocADR {
		kind = core.ViewDecision
		var adr core.ADR
		_ = json.Unmarshal(doc.Content, &adr)
		md := func(s string) string {
			if strings.TrimSpace(s) == "" {
				return ""
			}
			return publish.Markdown(s, links)
		}
		opts := make([]map[string]any, len(adr.Options))
		for i, o := range adr.Options {
			opts[i] = map[string]any{"id": o.ID, "title": o.Title, "html": md(o.Description)}
		}
		chosen := adr.ChosenOptions
		if len(chosen) == 0 && adr.Chosen != "" {
			chosen = []string{adr.Chosen}
		}
		data["view"] = "decision"
		data["number"] = core.DecisionRef(doc.Number)
		data["status"] = adr.Status
		data["context"] = md(adr.Context)
		data["decision"] = md(adr.Decision)
		data["consequences"] = md(adr.Consequences)
		data["alternatives"] = md(adr.Alternatives)
		data["options"] = opts
		data["select"] = adr.Select
		data["chosen"] = chosen
		text = fmt.Sprintf("The decision %s %q (project %s, status %s) is shown to the person: %s", core.DecisionRef(doc.Number), doc.Title, p.Slug, adr.Status, u)
		if len(adr.Options) > 0 && adr.Status == "proposed" {
			text += "\nThe person can choose one of its options in the view; read the answer later with get_document."
		}
	} else {
		var content struct {
			Markdown string `json:"markdown"`
		}
		_ = json.Unmarshal(doc.Content, &content)
		data["view"] = "page"
		data["html"] = publish.Markdown(content.Markdown, links)
		data["tasks"] = len(core.TaskMarkers(content.Markdown))
		text = fmt.Sprintf("The page %q (project %s) is shown to the person: %s", doc.Title, p.Slug, u)
		if body := []rune(content.Markdown); len(body) > 0 {
			if len(body) > 4000 {
				body = append(body[:4000], []rune("\n…")...)
			}
			text += "\n\n" + string(body)
		}
	}
	tok, err := svc.SealView(ctx, a, p.ID, doc.ID, kind)
	if err != nil {
		return uiView{}, err
	}
	return uiView{Token: tok, Text: text, Data: data}, nil
}

func appView(ctx context.Context, svc *core.Service, a core.Actor, ref, appRef string) (uiView, error) {
	p, err := svc.Project(ctx, a, ref)
	if err != nil {
		return uiView{}, err
	}
	doc, err := svc.Document(ctx, a, p.ID, appRef)
	if err != nil {
		return uiView{}, err
	}
	if doc.Type != store.DocApp {
		return uiView{}, core.ErrNotFound
	}
	fr, err := svc.OpenAppInChat(ctx, a, p.ID, doc.ID)
	if err != nil {
		return uiView{}, err
	}
	frame := fr.URL
	if strings.HasPrefix(frame, "/") {
		frame = baseOf(ctx) + frame
	}
	u := docURL(ctx, p.Slug, doc)
	return uiView{Text: fmt.Sprintf("The app %q (project %s) runs in the chat: %s", doc.Title, p.Slug, u), Data: map[string]any{
		"view": "app", "project": projectInfo(p), "title": doc.Title, "url": u, "frame": frame, "isolated": fr.Isolated, "level": fr.Level,
	}}, nil
}

var (
	labelsOnce sync.Once
	labelsByLn map[string]map[string]string
)

// names gives the English and German names of kinds or relations
// (prefix "kind." or "rel."), as the web app shows them.
func names(prefix string, ids map[string]bool) map[string]map[string]string {
	labelsOnce.Do(func() {
		labelsByLn = map[string]map[string]string{}
		for _, ln := range []string{"en", "de"} {
			m := map[string]string{}
			_ = json.Unmarshal(resources.PublishLabels(ln), &m)
			labelsByLn[ln] = m
		}
	})
	out := map[string]map[string]string{}
	for id := range ids {
		n := map[string]string{}
		for ln, m := range labelsByLn {
			if l := m[prefix+id]; l != "" {
				n[ln] = l
			}
		}
		out[id] = n
	}
	return out
}

func graphView(ctx context.Context, svc *core.Service, a core.Actor, ref, entRef string, depth int) (uiView, error) {
	p, err := svc.Project(ctx, a, ref)
	if err != nil {
		return uiView{}, err
	}
	g, err := svc.ProjectGraph(ctx, a, p.ID)
	if err != nil {
		return uiView{}, err
	}
	byID := map[string]store.Entity{}
	for _, e := range g.Entities {
		byID[e.ID] = e
	}
	adj := map[string][]string{}
	for _, e := range g.Edges {
		adj[e.From] = append(adj[e.From], e.To)
		adj[e.To] = append(adj[e.To], e.From)
	}
	keep := map[string]bool{}
	focus := ""
	truncated := false
	if entRef != "" {
		var start store.Entity
		for _, e := range g.Entities {
			if e.ID == entRef || e.Slug == entRef || strings.EqualFold(e.Name, entRef) {
				start = e
				break
			}
		}
		if start.ID == "" {
			return uiView{}, core.ErrNotFound
		}
		focus = start.ID
		if depth != 2 {
			depth = 1
		}
		keep[start.ID] = true
		front := []string{start.ID}
		for d := 0; d < depth; d++ {
			var next []string
			for _, id := range front {
				for _, n := range adj[id] {
					if !keep[n] {
						if len(keep) >= maxGraph {
							truncated = true
							break
						}
						keep[n] = true
						next = append(next, n)
					}
				}
			}
			front = next
		}
	} else {
		ids := make([]string, 0, len(g.Entities))
		for _, e := range g.Entities {
			ids = append(ids, e.ID)
		}
		sort.SliceStable(ids, func(i, j int) bool { return len(adj[ids[i]]) > len(adj[ids[j]]) })
		if len(ids) > maxGraph {
			ids, truncated = ids[:maxGraph], true
		}
		for _, id := range ids {
			keep[id] = true
		}
	}
	base := baseOf(ctx) + "/p/" + p.Slug + "/e/"
	nodes := []map[string]any{}
	for _, e := range g.Entities {
		if keep[e.ID] {
			nodes = append(nodes, map[string]any{"id": e.ID, "slug": e.Slug, "name": e.Name, "kind": e.Kind, "url": base + e.Slug})
		}
	}
	edges := []map[string]any{}
	var lines []string
	for _, e := range g.Edges {
		if keep[e.From] && keep[e.To] {
			edges = append(edges, map[string]any{"from": e.From, "to": e.To, "rel": e.Rel})
			if len(lines) < 60 {
				lines = append(lines, byID[e.From].Name+" —"+e.Rel+"→ "+byID[e.To].Name)
			}
		}
	}
	kinds, rels := map[string]bool{}, map[string]bool{}
	for _, n := range nodes {
		kinds[n["kind"].(string)] = true
	}
	for _, e := range edges {
		rels[e["rel"].(string)] = true
	}
	text := fmt.Sprintf("The knowledge graph of project %s is shown to the person (%d entries, %d relations).", p.Slug, len(nodes), len(edges))
	if focus != "" {
		text = fmt.Sprintf("Entries around %q in project %s are shown to the person (%d entries, %d relations).", byID[focus].Name, p.Slug, len(nodes), len(edges))
	}
	if len(lines) > 0 {
		text += "\n" + strings.Join(lines, "\n")
	}
	return uiView{Text: text, Data: map[string]any{
		"view": "graph", "project": projectInfo(p), "title": p.Name, "url": baseOf(ctx) + "/p/" + p.Slug + "/graph",
		"nodes": nodes, "edges": edges, "focus": focus, "depth": depth, "truncated": truncated,
		"kindNames": names("kind.", kinds), "relNames": names("rel.", rels),
	}}, nil
}
