package core

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

// Stage 5 of ADR-0094: screens linked to process steps, the brief for AI
// clients, approval through a proposed decision, and the hand-off showing it.
func TestPrototypeBriefAndApproval(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Claims"})
	if err != nil {
		t.Fatal(err)
	}
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	ent := func(kind, slug, name, attrs string) store.Entity {
		e, _, err := s.DB.UpsertEntity(ctx, store.Entity{ID: newID(), ProjectID: p.ID, Kind: kind, Slug: slug, Name: name, Attrs: store.JSON(attrs), Source: "plugin"})
		if err != nil {
			t.Fatal(err)
		}
		return e
	}
	link := func(from store.Entity, rel string, to store.Entity) {
		if _, err := s.DB.LinkEntities(ctx, store.Edge{ID: newID(), From: from.ID, Rel: rel, To: to.ID, Attrs: store.JSON("{}"), Source: "plugin"}); err != nil {
			t.Fatal(err)
		}
	}
	proc := ent("process", "claims", "Claims", `{}`)
	s1 := ent("process_step", "claims-report", "Report damage", `{"order":1,"step_type":"user_task"}`)
	s2 := ent("process_step", "claims-check", "Check claim", `{"order":2,"step_type":"user_task"}`)
	s3 := ent("process_step", "claims-pay", "Pay out", `{"order":3,"step_type":"service_task"}`)
	req := ent("requirement", "r1", "Consent", `{"number":"R1","text":"Ask for consent."}`)
	for _, st := range []store.Entity{s1, s2, s3} {
		link(st, relStepOf, proc)
	}
	link(s1, relFlowsTo, s2)
	link(s1, relSatisfies, req)

	mcp := Actor{User: owner.User, Via: "mcp"}
	b, err := s.ProcessBriefFor(ctx, mcp, p.Slug, "@claims")
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Steps) != 3 || b.Steps[0].Slug != "claims-report" || len(b.Steps[0].Requirements) != 1 || b.Steps[0].Next[0].Step != "claims-check" {
		t.Fatalf("steps: %+v", b.Steps)
	}
	// The service task needs no screen.
	if strings.Join(b.StepsWithoutScreen, ",") != "claims-report,claims-check" || len(b.Prototypes) != 0 || !strings.Contains(b.Guide, "draw_screens") {
		t.Fatalf("brief: %+v", b)
	}

	// The AI draws a screen for the first step.
	res, err := s.DrawScreens(ctx, owner, p.Slug, "", "Claims prototype", "Prototypes", ScreensInput{Prototype: "Claims", Screens: []ScreenInput{
		{Name: "Report damage", Entity: "@claims-report", Start: true}, {Name: "Thanks"}}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DrawScreens(ctx, owner, p.Slug, "", "", "", ScreensInput{Prototype: "X", Screens: []ScreenInput{{Name: "A", Entity: "Not A Slug"}}}); err == nil {
		t.Fatal("bad entity slug accepted")
	}
	board := res.Document.Slug
	b, _ = s.ProcessBriefFor(ctx, reader, p.Slug, "claims")
	if len(b.Prototypes) != 1 || b.Prototypes[0].Screens != 2 || b.Prototypes[0].Approval.Status != "none" || strings.Join(b.StepsWithoutScreen, ",") != "claims-check" ||
		len(b.Steps[0].Screens) != 1 || b.Steps[0].Screens[0].Screen != "Report damage" {
		t.Fatalf("after drawing: %+v", b)
	}

	// Approval: AI clients may ask, readers may not; asking twice returns the same decision.
	if _, err := s.RequestPrototypeApproval(ctx, reader, p.Slug, PrototypeApprovalInput{Document: board}); err == nil {
		t.Fatal("reader asked for approval")
	}
	// In projects where AI writes are suggestions, the AI's request is one too.
	if sug, err := s.RequestPrototypeApproval(ctx, mcp, p.Slug, PrototypeApprovalInput{Document: board}); err != nil || sug.Applied || sug.Suggestion == nil {
		t.Fatalf("AI request: %+v %v", sug, err)
	}
	ask, err := s.RequestPrototypeApproval(ctx, owner, p.Slug, PrototypeApprovalInput{Document: board, Note: "First draft."})
	if err != nil || !ask.Applied {
		t.Fatalf("approval request: %+v %v", ask, err)
	}
	again, _ := s.RequestPrototypeApproval(ctx, owner, p.Slug, PrototypeApprovalInput{Document: board})
	if again.Document == nil || again.Document.ID != ask.Document.ID {
		t.Fatalf("second request made a new decision: %+v", again.Document)
	}
	var adr ADR
	_ = json.Unmarshal(ask.Document.Content, &adr)
	if adr.Status != "proposed" || len(adr.Options) != 2 || adr.Options[0].ID != approveOption || !strings.Contains(adr.Context, "First draft.") || !strings.HasPrefix(ask.Document.ExtRef, "proto:") {
		t.Fatalf("decision: %+v %q", adr, ask.Document.ExtRef)
	}
	b, _ = s.ProcessBriefFor(ctx, owner, p.Slug, "claims")
	if b.Prototypes[0].Approval.Status != "pending" {
		t.Fatalf("pending: %+v", b.Prototypes[0].Approval)
	}

	// Needs changes, then a new version is asked and approved.
	if _, err := s.Decide(ctx, owner, p.Slug, ask.Document.Slug, DecideInput{Choice: changesOption, Comment: "Bigger button"}); err != nil {
		t.Fatal(err)
	}
	b, _ = s.ProcessBriefFor(ctx, owner, p.Slug, "claims")
	if ap := b.Prototypes[0].Approval; ap.Status != "changes" || ap.Comment != "Bigger button" {
		t.Fatalf("changes: %+v", ap)
	}
	if _, err := s.DrawScreens(ctx, owner, p.Slug, board, "", "", ScreensInput{Prototype: "Claims", Screens: []ScreenInput{{Name: "Report damage"}}}); err != nil {
		t.Fatal(err)
	}
	ask2, err := s.RequestPrototypeApproval(ctx, owner, p.Slug, PrototypeApprovalInput{Document: board})
	if err != nil || ask2.Document.ID == ask.Document.ID {
		t.Fatalf("second round: %v", err)
	}
	if _, err := s.Decide(ctx, owner, p.Slug, ask2.Document.Slug, DecideInput{Choice: approveOption}); err != nil {
		t.Fatal(err)
	}
	b, _ = s.ProcessBriefFor(ctx, owner, p.Slug, "claims")
	if b.Prototypes[0].Approval.Status != "approved" || len(b.Steps[0].Screens) != 1 {
		t.Fatalf("approved (screen keeps its step on redraw): %+v %+v", b.Prototypes[0].Approval, b.Steps[0].Screens)
	}
	hr, err := s.CreateHandoff(ctx, owner, p.Slug, HandoffInput{Entity: "claims", DryRun: true})
	if err != nil || hr.Package.Approved != 1 || !strings.Contains(hr.Package.Markdown, "**approved** in version") || !strings.Contains(hr.Package.Markdown, "| Report damage |") {
		t.Fatalf("hand-off: %v %d\n%s", err, hr.Package.Approved, hr.Package.Markdown)
	}

	// Changing the board after approval makes it outdated.
	if _, err := s.DrawScreens(ctx, owner, p.Slug, board, "", "", ScreensInput{Prototype: "Claims", Screens: []ScreenInput{{Name: "Thanks", Fill: "#ffeeee"}}}); err != nil {
		t.Fatal(err)
	}
	b, _ = s.ProcessBriefFor(ctx, owner, p.Slug, "claims")
	if b.Prototypes[0].Approval.Status != "outdated" {
		t.Fatalf("outdated: %+v", b.Prototypes[0].Approval)
	}
}
