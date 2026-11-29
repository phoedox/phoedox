package core

import (
	"context"
	"errors"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

func TestPublicProjects(t *testing.T) {
	ctx := context.Background()
	s, owner, member, visitor := setup(t)
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Homelab"})
	page, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Network", Markdown: "VLANs"})
	secret, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Secret", Markdown: "x"})
	if _, err := s.SetRestricted(ctx, owner, p.Slug, secret.Document.Slug, true); err != nil {
		t.Fatal(err)
	}
	inner, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Inner", Category: "Internal", Markdown: "y"})
	if err := s.DB.SetFolderGrant(ctx, store.FolderGrant{ID: newID(), ProjectID: p.ID, Folder: "Internal", Role: "none", CreatedAt: store.Now()}); err != nil {
		t.Fatal(err)
	}

	// Private: strangers see nothing, also without an account.
	if _, err := s.Document(ctx, visitor, p.Slug, page.Document.Slug); !errors.Is(err, ErrNotFound) {
		t.Fatalf("private: %v", err)
	}
	if _, err := s.Public(ctx, p.Slug); !errors.Is(err, ErrNotFound) {
		t.Fatalf("private public view: %v", err)
	}
	// Only owners set the visibility; org needs an organization.
	if _, err := s.SetProjectVisibility(ctx, member, p.Slug, store.VisibilityPublic); err == nil {
		t.Fatal("only owners")
	}
	if _, err := s.SetProjectVisibility(ctx, owner, p.Slug, store.VisibilityOrg); invalidKey(err) != "validation.visibility_org" {
		t.Fatalf("org without organization: %v", err)
	}
	if _, err := s.SetProjectVisibility(ctx, Actor{User: owner.User, Via: "mcp"}, p.Slug, store.VisibilityPublic); err == nil {
		t.Fatal("not through AI clients")
	}
	v, err := s.SetProjectVisibility(ctx, owner, p.Slug, store.VisibilityPublic)
	if err != nil || v.Effective != store.VisibilityPublic {
		t.Fatalf("public: %v %+v", err, v)
	}

	// Signed-in visitors read pages, but not restricted pages or closed folders.
	pp, err := s.Project(ctx, visitor, p.Slug)
	if err != nil || pp.Role != store.RoleVisitor {
		t.Fatalf("visitor project: %v %+v", err, pp)
	}
	if _, err := s.Document(ctx, visitor, p.Slug, page.Document.Slug); err != nil {
		t.Fatalf("visitor reads: %v", err)
	}
	for _, ref := range []string{secret.Document.Slug, inner.Document.Slug} {
		if _, err := s.Document(ctx, visitor, p.Slug, ref); err == nil {
			t.Fatalf("visitor reads %s", ref)
		}
	}
	docs, err := s.Documents(ctx, visitor, p.Slug, store.DocFilter{})
	if err != nil || len(docs) != 1 || docs[0].ID != page.Document.ID {
		t.Fatalf("visitor list: %v %d", err, len(docs))
	}
	// They are no members: no member list, no comments, no writes, no environment.
	if _, err := s.Members(ctx, visitor, p.Slug); err == nil {
		t.Fatal("visitor sees members")
	}
	if _, err := s.AddComment(ctx, visitor, p.Slug, page.Document.Slug, CommentInput{Body: "hi"}); err == nil {
		t.Fatal("visitor comments")
	}
	if _, err := s.Environment(ctx, visitor, p.Slug); err == nil {
		t.Fatal("visitor reads the environment")
	}
	text := "changed"
	if _, err := s.UpdateDocument(ctx, visitor, p.Slug, page.Document.Slug, DocumentPatch{Markdown: &text}); err == nil {
		t.Fatal("visitor writes")
	}
	// The project is not in their project list.
	ps, _ := s.Projects(ctx, visitor)
	for _, x := range ps {
		if x.ID == p.ID {
			t.Fatal("public project listed for visitors")
		}
	}

	// Without an account: the same pages in the public view.
	pv, err := s.Public(ctx, p.Slug)
	if err != nil || len(pv.Documents) != 1 || pv.Documents[0].Content != nil {
		t.Fatalf("public view: %v %+v", err, pv)
	}
	if d, err := s.PublicDocument(ctx, p.Slug, page.Document.Slug); err != nil || d.Content == nil {
		t.Fatalf("public page: %v", err)
	}
	if _, err := s.PublicDocument(ctx, p.Slug, inner.Document.Slug); !errors.Is(err, ErrNotFound) {
		t.Fatalf("closed folder in public view: %v", err)
	}

	// System admins can switch public projects off.
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	off := false
	if _, err := s.UpdateSettings(ctx, admin, SettingsPatch{PublicProjects: &off}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Document(ctx, visitor, p.Slug, page.Document.Slug); !errors.Is(err, ErrNotFound) {
		t.Fatalf("instance off: %v", err)
	}
	if v, _ := s.ProjectVisibility(ctx, owner, p.Slug); !v.PublicOff || v.Effective != store.VisibilityPrivate {
		t.Fatalf("instance off view: %+v", v)
	}
	on := true
	_, _ = s.UpdateSettings(ctx, admin, SettingsPatch{PublicProjects: &on})
}

func TestOrgVisibilityCap(t *testing.T) {
	ctx := context.Background()
	s, owner, colleague, stranger := setup(t)
	admin := Actor{User: store.User{ID: "sys", Name: "Sys", IsAdmin: true}, Via: "web"}
	o, err := s.CreateOrg(ctx, admin, OrgInput{Name: "Firma", AdminEmail: "owner@x.de"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetOrgMember(ctx, owner, o.Slug, colleague.User.Email, store.OrgMemberRole); err != nil {
		t.Fatal(err)
	}
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Handbook", Org: &o.Slug})
	page, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Onboarding", Markdown: "hi"})

	// org: all members of the organization read as readers, others nothing.
	if _, err := s.SetProjectVisibility(ctx, owner, p.Slug, store.VisibilityOrg); err != nil {
		t.Fatal(err)
	}
	cp, err := s.Project(ctx, colleague, p.Slug)
	if err != nil || cp.Role != store.RoleReader {
		t.Fatalf("colleague: %v %+v", err, cp)
	}
	if ps, _ := s.Projects(ctx, colleague); !containsProject(ps, p.ID) {
		t.Fatal("org projects are listed for members")
	}
	if _, err := s.Document(ctx, stranger, p.Slug, page.Document.Slug); !errors.Is(err, ErrNotFound) {
		t.Fatalf("stranger: %v", err)
	}

	// The org admin caps "public" to the organization's members.
	if _, err := s.SetProjectVisibility(ctx, owner, p.Slug, store.VisibilityPublic); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Document(ctx, stranger, p.Slug, page.Document.Slug); err != nil {
		t.Fatalf("public before the cap: %v", err)
	}
	if _, err := s.UpdateOrg(ctx, colleague, o.Slug, OrgInput{MaxVisibility: ptr(store.VisibilityOrg)}); err == nil {
		t.Fatal("only org admins set the cap")
	}
	if _, err := s.UpdateOrg(ctx, owner, o.Slug, OrgInput{MaxVisibility: ptr("world")}); invalidKey(err) != "validation.max_visibility" {
		t.Fatalf("bad cap: %v", err)
	}
	if _, err := s.UpdateOrg(ctx, owner, o.Slug, OrgInput{MaxVisibility: ptr(store.VisibilityOrg)}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Document(ctx, stranger, p.Slug, page.Document.Slug); !errors.Is(err, ErrNotFound) {
		t.Fatalf("capped: %v", err)
	}
	if _, err := s.Public(ctx, p.Slug); !errors.Is(err, ErrNotFound) {
		t.Fatalf("capped public view: %v", err)
	}
	if _, err := s.Document(ctx, colleague, p.Slug, page.Document.Slug); err != nil {
		t.Fatalf("members still read: %v", err)
	}
	v, _ := s.ProjectVisibility(ctx, owner, p.Slug)
	if !v.Capped || v.Effective != store.VisibilityOrg || containsString(v.Choices, store.VisibilityPublic) {
		t.Fatalf("capped view: %+v", v)
	}
	if _, err := s.SetProjectVisibility(ctx, owner, p.Slug, store.VisibilityPublic); invalidKey(err) != "validation.visibility_capped" {
		t.Fatalf("public above the cap: %v", err)
	}
}

func containsProject(ps []store.Project, id string) bool {
	for _, p := range ps {
		if p.ID == id {
			return true
		}
	}
	return false
}

func containsString(xs []string, x string) bool {
	for _, y := range xs {
		if y == x {
			return true
		}
	}
	return false
}
