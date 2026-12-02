package core

import (
	"context"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

// Pages and sub-folders share one order per folder; folders keep their
// place when renamed, start fresh when moved elsewhere, and are forgotten
// when deleted.
func TestFolderOrder(t *testing.T) {
	ctx := context.Background()
	s, owner, _, reader := setup(t)
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Docs"})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	a, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Intro", Category: "Ops", Markdown: "x"})
	b, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Backup", Category: "Ops", Markdown: "x"})
	_, _ = s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Web", Category: "Ops/Servers", Markdown: "x"})
	if _, err := s.OrderFolder(ctx, reader, p.Slug, "Ops", nil); err == nil {
		t.Fatal("readers cannot order")
	}
	// page, folder, page
	got, err := s.OrderFolder(ctx, owner, p.Slug, "Ops", []OrderItem{{Doc: a.Document.Slug}, {Folder: "Ops/Servers"}, {Doc: b.Document.ID}})
	if err != nil {
		t.Fatal(err)
	}
	if got.FolderOrder["Ops/Servers"] != 2 {
		t.Fatalf("folder order: %v", got.FolderOrder)
	}
	da, _ := s.DB.GetDocument(ctx, p.ID, a.Document.ID)
	db, _ := s.DB.GetDocument(ctx, p.ID, b.Document.ID)
	if da.Position != 1 || db.Position != 3 {
		t.Fatalf("positions %d %d", da.Position, db.Position)
	}
	for _, bad := range [][]OrderItem{{{Folder: "Other"}}, {{Folder: "Ops/Servers/Deep"}}, {{Doc: "nope"}}, {{Doc: a.Document.ID}, {Doc: a.Document.Slug}}, {{}}} {
		if _, err := s.OrderFolder(ctx, owner, p.Slug, "Ops", bad); err == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
	// rename in place keeps the position; a move to another parent drops it
	if err := s.RenameCategoryNames(ctx, owner, p.Slug, "Ops/Servers", "Ops/Hosts"); err != nil {
		t.Fatal(err)
	}
	pp, _ := s.DB.ProjectFor(ctx, p.ID, "")
	if pp.FolderOrder["Ops/Hosts"] != 2 || pp.FolderOrder["Ops/Servers"] != 0 {
		t.Fatalf("after rename: %v", pp.FolderOrder)
	}
	if err := s.RenameCategoryNames(ctx, owner, p.Slug, "Ops/Hosts", "Archive/Hosts"); err != nil {
		t.Fatal(err)
	}
	pp, _ = s.DB.ProjectFor(ctx, p.ID, "")
	if _, ok := pp.FolderOrder["Archive/Hosts"]; ok || len(pp.FolderOrder) != 0 {
		t.Fatalf("after move: %v", pp.FolderOrder)
	}
	// top level: folders only
	if _, err := s.AddFolder(ctx, owner, p.Slug, "Empty"); err != nil {
		t.Fatal(err)
	}
	if got, err := s.OrderFolder(ctx, owner, p.Slug, "", []OrderItem{{Folder: "Empty"}, {Folder: "Ops"}}); err != nil || got.FolderOrder["Empty"] != 1 {
		t.Fatalf("top level: %v %v", err, got.FolderOrder)
	}
	if _, err := s.RemoveFolder(ctx, owner, p.Slug, "Empty"); err != nil {
		t.Fatal(err)
	}
	pp, _ = s.DB.ProjectFor(ctx, p.ID, "")
	if _, ok := pp.FolderOrder["Empty"]; ok {
		t.Fatalf("deleted folder keeps its place: %v", pp.FolderOrder)
	}
}
