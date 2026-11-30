package core

import (
	"context"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

// Jan's answers of 2026-11-30 (ADR-0094): the organization's own binding
// text, run budgets inherited from instance and organization, and AI clients
// starting hand-offs only as the project allows.
func TestOrgInstructionsAndRunDefaults(t *testing.T) {
	ctx := context.Background()
	s, owner, member, _ := setup(t)
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	o, err := s.CreateOrg(ctx, admin, OrgInput{Name: "Firma", AdminEmail: "owner@x.de"})
	if err != nil {
		t.Fatal(err)
	}
	app, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Bestell-App", Org: &o.Slug})
	_ = s.SetMember(ctx, owner, app.Slug, member.User.Email, store.RoleEditor)

	if _, err := s.SetOrgAIInstructions(ctx, Actor{User: owner.User, Via: "mcp"}, o.Slug, "x"); err == nil {
		t.Fatal("AI client changed the organization's instructions")
	}
	if _, err := s.SetOrgAIInstructions(ctx, member, o.Slug, "x"); err == nil {
		t.Fatal("non-admin changed the organization's instructions")
	}
	if _, err := s.SetOrgAIInstructions(ctx, owner, o.Slug, "Always write tests.\nNo secrets in code."); err != nil {
		t.Fatal(err)
	}
	rules, _ := s.CreateDocument(ctx, owner, app.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Coding rules", Markdown: "Go 1.27."})
	org := BindingOrg
	if _, err := s.SetPageRules(ctx, owner, app.Slug, rules.Document.Slug, PageRulesInput{Binding: &org}); err != nil {
		t.Fatal(err)
	}
	oi, err := s.OrgAIInstructions(ctx, owner, o.Slug)
	if err != nil || !oi.CanEdit || oi.Text == "" || len(oi.Pages) != 1 || oi.Pages[0].Title != "Coding rules" || !strings.Contains(oi.Pages[0].URL, "/d/") {
		t.Fatalf("org instructions: %v %+v", err, oi)
	}
	in, err := s.ProjectInstructions(ctx, member, app.Slug)
	if err != nil || len(in.Pages) != 2 || in.Pages[0].Ref != "org" || !strings.HasPrefix(in.Markdown, "## Firma") || !strings.Contains(in.Markdown, "Always write tests.") {
		t.Fatalf("project instructions: %v %+v", err, in)
	}

	// Budgets: instance default, organization, project.
	sv, _ := s.HandoffSettings(ctx, owner, app.Slug)
	if sv.RunBudget != defaultRunBudget || sv.RunBudgetCents != 0 {
		t.Fatalf("default budget: %+v", sv.HandoffSettings)
	}
	thousand, zero, three := 1000, 0, 300
	if _, err := s.UpdateSettings(ctx, admin, SettingsPatch{RunBudgetCents: &thousand}); err != nil {
		t.Fatal(err)
	}
	if sv, _ = s.HandoffSettings(ctx, owner, app.Slug); sv.RunBudget != 1000 {
		t.Fatalf("instance budget: %d", sv.RunBudget)
	}
	if _, err := s.SetOrgRunDefaults(ctx, member, o.Slug, 2000); err == nil {
		t.Fatal("non-admin set the organization's budget")
	}
	if _, err := s.SetOrgRunDefaults(ctx, owner, o.Slug, 2000); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveHandoffSettings(ctx, owner, app.Slug, HandoffSettingsInput{Mode: "both", RunBudgetCents: &three}); err != nil {
		t.Fatal(err)
	}
	if sv, _ = s.HandoffSettings(ctx, owner, app.Slug); sv.RunBudget != 300 || sv.InheritedBudget != 2000 {
		t.Fatalf("project budget: %+v", sv)
	}
	if sv, _ = s.SaveHandoffSettings(ctx, owner, app.Slug, HandoffSettingsInput{Mode: "both", RunBudgetCents: &zero}); sv.RunBudget != 2000 {
		t.Fatalf("inherited budget: %+v", sv)
	}
	// Keeping the budget when the field is left out.
	if sv, _ = s.SaveHandoffSettings(ctx, owner, app.Slug, HandoffSettingsInput{Mode: "both"}); sv.RunBudgetCents != 0 || sv.AIStart != AIStartOff {
		t.Fatalf("kept values: %+v", sv.HandoffSettings)
	}
}

func TestAIStartsHandoff(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Claims", AIWriteMode: "direct"})
	if _, _, err := s.DB.UpsertEntity(ctx, store.Entity{ID: newID(), ProjectID: p.ID, Kind: "process", Slug: "claims", Name: "Claims", Attrs: store.JSON(`{}`), Source: "plugin"}); err != nil {
		t.Fatal(err)
	}
	mcp := Actor{User: owner.User, Via: "mcp"}
	start := func() (HandoffResult, error) {
		return s.CreateHandoff(ctx, mcp, p.Slug, HandoffInput{Entity: "claims"})
	}
	if _, err := start(); invalidKey(err) != "validation.handoff_people" {
		t.Fatalf("off: %v", err)
	}
	if _, err := s.SaveHandoffSettings(ctx, owner, p.Slug, HandoffSettingsInput{AIStart: "sometimes"}); invalidKey(err) != "validation.handoff_ai_start" {
		t.Fatalf("bad setting: %v", err)
	}
	if _, err := s.SaveHandoffSettings(ctx, owner, p.Slug, HandoffSettingsInput{AIStart: AIStartSuggest}); err != nil {
		t.Fatal(err)
	}
	res, err := start()
	if err != nil || res.Suggestion == nil || res.Suggestion.Op != "handoff.create" {
		t.Fatalf("suggest: %+v %v", res, err)
	}
	// Accepting starts it as the person who accepts: here it stops at the missing repository.
	if _, err := s.DecideSuggestion(ctx, owner, res.Suggestion.ID, true); invalidKey(err) != "validation.handoff_repo" {
		t.Fatalf("accepting the suggestion: %v", err)
	}
	// auto follows the project's AI write mode (direct here): no suggestion, it starts.
	if _, err := s.SaveHandoffSettings(ctx, owner, p.Slug, HandoffSettingsInput{AIStart: AIStartAuto}); err != nil {
		t.Fatal(err)
	}
	if res, err := start(); invalidKey(err) != "validation.handoff_repo" || res.Suggestion != nil {
		t.Fatalf("auto (direct project): %+v %v", res, err)
	}
	// A model the project does not have is refused.
	s.AI = &fakeAI{text: "x"}
	if _, _, err := s.runModel(ctx, mustProject(t, s, p.ID), "nobody/none"); invalidKey(err) != "validation.run_model" {
		t.Fatalf("unknown model: %v", err)
	}
	if m, _, err := s.runModel(ctx, mustProject(t, s, p.ID), ""); err != nil || m.Ref == "" {
		t.Fatalf("default model: %+v %v", m, err)
	}
}

func mustProject(t *testing.T, s *Service, id string) store.Project {
	t.Helper()
	p, err := s.DB.ProjectFor(context.Background(), id, "")
	if err != nil {
		t.Fatal(err)
	}
	return p
}
