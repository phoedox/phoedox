package core

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

func TestFourEyes(t *testing.T) {
	ctx := context.Background()
	s, owner, editor, stranger := setup(t)
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Handbuch"})
	_ = s.SetMember(ctx, owner, p.Slug, editor.User.Email, store.RoleEditor)
	_ = s.SetMember(ctx, owner, p.Slug, stranger.User.Email, store.RoleReader)
	doc, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Notfall", Markdown: "v1"})
	if err != nil {
		t.Fatal(err)
	}
	slug := doc.Document.Slug

	// Switching it on is an enterprise feature; off always works.
	if err := s.SetFourEyes(ctx, owner, p.Slug, true); invalidKey(err) != "validation.enterprise_feature" {
		t.Fatalf("no license: %v", err)
	}
	if st, _ := s.FourEyes(ctx, owner, p.Slug); st.Enabled || st.Available {
		t.Fatalf("state: %+v", st)
	}
	s.PaidFeatures = map[string]time.Time{FeatureFourEyes: time.Now().Add(time.Hour)}
	if err := s.SetFourEyes(ctx, editor, p.Slug, true); err == nil {
		t.Fatal("only owners switch it")
	}
	if err := s.SetFourEyes(ctx, owner, p.Slug, true); err != nil {
		t.Fatal(err)
	}

	// Even the owner's change goes into a draft, and the owner cannot publish it.
	v2 := "v2 by the owner"
	res, err := s.UpdateDocument(ctx, owner, p.Slug, slug, DocumentPatch{Markdown: &v2})
	if err != nil || res.Draft == nil {
		t.Fatalf("owner change must become a draft: %v %+v", err, res)
	}
	if d, _ := s.Draft(ctx, owner, p.Slug, slug); !d.FourEyes || !d.WroteIt || d.CanPublish {
		t.Fatalf("owner's view: %+v", d)
	}
	if _, err := s.PublishDraft(ctx, owner, p.Slug, slug); invalidKey(err) != "validation.four_eyes" {
		t.Fatalf("owner publishes own change: %v", err)
	}
	// Opening the draft does not make the editor an author; readers cannot publish.
	if _, err := s.StartDraft(ctx, editor, p.Slug, slug); err != nil {
		t.Fatal(err)
	}
	if d, _ := s.Draft(ctx, editor, p.Slug, slug); d.WroteIt || !d.CanPublish {
		t.Fatalf("editor's view: %+v", d)
	}
	if _, err := s.PublishDraft(ctx, stranger, p.Slug, slug); err == nil {
		t.Fatal("readers cannot publish")
	}
	if _, err := s.PublishDraft(ctx, editor, p.Slug, slug); err != nil {
		t.Fatalf("second person publishes: %v", err)
	}
	if got, _ := s.Document(ctx, owner, p.Slug, slug); strings.TrimSpace(markdownOf(got)) != v2 {
		t.Fatalf("published: %q", markdownOf(got))
	}

	// AI clients always suggest; one's own suggestions need someone else.
	ai := owner
	ai.Via, ai.TokenID = "mcp", "tok"
	v3 := "v3 by AI"
	r, err := s.UpdateDocument(ctx, ai, p.Slug, slug, DocumentPatch{Markdown: &v3})
	if err != nil || r.Suggestion == nil {
		t.Fatalf("AI write must be a suggestion: %v %+v", err, r)
	}
	if _, err := s.DecideSuggestion(ctx, owner, r.Suggestion.ID, true); invalidKey(err) != "validation.four_eyes_suggestion" {
		t.Fatalf("own AI suggestion: %v", err)
	}
	if _, err := s.DecideSuggestion(ctx, editor, r.Suggestion.ID, true); err != nil {
		t.Fatalf("second person accepts: %v", err)
	}
	// Off again: the owner edits directly.
	if err := s.SetFourEyes(ctx, owner, p.Slug, false); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.FourEyes(ctx, owner, p.Slug); st.Enabled {
		t.Fatal("still on")
	}
}
