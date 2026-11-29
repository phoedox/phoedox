package core

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

func TestFolders(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Docs"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetMember(ctx, owner, p.Slug, "reader@x.de", store.RoleReader); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddFolder(ctx, reader, p.Slug, "Ops"); err == nil {
		t.Fatal("readers must not create folders")
	}
	if _, err := s.AddFolder(ctx, owner, p.Slug, " / "); invalidKey(err) != "validation.category_required" {
		t.Fatalf("empty name: %v", err)
	}
	long := strings.Repeat("x", 81)
	if _, err := s.AddFolder(ctx, owner, p.Slug, "Ops/"+long); invalidKey(err) != "validation.category_name" {
		t.Fatalf("long name: %v", err)
	}
	s.AddFolder(ctx, owner, p.Slug, " Ops / Backups ")
	s.AddFolder(ctx, owner, p.Slug, "Architecture")
	pr, err := s.AddFolder(ctx, owner, p.Slug, "Ops/Backups")
	if err != nil || !slices.Equal(pr.Folders, []string{"Architecture", "Ops/Backups"}) {
		t.Fatalf("folders: %v %v", err, pr.Folders)
	}
	// Renaming a folder moves its empty sub-folders.
	if err := s.RenameCategoryNames(ctx, owner, p.Slug, "Ops", "Operations"); err != nil {
		t.Fatal(err)
	}
	pr, _ = s.Project(ctx, owner, p.Slug)
	if !slices.Equal(pr.Folders, []string{"Architecture", "Operations/Backups"}) {
		t.Fatalf("after rename: %v", pr.Folders)
	}
	// Removing a folder removes its sub-folders from the list.
	pr, err = s.RemoveFolder(ctx, owner, p.Slug, "Operations")
	if err != nil || !slices.Equal(pr.Folders, []string{"Architecture"}) {
		t.Fatalf("remove: %v %v", err, pr.Folders)
	}
	if _, err := s.RemoveFolder(ctx, reader, p.Slug, "Architecture"); err == nil {
		t.Fatal("readers must not delete folders")
	}
}
