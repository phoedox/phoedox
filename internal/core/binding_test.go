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
