package core

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

func TestProjectDefaults(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)

	// Without defaults nothing changes.
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Plain"})
	if len(p.Features) != 0 || p.CommentsOff || p.AIWriteMode != AISuggest {
		t.Fatalf("plain: %+v", p)
	}

	// Personal defaults: checked, only in person.
	if _, err := s.SetMyProjectDefaults(ctx, owner, ProjectDefaults{Visibility: store.VisibilityOrg}); invalidKey(err) != "validation.visibility_org" {
		t.Fatalf("org visibility without organization: %v", err)
	}
	if _, err := s.SetMyProjectDefaults(ctx, owner, ProjectDefaults{Features: []string{"rack"}}); invalidKey(err) != "validation.feature" {
		t.Fatalf("unknown tab: %v", err)
	}
	if _, err := s.SetMyProjectDefaults(ctx, Actor{User: owner.User, Via: "mcp"}, ProjectDefaults{AIWriteMode: AIDirect}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("AI clients must not set defaults: %v", err)
	}
	v, err := s.SetMyProjectDefaults(ctx, owner, ProjectDefaults{Features: []string{"files", "decisions"}, CommentsOff: true, AIWriteMode: AIRead, MainLocale: "en", Locales: []string{"de"}})
	if err != nil || !v.Set || !slices.Equal(v.Defaults.Features, []string{"decisions", "files"}) {
		t.Fatalf("set: %v %+v", err, v)
	}

	p, err = s.CreateProject(ctx, owner, ProjectInput{Name: "With defaults"})
	if err != nil || !slices.Equal(p.Features, []string{"decisions", "files"}) || !p.CommentsOff || p.AttachmentsOff || p.AIWriteMode != AIRead || p.MainLocale != "en" || !slices.Equal(p.Locales, []string{"de"}) {
		t.Fatalf("defaults applied: %v %+v", err, p)
	}
	// What the call asks for wins; tabs of a template or an AI client add up.
	off := false
	p, _ = s.CreateProject(ctx, owner, ProjectInput{Name: "Explicit", CommentsOff: &off, AIWriteMode: AIDirect})
	if p.CommentsOff || p.AIWriteMode != AIDirect {
		t.Fatalf("explicit: %+v", p)
	}
	p, _ = s.CreateProject(ctx, Actor{User: owner.User, Via: "mcp"}, ProjectInput{Name: "By AI", Features: &[]string{"graph"}})
	if !slices.Equal(p.Features, []string{"decisions", "graph", "files"}) {
		t.Fatalf("AI tabs add up: %+v", p.Features)
	}
	p, _ = s.CreateProject(ctx, owner, ProjectInput{Name: "Homelab", Template: "homelab", TemplateLocale: "en"})
	if !slices.Contains(p.Features, "files") || !slices.Contains(p.Features, "graph") {
		t.Fatalf("template tabs add up: %+v", p.Features)
	}

	// Organization: its defaults apply to its projects; admins set them.
	admin := Actor{User: store.User{ID: "sys", Name: "System", IsAdmin: true}, Via: "web"}
	o, _ := s.CreateOrg(ctx, admin, OrgInput{Name: "Firma", AdminEmail: "owner@x.de"})
	p, _ = s.CreateProject(ctx, owner, ProjectInput{Name: "Org without defaults", Org: &o.Slug})
	if !p.CommentsOff {
		t.Fatalf("without org defaults the creator's apply: %+v", p)
	}
	if _, err := s.SetOrgProjectDefaults(ctx, reader, o.Slug, ProjectDefaults{}); err == nil {
		t.Fatal("only the organization's admins")
	}
	if _, err := s.SetOrgProjectDefaults(ctx, owner, o.Slug, ProjectDefaults{Features: []string{"calendar"}, AttachmentsOff: true, Visibility: store.VisibilityOrg}); err != nil {
		t.Fatal(err)
	}
	p, _ = s.CreateProject(ctx, owner, ProjectInput{Name: "Org project", Org: &o.Slug})
	if !slices.Equal(p.Features, []string{"calendar"}) || p.CommentsOff || !p.AttachmentsOff || p.AIWriteMode != AISuggest || p.Visibility != store.VisibilityOrg {
		t.Fatalf("org defaults: %+v", p)
	}
	if got, _ := s.OrgProjectDefaults(ctx, owner, o.Slug); !got.Set || got.Defaults.Visibility != store.VisibilityOrg {
		t.Fatalf("read org defaults: %+v", got)
	}
	// Empty defaults remove them.
	if v, _ := s.SetMyProjectDefaults(ctx, owner, ProjectDefaults{}); v.Set {
		t.Fatalf("reset: %+v", v)
	}
}
