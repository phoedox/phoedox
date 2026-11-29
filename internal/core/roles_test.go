package core

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

func TestCustomRoles(t *testing.T) {
	ctx := context.Background()
	s, owner, member, other := setup(t)
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	o, err := s.CreateOrg(ctx, admin, OrgInput{Name: "Firma", AdminEmail: "owner@x.de"})
	if err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Wiki", Org: &o.Slug})

	// Roles are an enterprise feature; org admins make them.
	if _, err := s.SaveRole(ctx, owner, o.Slug, "", RoleInput{Name: "Autor", Permissions: []string{"edit"}}); invalidKey(err) != "validation.enterprise_feature" {
		t.Fatalf("no license: %v", err)
	}
	s.PaidFeatures = map[string]time.Time{FeatureCustomRoles: time.Now().Add(time.Hour)}
	if _, err := s.SaveRole(ctx, member, o.Slug, "", RoleInput{Name: "X"}); err == nil {
		t.Fatal("only org admins")
	}
	if _, err := s.SaveRole(ctx, owner, o.Slug, "", RoleInput{Name: "X", Permissions: []string{"fly"}}); invalidKey(err) != "validation.role_permission" {
		t.Fatalf("unknown permission: %v", err)
	}
	if _, err := s.SaveRole(ctx, owner, o.Slug, "", RoleInput{Name: "X", Permissions: []string{"publish"}}); invalidKey(err) != "validation.role_publish_edit" {
		t.Fatalf("publish without edit: %v", err)
	}
	// "Author": edits, but neither publishes nor decides; AI writes as suggestions.
	author, err := s.SaveRole(ctx, owner, o.Slug, "", RoleInput{Name: "Autor", Permissions: []string{"edit"}})
	if err != nil || strings.Join(author.Permissions, ",") != "read,edit" {
		t.Fatalf("author: %v %+v", err, author)
	}
	// "Team lead": reads, manages members and plugins.
	lead, _ := s.SaveRole(ctx, owner, o.Slug, "", RoleInput{Name: "Teamleitung", Permissions: []string{"read", "members", "plugins"}})
	if v, _ := s.Roles(ctx, member, o.Slug); len(v.Roles) != 0 {
		t.Log("members outside the org see no roles") // member is not in the org
	}
	if err := s.SetMember(ctx, owner, p.Slug, member.User.Email, "role:"+author.ID); err != nil {
		t.Fatal(err)
	}
	ms, _ := s.Members(ctx, owner, p.Slug)
	var m store.Member
	for _, x := range ms {
		if x.UserID == member.User.ID {
			m = x
		}
	}
	if m.Role != store.RoleEditor || m.CustomRole != author.ID || m.CustomRoleName != "Autor" {
		t.Fatalf("member: %+v", m)
	}

	// The author's page changes wait in a draft; they cannot publish it.
	doc, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Regeln", Markdown: "v1"})
	text := "v2"
	res, err := s.UpdateDocument(ctx, member, p.Slug, doc.Document.Slug, DocumentPatch{Markdown: &text})
	if err != nil || res.Draft == nil {
		t.Fatalf("author edit must become a draft: %v %+v", err, res)
	}
	if _, err := s.PublishDraft(ctx, member, p.Slug, doc.Document.Slug); invalidKey(err) != "validation.publish_permission" {
		t.Fatalf("author publishes: %v", err)
	}
	if _, err := s.PublishDraft(ctx, owner, p.Slug, doc.Document.Slug); err != nil {
		t.Fatalf("owner publishes: %v", err)
	}
	adr, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "DB", ADR: &ADR{Status: "proposed", Options: []ADROption{{Title: "A"}, {Title: "B"}}}})
	if _, err := s.Decide(ctx, member, p.Slug, adr.Document.Slug, DecideInput{Choice: "o1"}); err != ErrForbidden {
		t.Fatalf("author decides: %v", err)
	}
	// Their AI client only suggests, even in a project where AI writes directly.
	if _, err := s.UpdateProject(ctx, owner, p.Slug, ProjectInput{Name: "Wiki", AIWriteMode: AIDirect}); err != nil {
		t.Fatal(err)
	}
	ai := member
	ai.Via = "mcp"
	if r, err := s.UpdateDocument(ctx, ai, p.Slug, doc.Document.Slug, DocumentPatch{Markdown: &text}); err != nil || r.Suggestion == nil {
		t.Fatalf("author's AI: %v %+v", err, r)
	}

	// The team lead manages members (not owners) and plugins, but cannot edit.
	if err := s.SetMember(ctx, owner, p.Slug, other.User.Email, "role:"+lead.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.SetMember(ctx, other, p.Slug, member.User.Email, store.RoleReader); err != nil {
		t.Fatalf("lead changes a member: %v", err)
	}
	if err := s.SetMember(ctx, other, p.Slug, member.User.Email, store.RoleOwner); err != ErrForbidden {
		t.Fatalf("lead makes an owner: %v", err)
	}
	if err := s.RemoveMember(ctx, other, p.Slug, owner.User.ID); err != ErrForbidden {
		t.Fatalf("lead removes the owner: %v", err)
	}
	if _, err := s.UpdateDocument(ctx, other, p.Slug, doc.Document.Slug, DocumentPatch{Markdown: &text}); err != ErrForbidden {
		t.Fatalf("lead edits: %v", err)
	}
	if err := s.SetMember(ctx, member, p.Slug, other.User.Email, store.RoleReader); err != ErrForbidden {
		t.Fatalf("readers manage members: %v", err)
	}

	// Changing a role updates its holders; deleting leaves the built-in role.
	if _, err := s.SaveRole(ctx, owner, o.Slug, lead.ID, RoleInput{Name: "Teamleitung", Permissions: []string{"edit", "members"}}); err != nil {
		t.Fatal(err)
	}
	ms, _ = s.Members(ctx, owner, p.Slug)
	for _, x := range ms {
		if x.UserID == other.User.ID && x.Role != store.RoleEditor {
			t.Fatalf("holder follows: %+v", x)
		}
	}
	if err := s.DeleteRole(ctx, owner, o.Slug, lead.ID); err != nil {
		t.Fatal(err)
	}
	ms, _ = s.Members(ctx, owner, p.Slug)
	for _, x := range ms {
		if x.UserID == other.User.ID && (x.CustomRole != "" || x.Role != store.RoleEditor) {
			t.Fatalf("after delete: %+v", x)
		}
	}
	// Plain editors keep every editor permission.
	if err := s.SetMember(ctx, owner, p.Slug, member.User.Email, store.RoleEditor); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Decide(ctx, member, p.Slug, adr.Document.Slug, DecideInput{Choice: "o1"}); err != nil {
		t.Fatalf("plain editor decides: %v", err)
	}
}
