package core

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/phoedox/phoedox/internal/store"
	"github.com/phoedox/phoedox/resources"
)

// From process to prototype (ADR-0094, stage 5): AI clients draw a
// clickable prototype with one screen per process step (draw_screens with
// entity = the step), people review it with comments, the AI revises it,
// and a person approves a version through a proposed decision with the
// options "Approve" and "Needs changes". The hand-off lists the screens with
// their approval.

// ProcessStep is a step of a process as the brief and the package see it.
type ProcessStep struct {
	Slug         string        `json:"slug"`
	Name         string        `json:"name"`
	Type         string        `json:"type,omitempty"`
	Order        float64       `json:"order,omitempty"`
	Description  string        `json:"description,omitempty"`
	Roles        []string      `json:"roles,omitempty"`
	Systems      []string      `json:"systems,omitempty"`
	Next         []ProcessNext `json:"next,omitempty"`
	Requirements []string      `json:"requirements,omitempty"` // slugs
	Screens      []ScreenRef   `json:"screens,omitempty"`
}

// ProcessNext is a flow to the following step.
type ProcessNext struct {
	Step  string `json:"step"`
	Name  string `json:"name"`
	Label string `json:"label,omitempty"`
}

// ProcessRequirement is a requirement the process or one of its steps satisfies.
type ProcessRequirement struct {
	Slug       string   `json:"slug"`
	Number     string   `json:"number,omitempty"`
	Text       string   `json:"text"`
	Level      string   `json:"level,omitempty"`
	Regulation string   `json:"regulation,omitempty"`
	Steps      []string `json:"steps,omitempty"` // names of the steps that satisfy it
}

// ScreenRef is a screen of a prototype linked to an entry.
type ScreenRef struct {
	Document string `json:"document"`
	Screen   string `json:"screen"`
}

// PrototypeApproval is where a prototype whiteboard stands.
type PrototypeApproval struct {
	// Status: none (never asked), pending, approved, changes (needs
	// changes) or outdated (approved, but changed since).
	Status   string `json:"status"`
	Version  int    `json:"version,omitempty"`  // the version asked about
	Decision string `json:"decision,omitempty"` // ADR-0012
	Slug     string `json:"decisionSlug,omitempty"`
	Comment  string `json:"comment,omitempty"` // of the last answer
}

// PrototypeInfo is a whiteboard with screens for the process.
type PrototypeInfo struct {
	Document     string            `json:"document"`
	ID           string            `json:"id"`
	Title        string            `json:"title"`
	URL          string            `json:"url"`
	Version      int               `json:"version"`
	Screens      int               `json:"screens"`
	OpenComments int               `json:"openComments"`
	Approval     PrototypeApproval `json:"approval"`
}

// ProcessBrief is what an AI client needs to prototype a process.
type ProcessBrief struct {
	Process struct {
		Slug        string `json:"slug"`
		Name        string `json:"name"`
		Kind        string `json:"kind"`
		Description string `json:"description,omitempty"`
		URL         string `json:"url"`
	} `json:"process"`
	Steps        []ProcessStep        `json:"steps"`
	Requirements []ProcessRequirement `json:"requirements"`
	Related      []string             `json:"related,omitempty"`
	Pages        []string             `json:"pages,omitempty"`
	Prototypes   []PrototypeInfo      `json:"prototypes"`
	// StepsWithoutScreen are steps people work in (tasks) that no screen shows yet.
	StepsWithoutScreen []string     `json:"stepsWithoutScreen,omitempty"`
	Binding            Instructions `json:"bindingInstructions"`
	Guide              string       `json:"guide"`
}

// processData is a process read from the graph.
type processData struct {
	entity  store.Entity
	steps   []*ProcessStep
	reqs    []*ProcessRequirement
	related []string
	screens []store.Document // whiteboards and apps that mention the process or a step
	pages   []store.Document // pages and decisions that mention them
}

