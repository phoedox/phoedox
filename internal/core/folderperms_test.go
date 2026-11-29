package core

import (
	"context"
	"testing"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

func TestFolderPermissions(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, guest := setup(t)
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	o, err := s.CreateOrg(ctx, admin, OrgInput{Name: "Firma", AdminEmail: "owner@x.de"})
	if err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Intranet", Org: &o.Slug})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleEditor)
	mk := func(title, cat string) string {
		d, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: title, Category: cat, Markdown: title + " text"})
		if err != nil {
			t.Fatal(err)
		}
		return d.Document.Slug
	}
	pub := mk("Handbook", "General")
	salary := mk("Salaries", "HR")
	review := mk("Reviews", "HR/Reviews")
	open := mk("Holidays", "HR/Public")
	visible := func(a Actor) map[string]bool {
		docs, err := s.Documents(ctx, a, p.Slug, store.DocFilter{})
		if err != nil {
			return map[string]bool{}
		}
		out := map[string]bool{}
		for _, d := range docs {
			out[d.Slug] = true
		}
		return out
	}

	// Setting rules is an enterprise feature; owners only.
	rule := func(a Actor, in FolderRuleInput) error { _, err := s.SetFolderRule(ctx, a, p.Slug, in); return err }
	if err := rule(owner, FolderRuleInput{Folder: "HR", Role: "none"}); invalidKey(err) != "validation.enterprise_feature" {
		t.Fatalf("no license: %v", err)
	}
	s.PaidFeatures = map[string]time.Time{FeatureFolderPermissions: time.Now().Add(time.Hour)}
	if err := rule(reader, FolderRuleInput{Folder: "HR", Role: "none"}); err == nil {
		t.Fatal("editors cannot set rules")
	}
	if err := rule(owner, FolderRuleInput{Folder: "HR", Role: "boss"}); invalidKey(err) != "validation.folder_rule_role" {
		t.Fatalf("role: %v", err)
	}
	// HR is closed for everyone, its public sub-folder open again (deepest wins).
	for _, in := range []FolderRuleInput{{Folder: "HR", Role: "none"}, {Folder: "/HR/Public/", Role: "reader"}} {
		if err := rule(owner, in); err != nil {
			t.Fatal(err)
		}
	}
	v := visible(reader)
	if !v[pub] || v[salary] || v[review] || !v[open] {
		t.Fatalf("editor sees %v", v)
	}
	if _, err := s.Document(ctx, reader, p.Slug, salary); err != ErrNotFound {
		t.Fatalf("closed page: %v", err)
	}
	// The open sub-folder is read-only for the editor: the folder rule replaces the project role.
	text := "changed"
	if _, err := s.UpdateDocument(ctx, reader, p.Slug, open, DocumentPatch{Markdown: &text}); err != ErrForbidden {
		t.Fatalf("read-only folder: %v", err)
	}
	if _, err := s.CreateDocument(ctx, reader, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Sneak", Category: "HR", Markdown: "x"}); err != ErrForbidden {
		t.Fatalf("create in closed folder: %v", err)
	}
	if _, err := s.UpdateDocument(ctx, reader, p.Slug, pub, DocumentPatch{Category: ptr("HR/Public")}); err != ErrForbidden {
		t.Fatalf("move into read-only folder: %v", err)
	}
	// Search hides closed pages too.
	hits, _ := s.Search(ctx, reader, "Salaries", p.Slug, 10)
	for _, h := range hits {
		if h.ID != "" && h.Title == "Salaries" {
			t.Fatalf("search shows a closed page: %+v", h)
		}
	}
	// A person's own rule wins over the rule for everyone; owners see all.
	if err := rule(owner, FolderRuleInput{Folder: "HR", Email: reader.User.Email, Role: "editor"}); err != nil {
		t.Fatal(err)
	}
	if v := visible(reader); !v[salary] || !v[review] {
		t.Fatalf("own rule: %v", v)
	}
	if _, err := s.UpdateDocument(ctx, reader, p.Slug, salary, DocumentPatch{Markdown: &text}); err != nil {
		t.Fatalf("editor in HR: %v", err)
	}
	if v := visible(owner); len(v) != 4 {
		t.Fatalf("owner: %v", v)
	}
	// Someone outside the project with a folder rule sees just that folder.
	if v := visible(guest); len(v) != 0 {
		t.Fatalf("guest before: %v", v)
	}
	if err := rule(owner, FolderRuleInput{Folder: "General", Email: guest.User.Email, Role: "reader"}); err != nil {
		t.Fatal(err)
	}
	if v := visible(guest); len(v) != 1 || !v[pub] {
		t.Fatalf("guest: %v", v)
	}
	// Rules follow a renamed folder; removing works without the feature.
	if err := s.RenameCategoryNames(ctx, owner, p.Slug, "HR", "People"); err != nil {
		t.Fatal(err)
	}
	rs, _ := s.FolderRules(ctx, owner, p.Slug, "People")
	if len(rs.Rules) != 2 || !rs.Available {
		t.Fatalf("moved rules: %+v", rs)
	}
	s.PaidFeatures = nil
	if err := rule(owner, FolderRuleInput{Folder: "People", Email: reader.User.Email}); err != nil {
		t.Fatalf("remove without feature: %v", err)
	}
}
