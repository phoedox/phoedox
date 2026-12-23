package core

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

func TestVariants(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Haus", AIWriteMode: AIDirect})
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	ai := Actor{User: owner.User, Via: "mcp", TokenID: "tok1"}

	// An AI client creates three app variants in one group by its title.
	app := func(n string) *App {
		return &App{Files: map[string]string{"index.html": "<h1>" + n + "</h1>"}}
	}
	var ids []string
	for _, n := range []string{"Minimal", "Cards", "Dark"} {
		res, err := s.CreateDocument(ctx, ai, p.Slug, DocumentInput{Type: store.DocApp, Title: "Start " + n, Category: "Design", App: app(n), Group: "Start screen"})
		if err != nil || res.Document == nil {
			t.Fatalf("variant %s: %v %+v", n, err, res)
		}
		ids = append(ids, res.Document.ID)
	}
	groups, _ := s.Documents(ctx, owner, p.Slug, store.DocFilter{Type: store.DocVariants})
	if len(groups) != 1 || groups[0].Title != "Start screen" || groups[0].Category != "Design" {
		t.Fatalf("one group: %+v", groups)
	}
	g := groups[0]
	v, err := s.Variants(ctx, reader, p.Slug, g.Slug)
	if err != nil || len(v.Variants) != 3 || v.Of != store.DocApp || v.Variants[1].Label != "B" || v.Variants[0].ID != ids[0] || v.CanEdit {
		t.Fatalf("view: %v %+v", err, v)
	}
	// Whiteboards do not join an app group; other types are no variants.
	if g.Slug != "start-screen" {
		t.Fatalf("group slug: %q", g.Slug)
	}
	if _, err := s.CreateDocument(InVariants(ctx, g.Slug), owner, p.Slug, DocumentInput{Type: store.DocWhiteboard, Title: "Board", Whiteboard: &Whiteboard{}}); invalidKey(err) != "validation.variants_type" {
		t.Fatalf("mixed types: %v", err)
	}
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocMarkdown, Title: "Page", Group: g.Slug}); invalidKey(err) != "validation.variants_type" {
		t.Fatalf("markdown variant: %v", err)
	}

	// A copy as a further variant.
	add, err := s.AddVariant(ctx, owner, p.Slug, g.Slug, AddVariantInput{From: ids[1]})
	if err != nil || len(add.Variants) != 4 || add.Added.ParentID != g.ID || add.Added.Title != "Start screen D" {
		t.Fatalf("add: %v %+v", err, add)
	}
	if _, err := s.AddVariant(ctx, reader, p.Slug, g.Slug, AddVariantInput{}); err == nil {
		t.Fatal("readers must not add variants")
	}

	// AI clients and readers do not choose.
	if _, err := s.ChooseVariant(ctx, ai, p.Slug, g.Slug, VariantChoice{Variant: ids[1]}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("ai choose: %v", err)
	}
	if _, err := s.ChooseVariant(ctx, reader, p.Slug, g.Slug, VariantChoice{Variant: ids[1]}); err == nil {
		t.Fatal("readers must not choose")
	}
	ch, err := s.ChooseVariant(ctx, owner, p.Slug, g.Slug, VariantChoice{Variant: ids[1], Comment: "Clearest"})
	if err != nil || ch.Chosen == nil || ch.Chosen.ID != ids[1] || ch.Decision == "" || !strings.HasPrefix(ch.DecisionRef, "ADR-") || len(ch.Variants) != 3 || !ch.Variants[0].Archived {
		t.Fatalf("choose: %v %+v", err, ch)
	}
	dec, _ := s.Document(ctx, owner, p.Slug, ch.Decision)
	var adr ADR
	_ = json.Unmarshal(dec.Content, &adr)
	if adr.Status != "accepted" || len(adr.Options) != 4 || adr.Chosen != "vB" || len(adr.Responses) != 1 || adr.Responses[0].Comment != "Clearest" {
		t.Fatalf("decision: %+v", adr)
	}
	chosen, _ := s.Document(ctx, owner, p.Slug, ids[1])
	if chosen.ParentID != "" || chosen.Category != "Design" {
		t.Fatalf("chosen is a page: %+v", chosen)
	}
	gd, _ := s.Document(ctx, owner, p.Slug, g.ID)
	if gd.ParentID != ch.Decision {
		t.Fatalf("group archived under the decision: %+v", gd)
	}
	if _, err := s.ChooseVariant(ctx, owner, p.Slug, g.Slug, VariantChoice{Variant: ids[0]}); invalidKey(err) != "validation.variants_decided" {
		t.Fatalf("choose twice: %v", err)
	}
	// A decided group takes no new variants; a new one starts by title.
	res, err := s.CreateDocument(ctx, ai, p.Slug, DocumentInput{Type: store.DocApp, Title: "Start Retro", App: app("Retro"), Group: "Start screen"})
	if err != nil || res.Document.ParentID == "" || res.Document.ParentID == g.ID {
		t.Fatalf("new group: %v %+v", err, res.Document)
	}
	// An archived variant comes back as a page.
	back, err := s.RestoreVariant(ctx, owner, p.Slug, g.Slug, ids[0])
	if err != nil || back.ParentID != "" {
		t.Fatalf("restore: %v %+v", err, back)
	}
	if v, _ := s.Variants(ctx, owner, p.Slug, g.Slug); len(v.Variants) != 2 || v.Variants[0].Label != "C" || v.Variants[1].Label != "D" {
		t.Fatalf("left in the group, with their letters: %+v", v.Variants)
	}

	// A whiteboard becomes a group when the first variant is added.
	wbRes, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: store.DocWhiteboard, Title: "Garden plan", Category: "Outside", Whiteboard: &Whiteboard{Elements: []WBElement{{ID: "a", Type: "rect", X: 1, Y: 1, W: 10, H: 10}}}})
	if err != nil {
		t.Fatal(err)
	}
	add, err = s.AddVariant(ctx, owner, p.Slug, wbRes.Document.Slug, AddVariantInput{})
	if err != nil || add.Of != store.DocWhiteboard || len(add.Variants) != 2 || add.Group.Title != "Garden plan" || add.Group.Category != "Outside" || add.Variants[0].ID != wbRes.Document.ID {
		t.Fatalf("whiteboard group: %v %+v", err, add)
	}
	copied, _ := s.Document(ctx, owner, p.Slug, add.Added.ID)
	var wb Whiteboard
	_ = json.Unmarshal(copied.Content, &wb)
	if len(wb.Elements) != 1 {
		t.Fatalf("copied board: %s", copied.Content)
	}
}
