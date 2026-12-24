package core

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

func TestVariantsMixAndCombination(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Games", AIWriteMode: AIDirect})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	ai := Actor{User: owner.User, Via: "mcp", TokenID: "tok1"}
	var ids []string
	for _, n := range []string{"Warm", "Colourful", "Dark"} {
		res, err := s.CreateDocument(ctx, ai, p.Slug, DocumentInput{Type: store.DocApp, Title: n, App: &App{Files: map[string]string{"index.html": n}}, Group: "Style"})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, res.Document.ID)
	}

	// A mix needs two variants and a note; readers cannot ask for one.
	if _, err := s.MixVariants(ctx, owner, p.Slug, "style", MixInput{Variants: []string{ids[1]}, Note: "x"}); invalidKey(err) != "validation.mix_two" {
		t.Fatalf("one variant: %v", err)
	}
	if _, err := s.MixVariants(ctx, owner, p.Slug, "style", MixInput{Variants: []string{ids[1], ids[2]}}); invalidKey(err) != "validation.mix_note" {
		t.Fatalf("no note: %v", err)
	}
	if _, err := s.MixVariants(ctx, reader, p.Slug, "style", MixInput{Variants: []string{ids[1], ids[2]}, Note: "x"}); err == nil {
		t.Fatal("readers must not ask for a mix")
	}
	v, err := s.MixVariants(ctx, owner, p.Slug, "style", MixInput{Variants: []string{ids[1], ids[2]}, Note: "Colours of B, dark background of C"})
	if err != nil || v.Mix == nil || len(v.Mix.Variants) != 2 || v.Mix.Variants[0].Label != "B" || v.Mix.Done != nil || v.Mix.By == "" {
		t.Fatalf("mix: %v %+v", err, v.Mix)
	}
	// Changing the group's description keeps the request.
	if _, err := s.UpdateDocument(ctx, owner, p.Slug, "style", DocumentPatch{VariantGroup: &VariantGroup{Description: "Game styles"}}); err != nil {
		t.Fatal(err)
	}
	// The next variant answers it.
	res, err := s.CreateDocument(ctx, ai, p.Slug, DocumentInput{Type: store.DocApp, Title: "Colourful night", App: &App{Files: map[string]string{"index.html": "mix"}}, Group: "style"})
	if err != nil {
		t.Fatal(err)
	}
	v, _ = s.Variants(ctx, reader, p.Slug, "style")
	if v.Mix == nil || v.Mix.Done == nil || v.Mix.Done.ID != res.Document.ID || v.Mix.Done.Label != "D" || v.Description != "Game styles" {
		t.Fatalf("mix done: %+v", v.Mix)
	}
	// A copy added by a person answers a new request too.
	if _, err := s.MixVariants(ctx, owner, p.Slug, "style", MixInput{Variants: []string{ids[0], ids[2]}, Note: "warm night"}); err != nil {
		t.Fatal(err)
	}
	add, err := s.AddVariant(ctx, owner, p.Slug, "style", AddVariantInput{From: ids[2]})
	if err != nil || add.Mix == nil || add.Mix.Done == nil || add.Mix.Done.ID != add.Added.ID {
		t.Fatalf("copy answers: %v %+v", err, add.Mix)
	}
	// Cancel drops it.
	if v, err = s.CancelMix(ctx, owner, p.Slug, "style"); err != nil || v.Mix != nil {
		t.Fatalf("cancel: %v %+v", err, v.Mix)
	}

	// Keeping B and D together: both become pages, the decision allows several.
	ch, err := s.ChooseVariant(ctx, owner, p.Slug, "style", VariantChoice{Variant: res.Document.ID, Variants: []string{ids[1]}, Comment: "Light and dark"})
	if err != nil || ch.Chosen == nil || ch.Chosen.ID != ids[1] || len(ch.Also) != 1 || ch.Also[0].ID != res.Document.ID || ch.Also[0].Label != "D" || len(ch.Variants) != 3 {
		t.Fatalf("combination: %v %+v", err, ch)
	}
	for _, id := range []string{ids[1], res.Document.ID} {
		if d, _ := s.Document(ctx, owner, p.Slug, id); d.ParentID != "" {
			t.Fatalf("%s should be a page: %+v", id, d)
		}
	}
	dec, _ := s.Document(ctx, owner, p.Slug, ch.Decision)
	var adr ADR
	_ = json.Unmarshal(dec.Content, &adr)
	if adr.Status != "accepted" || adr.Select != SelectMany || len(adr.ChosenOptions) != 2 {
		t.Fatalf("decision: %+v", adr)
	}
	if _, err := s.MixVariants(ctx, owner, p.Slug, ch.Group.Slug, MixInput{Variants: []string{ids[0], ids[2]}, Note: "x"}); invalidKey(err) != "validation.variants_decided" {
		t.Fatalf("mix after choosing: %v", err)
	}
}
