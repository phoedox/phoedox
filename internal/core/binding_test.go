package core

import (
	"context"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

// Binding instructions (ADR-0094): owners bind their project, organization
// admins the organization; AI clients cannot; the text reaches AI clients,
// the AI chat and AGENTS.md.
func TestBindingInstructions(t *testing.T) {
	ctx := context.Background()
	s, owner, member, _ := setup(t)
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	o, err := s.CreateOrg(ctx, admin, OrgInput{Name: "Firma", AdminEmail: "owner@x.de"})
	if err != nil {
		t.Fatal(err)
	}
	handbook, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Handbuch", Org: &o.Slug})
	app, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Bestell-App", Org: &o.Slug})
	_ = s.SetMember(ctx, owner, app.Slug, member.User.Email, store.RoleEditor)
	rules, _ := s.CreateDocument(ctx, owner, handbook.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Coding rules", Markdown: "Use Go 1.27. Never store passwords in plain text."})
	local, _ := s.CreateDocument(ctx, owner, app.Slug, DocumentInput{Type: store.DocMarkdown, Title: "App rules", Markdown: "All texts in German and English."})
	org, proj := BindingOrg, BindingProject
	if _, err := s.SetPageRules(ctx, Actor{User: owner.User, Via: "mcp"}, handbook.Slug, rules.Document.Slug, PageRulesInput{Binding: &org}); err == nil {
		t.Fatal("AI clients cannot bind")
	}
	if _, err := s.SetPageRules(ctx, member, app.Slug, local.Document.Slug, PageRulesInput{Binding: &proj}); err == nil {
		t.Fatal("editors cannot bind")
	}
	if _, err := s.SetPageRules(ctx, owner, handbook.Slug, rules.Document.Slug, PageRulesInput{Binding: &org}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetPageRules(ctx, owner, app.Slug, local.Document.Slug, PageRulesInput{Binding: &proj}); err != nil {
		t.Fatal(err)
	}
	// The member of the app project gets both, though they cannot open the handbook.
	in, err := s.ProjectInstructions(ctx, member, app.Slug)
	if err != nil || len(in.Pages) != 2 || in.Pages[0].Scope != BindingOrg || !strings.Contains(in.Markdown, "Never store passwords") || !strings.Contains(in.Markdown, "German and English") {
		t.Fatalf("instructions: %v %+v", err, in)
	}
	if _, err := s.Document(ctx, member, handbook.Slug, rules.Document.Slug); err == nil {
		t.Fatal("the handbook itself stays closed")
	}
	md, err := s.AgentsFile(ctx, member, app.Slug)
	if err != nil || !strings.HasPrefix(md, "# Instructions for AI agents – Bestell-App") || !strings.Contains(md, "Never store passwords") {
		t.Fatalf("AGENTS.md: %v\n%s", err, md)
	}
	// Projects outside the organization do not get them.
	other, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Privat"})
	if in, _ := s.ProjectInstructions(ctx, owner, other.Slug); len(in.Pages) != 0 {
		t.Fatalf("other project: %+v", in)
	}
	// Personal projects cannot bind an organization.
	pd, _ := s.CreateDocument(ctx, owner, other.Slug, DocumentInput{Type: store.DocMarkdown, Title: "X", Markdown: "x"})
	if _, err := s.SetPageRules(ctx, owner, other.Slug, pd.Document.Slug, PageRulesInput{Binding: &org}); invalidKey(err) != "validation.binding_org" {
		t.Fatalf("personal project: %v", err)
	}
	off := ""
	if _, err := s.SetPageRules(ctx, owner, handbook.Slug, rules.Document.Slug, PageRulesInput{Binding: &off}); err != nil {
		t.Fatal(err)
	}
	if in, _ := s.ProjectInstructions(ctx, member, app.Slug); len(in.Pages) != 1 {
		t.Fatalf("after unbinding: %+v", in.Pages)
	}
}

// instructions.changed fires for every project whose instructions really
// change: binding pages of the project, organization-wide pages from other
// projects, the binding flag and the organization's text; other edits and
// review dates do not count.
func TestInstructionsChanged(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	o, err := s.CreateOrg(ctx, admin, OrgInput{Name: "Firma", AdminEmail: "owner@x.de"})
	if err != nil {
		t.Fatal(err)
	}
	handbook, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Handbuch", Org: &o.Slug})
	app, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Bestell-App", Org: &o.Slug})
	changes := func(p store.Project) int {
		t.Helper()
		ev, err := s.DB.Events(ctx, store.EventFilter{ProjectID: p.ID, Kind: "instructions.change"})
		if err != nil {
			t.Fatal(err)
		}
		return len(ev)
	}
	rules, _ := s.CreateDocument(ctx, owner, handbook.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Coding rules", Markdown: "Use Go."})
	notes, _ := s.CreateDocument(ctx, owner, app.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Notes", Markdown: "x"})
	if changes(app) != 0 || changes(handbook) != 0 {
		t.Fatal("no binding pages yet")
	}
	org := BindingOrg
	if _, err := s.SetPageRules(ctx, owner, handbook.Slug, rules.Document.Slug, PageRulesInput{Binding: &org}); err != nil {
		t.Fatal(err)
	}
	if changes(app) != 1 || changes(handbook) != 1 {
		t.Fatalf("binding an organization page: app %d, handbook %d", changes(app), changes(handbook))
	}
	before, _ := s.ProjectInstructions(ctx, owner, app.Slug)
	text := "Use Go 1.27."
	if _, err := s.UpdateDocument(ctx, owner, handbook.Slug, rules.Document.Slug, DocumentPatch{Markdown: &text}); err != nil {
		t.Fatal(err)
	}
	if changes(app) != 2 {
		t.Fatalf("changing the organization page: %d", changes(app))
	}
	after, _ := s.ProjectInstructions(ctx, owner, app.Slug)
	if before.Hash == after.Hash || after.Hash == "" {
		t.Fatalf("hash: %q → %q", before.Hash, after.Hash)
	}
	// unrelated page and review date: nothing
	other := "y"
	if _, err := s.UpdateDocument(ctx, owner, app.Slug, notes.Document.Slug, DocumentPatch{Markdown: &other}); err != nil {
		t.Fatal(err)
	}
	days := 30
	if _, err := s.SetPageRules(ctx, owner, handbook.Slug, rules.Document.Slug, PageRulesInput{ReviewDays: &days}); err != nil {
		t.Fatal(err)
	}
	if changes(app) != 2 {
		t.Fatalf("unrelated edits: %d", changes(app))
	}
	// the organization's own text
	if _, err := s.SetOrgAIInstructions(ctx, owner, o.Slug, "Be kind."); err != nil {
		t.Fatal(err)
	}
	if changes(app) != 3 || changes(handbook) != 3 {
		t.Fatalf("organization text: app %d, handbook %d", changes(app), changes(handbook))
	}
	// unbinding
	off := ""
	if _, err := s.SetPageRules(ctx, owner, handbook.Slug, rules.Document.Slug, PageRulesInput{Binding: &off}); err != nil {
		t.Fatal(err)
	}
	if changes(app) != 4 {
		t.Fatalf("unbinding: %d", changes(app))
	}
}