func (s *Service) loadProcess(ctx context.Context, p store.Project, e store.Entity) (processData, error) {
	out := processData{entity: e}
	edges, err := s.DB.EdgesOf(ctx, e.ID)
	if err != nil {
		return out, err
	}
	load := func(id string) (store.Entity, bool) {
		x, err := s.DB.GetEntity(ctx, p.ID, id)
		return x, err == nil
	}
	steps := map[string]*ProcessStep{}
	stepIDs := map[string]string{} // slug -> id
	reqs := map[string]*ProcessRequirement{}
	addReq := func(id, step string) string {
		r := reqs[id]
		if r == nil {
			x, ok := load(id)
			if !ok {
				return ""
			}
			r = &ProcessRequirement{Slug: x.Slug, Number: jsonAttr(x.Attrs, "number"), Text: jsonAttr(x.Attrs, "text"), Level: jsonAttr(x.Attrs, "level")}
			if r.Text == "" {
				r.Text = x.Name
			}
			r.Text = strings.Join(strings.Fields(r.Text), " ")
			if redges, err := s.DB.EdgesOf(ctx, x.ID); err == nil {
				for _, re := range redges {
					if re.Rel == relRequirementOf && re.From == x.ID {
						r.Regulation = re.ToName
					}
				}
			}
			reqs[id] = r
		}
		if step != "" && !slices.Contains(r.Steps, step) {
			r.Steps = append(r.Steps, step)
		}
		return r.Slug
	}
	for _, ed := range edges {
		switch {
		case ed.Rel == relStepOf && ed.To == e.ID:
			if x, ok := load(ed.From); ok {
				steps[x.ID] = &ProcessStep{Slug: x.Slug, Name: x.Name, Type: jsonAttr(x.Attrs, "step_type"), Order: jsonAttrNum(x.Attrs, "order"), Description: jsonAttr(x.Attrs, "description")}
				stepIDs[x.Slug] = x.ID
			}
		case ed.Rel == relSatisfies && ed.From == e.ID:
			addReq(ed.To, "")
		case ed.From == e.ID:
			out.related = append(out.related, fmt.Sprintf("- %s → %s (%s)", ed.Rel, ed.ToName, ed.ToKind))
		default:
			out.related = append(out.related, fmt.Sprintf("- %s (%s) %s → this", ed.FromName, ed.FromKind, ed.Rel))
		}
	}
	for id, st := range steps {
		sedges, err := s.DB.EdgesOf(ctx, id)
		if err != nil {
			return out, err
		}
		for _, ed := range sedges {
			if ed.From != id {
				continue
			}
			switch ed.Rel {
			case relPerformedBy:
				st.Roles = append(st.Roles, ed.ToName)
			case relUsesSystem:
				st.Systems = append(st.Systems, ed.ToName)
			case relFlowsTo:
				n := ProcessNext{Step: ed.ToSlug, Name: ed.ToName, Label: jsonAttr(ed.Attrs, "label")}
				if n.Label == "" {
					n.Label = jsonAttr(ed.Attrs, "condition")
				}
				st.Next = append(st.Next, n)
			case relSatisfies:
				if slug := addReq(ed.To, st.Name); slug != "" {
					st.Requirements = append(st.Requirements, slug)
				}
			}
		}
	}
	for _, st := range steps {
		out.steps = append(out.steps, st)
	}
	slices.SortFunc(out.steps, func(a, b *ProcessStep) int {
		if a.Order != b.Order {
			if a.Order < b.Order {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	for _, r := range reqs {
		out.reqs = append(out.reqs, r)
	}
	slices.SortFunc(out.reqs, func(a, b *ProcessRequirement) int {
		if c := strings.Compare(a.Regulation, b.Regulation); c != 0 {
			return c
		}
		if c := strings.Compare(a.Number, b.Number); c != 0 {
			return c
		}
		return strings.Compare(a.Text, b.Text)
	})
	seen := map[string]bool{}
	ids := []string{e.ID}
	for _, st := range out.steps {
		ids = append(ids, stepIDs[st.Slug])
	}
	for _, id := range ids {
		docs, err := s.DB.DocumentsMentioning(ctx, id)
		if err != nil {
			return out, err
		}
		for _, d := range docs {
			if seen[d.ID] {
				continue
			}
			seen[d.ID] = true
			switch d.Type {
			case store.DocWhiteboard, store.DocApp:
				out.screens = append(out.screens, d)
			case store.DocMarkdown, store.DocADR:
				out.pages = append(out.pages, d)
			}
		}
	}
	slices.Sort(out.related)
	if len(out.related) > 40 {
		out.related = out.related[:40]
	}
	return out, nil
}

// prototypes reads the whiteboards with screens: which screen shows which
// entry, open comments and the approval.
func (s *Service) prototypes(ctx context.Context, p store.Project, pd processData) ([]PrototypeInfo, error) {
	bySlug := map[string]*ProcessStep{}
	for _, st := range pd.steps {
		bySlug[st.Slug] = st
	}
	decisions, err := s.DB.ListDocuments(ctx, p.ID, store.DocFilter{Type: store.DocADR, WithContent: true})
	if err != nil {
		return nil, err
	}
	out := []PrototypeInfo{}
	for _, d := range pd.screens {
		if d.Type != store.DocWhiteboard {
			continue
		}
		full, err := s.DB.GetDocument(ctx, p.ID, d.ID)
		if err != nil {
			continue
		}
		wb, err := WhiteboardOf(full)
		if err != nil {
			continue
		}
		info := PrototypeInfo{Document: d.Slug, ID: d.ID, Title: d.Title, URL: s.absLink("/p/" + p.Slug + "/d/" + d.Slug), Version: full.Version}
		for _, el := range wb.Elements {
			if el.Screen == nil {
				continue
			}
			info.Screens++
			if st := bySlug[el.Entity]; st != nil {
				st.Screens = append(st.Screens, ScreenRef{Document: d.Slug, Screen: el.Text})
			}
		}
		for _, c := range wb.Comments {
			if !c.Resolved {
				info.OpenComments++
			}
		}
		if info.Screens == 0 {
			continue
		}
		info.Approval = prototypeApproval(decisions, full)
		out = append(out, info)
	}
	return out, nil
}

// protoRef is the own number of an approval decision.
func protoRef(docID string, version int) string {
	return "proto:" + docID + ":v" + strconv.Itoa(version)
}

// prototypeApproval finds the newest approval decision of a whiteboard.
func prototypeApproval(decisions []store.Document, wb store.Document) PrototypeApproval {
	prefix := "proto:" + wb.ID + ":v"
	var best store.Document
	bestV := -1
	for _, d := range decisions {
		if !strings.HasPrefix(d.ExtRef, prefix) {
			continue
		}
		vs, _, _ := strings.Cut(strings.TrimPrefix(d.ExtRef, prefix), ".")
		v, err := strconv.Atoi(vs)
		if err != nil {
			continue
		}
		if v > bestV || (v == bestV && d.Number > best.Number) {
			best, bestV = d, v
		}
	}
	if bestV < 0 {
		return PrototypeApproval{Status: "none"}
	}
	var adr ADR
	_ = json.Unmarshal(best.Content, &adr)
	ap := PrototypeApproval{Version: bestV, Decision: fmt.Sprintf("ADR-%04d", best.Number), Slug: best.Slug}
	if n := len(adr.Responses); n > 0 {
		ap.Comment = adr.Responses[n-1].Comment
	}
	switch {
	case adr.Status == "proposed":
		ap.Status = "pending"
	case adr.Status == "accepted" && adr.Chosen == approveOption && wb.Version > bestV:
		ap.Status = "outdated"
	case adr.Status == "accepted" && adr.Chosen == approveOption:
		ap.Status = "approved"
	case adr.Status == "accepted":
		ap.Status = "changes"
	default:
		ap.Status = "none" // rejected or superseded: ask again
	}
	return ap
}

const (
	approveOption = "approve"
	changesOption = "changes"
)

// ProcessBriefFor reads a process for prototyping (editors; AI clients too).
func (s *Service) ProcessBriefFor(ctx context.Context, a Actor, ref, entRef string) (ProcessBrief, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return ProcessBrief{}, err
	}
	e, err := s.DB.GetEntity(ctx, p.ID, strings.TrimPrefix(strings.TrimSpace(entRef), "@"))
	if err != nil {
		return ProcessBrief{}, err
	}
	pd, err := s.loadProcess(ctx, p, e)
	if err != nil {
		return ProcessBrief{}, err
	}
	var b ProcessBrief
	b.Process.Slug, b.Process.Name, b.Process.Kind = e.Slug, e.Name, e.Kind
	b.Process.Description = jsonAttr(e.Attrs, "description")
	b.Process.URL = s.absLink("/p/" + p.Slug + "/e/" + e.Slug)
	if b.Prototypes, err = s.prototypes(ctx, p, pd); err != nil {
		return b, err
	}
	b.Steps = []ProcessStep{}
	for _, st := range pd.steps {
		b.Steps = append(b.Steps, *st)
		if len(st.Screens) == 0 && peopleStep(st.Type) {
			b.StepsWithoutScreen = append(b.StepsWithoutScreen, st.Slug)
		}
	}
	b.Requirements = []ProcessRequirement{}
	for _, r := range pd.reqs {
		b.Requirements = append(b.Requirements, *r)
	}
	b.Related = pd.related
	for _, d := range pd.pages {
		b.Pages = append(b.Pages, fmt.Sprintf("[[%s]] %s", d.Slug, d.Title))
	}
	if b.Binding, err = s.bindingInstructions(ctx, p); err != nil {
		return b, err
	}
	b.Guide = resources.Prompt("prototype-brief")
	return b, nil
}

// peopleStep tells whether people work in a step (and so see a screen):
// tasks of BPMN except service, script and send/receive tasks.
func peopleStep(typ string) bool {
	switch typ {
	case "user_task", "manual_task", "task", "subprocess", "call_activity", "":
		return true
	}
	return false
}

// PrototypeApprovalInput asks people to approve a prototype whiteboard.
type PrototypeApprovalInput struct {
	Document string `json:"document"`
	Note     string `json:"note,omitempty"` // what changed, what to look at
}

// RequestPrototypeApproval creates a proposed decision "Approve version N
// / Needs changes" for a whiteboard with screens (editors; AI clients may
// ask, only people decide). A pending request for an older version is
// superseded; one for the same version is returned as it is.
func (s *Service) RequestPrototypeApproval(ctx context.Context, a Actor, ref string, in PrototypeApprovalInput) (DocResult, error) {
	p, doc, err := s.docAccess(ctx, a, ref, in.Document, store.RoleEditor)
	if err != nil {
		return DocResult{}, err
	}
	wb, err := WhiteboardOf(doc)
	if err != nil {
		return DocResult{}, err
	}
	screens := 0
	for _, el := range wb.Elements {
		if el.Screen != nil {
			screens++
		}
	}
	if screens == 0 {
		return DocResult{}, invalid("validation.prototype_none", nil, "the whiteboard has no screens to approve")
	}
	if len([]rune(in.Note)) > 4000 {
		return DocResult{}, invalid("validation.too_long", map[string]any{"field": "note", "max": 4000}, "the note is too long")
	}
	decisions, err := s.DB.ListDocuments(ctx, p.ID, store.DocFilter{Type: store.DocADR, WithContent: true})
	if err != nil {
		return DocResult{}, err
	}
	cur := prototypeApproval(decisions, doc)
	if cur.Status == "pending" && cur.Version == doc.Version {
		d, err := s.DB.GetDocument(ctx, p.ID, cur.Slug)
		return DocResult{Applied: true, Document: &d}, err
	}
	extRef := protoRef(doc.ID, doc.Version)
	for i := 2; ; i++ {
		if _, err := s.DB.DocumentByExtRef(ctx, p.ID, extRef); err != nil {
			break
		}
		extRef = protoRef(doc.ID, doc.Version) + "." + strconv.Itoa(i)
	}
	link := "[[" + doc.Slug + "]]"
	vars := map[string]string{"board": link, "title": doc.Title, "version": strconv.Itoa(doc.Version), "screens": strconv.Itoa(screens),
		"note": strings.TrimSpace(in.Note), "url": s.absLink("/p/" + p.Slug + "/d/" + doc.Slug)}
	tpl := resources.Prompt("prototype-approval")
	part := func(name string) string { return strings.TrimSpace(fillSections(sectionOf(tpl, name), vars)) }
	adr := ADR{Status: "proposed", Context: part("context"), Options: []ADROption{
		{ID: approveOption, Title: part("approve"), Description: part("approve description")},
		{ID: changesOption, Title: part("changes"), Description: part("changes description")},
	}}
	if cur.Status == "pending" {
		adr.Supersedes = cur.Slug
	}
	// Where the project keeps its decisions.
	category := "Decisions"
	for _, d := range decisions {
		if d.Category != "" && d.Number > 0 {
			category = d.Category
		}
	}
	return s.CreateDocument(ctx, a, p.Slug, DocumentInput{Type: store.DocADR, Title: part("title"), Category: category, ExtRef: extRef, ADR: &adr})
}
