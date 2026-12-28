package core

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/blob"
	"github.com/phoedox/phoedox/internal/store"
)

func TestMoveFile(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	dir := t.TempDir()
	s.Blobs = blob.Local{Dir: filepath.Join(dir, "files")}
	s.TempDir = filepath.Join(dir, "tmp")
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Moves"})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	doc, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "markdown", Title: "Logos", Markdown: "x"})
	f, err := s.UploadFile(ctx, owner, p.Slug, FileInput{Name: "logo.webp"}, strings.NewReader("RIFF"))
	if err != nil {
		t.Fatal(err)
	}
	moved, err := s.MoveFile(ctx, owner, p.Slug, f.ID, FileTarget{Document: doc.Document.Slug})
	if err != nil || moved.DocumentID != doc.Document.ID {
		t.Fatalf("move to page: %v %+v", err, moved)
	}
	if got, _ := s.DB.GetFile(ctx, f.ID); got.DocumentID != doc.Document.ID {
		t.Fatalf("stored: %+v", got)
	}
	if back, err := s.MoveFile(ctx, owner, p.Slug, f.ID, FileTarget{}); err != nil || back.DocumentID != "" {
		t.Fatalf("back to project files: %v %+v", err, back)
	}
	if _, err := s.MoveFile(ctx, reader, p.Slug, f.ID, FileTarget{}); err == nil {
		t.Fatal("readers must not move files")
	}
	if _, err := s.MoveFile(ctx, Actor{User: owner.User, Via: "mcp", TokenID: "t"}, p.Slug, f.ID, FileTarget{}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("ai: %v", err)
	}
	if _, err := s.MoveFile(ctx, owner, p.Slug, f.ID, FileTarget{Document: "nope"}); err == nil {
		t.Fatal("unknown page")
	}
}
