package core

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/blob"
	"github.com/phoedox/phoedox/internal/store"
)

// Comments and attachments can be switched off per project and per page (ADR-0126).
func TestPageSectionsOff(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	dir := t.TempDir()
	s.Blobs = blob.Local{Dir: filepath.Join(dir, "files")}
	s.TempDir = filepath.Join(dir, "tmp")
	s.MaxUpload = 1 << 20
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Handbook"})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	doc, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "markdown", Title: "Start", Markdown: "Hello"})
	slug := doc.Document.Slug
	comment := func() error {
		_, err := s.AddComment(ctx, reader, p.Slug, slug, CommentInput{Body: "Typo"})
		return err
	}
	attach := func(inline bool) error {
		_, err := s.UploadFile(ctx, owner, p.Slug, FileInput{Name: "a.txt", Document: slug, Inline: inline}, strings.NewReader("x"))
		return err
	}
	rules := func() PageRuleInfo {
		r, err := s.PageRules(ctx, reader, p.Slug, slug)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	if r := rules(); !r.CommentsOn || !r.AttachmentsOn || comment() != nil || attach(false) != nil {
		t.Fatalf("on by default: %+v", r)
	}

	// Project default off.
	yes := true
	if _, err := s.UpdateProject(ctx, owner, p.Slug, ProjectInput{Name: p.Name, CommentsOff: &yes, AttachmentsOff: &yes}); err != nil {
		t.Fatal(err)
	}
	if r := rules(); r.CommentsOn || r.AttachmentsOn {
		t.Fatalf("project off: %+v", r)
	}
	if err := comment(); err == nil || !strings.Contains(err.Error(), "comments are switched off") {
		t.Fatalf("comment while off: %v", err)
	}
	if err := attach(false); err == nil {
		t.Fatal("attachment while off")
	}
	if err := attach(true); err != nil {
		t.Fatalf("picture in the text refused: %v", err)
	}
	if list, _ := s.DB.DocumentComments(ctx, doc.Document.ID); len(list) != 1 {
		t.Fatalf("existing comment lost: %d", len(list))
	}

	// The page deviates: comments on, attachments follow the project.
	on, bad := "on", "maybe"
	if _, err := s.SetPageRules(ctx, reader, p.Slug, slug, PageRulesInput{Comments: &on}); err == nil {
		t.Fatal("reader changed the page")
	}
	if _, err := s.SetPageRules(ctx, owner, p.Slug, slug, PageRulesInput{Comments: &bad}); err == nil {
		t.Fatal("bad value accepted")
	}
	if _, err := s.SetPageRules(ctx, owner, p.Slug, slug, PageRulesInput{Comments: &on}); err != nil {
		t.Fatal(err)
	}
	if r := rules(); !r.CommentsOn || r.AttachmentsOn || r.Comments != "on" {
		t.Fatalf("page on: %+v", r)
	}
	if err := comment(); err != nil {
		t.Fatalf("comment with page on: %v", err)
	}
	if err := attach(false); err == nil {
		t.Fatal("attachment still follows the project")
	}

	// Page off while the project allows.
	no, off := false, "off"
	_, _ = s.UpdateProject(ctx, owner, p.Slug, ProjectInput{Name: p.Name, CommentsOff: &no, AttachmentsOff: &no})
	_, _ = s.SetPageRules(ctx, owner, p.Slug, slug, PageRulesInput{Attachments: &off})
	if r := rules(); !r.CommentsOn || r.AttachmentsOn {
		t.Fatalf("page attachments off: %+v", r)
	}
	if err := attach(false); err == nil {
		t.Fatal("attachment with page off")
	}
}
