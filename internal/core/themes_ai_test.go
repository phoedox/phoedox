package core

import (
	"context"
	"strings"
	"testing"
)

func TestGenerateTheme(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	s.AI = &fakeAI{text: `Here: {"name":"Forest","light":{"accent":"#2E7D32","fg":"#cccccc","bg":"#f7faf7","evil":"red"},"dark":{"bg":"#0b120c","fg":"#333333"},"body":"Inter","display":"Comic Sans","radius":40,"density":"wild"}`}
	if _, err := s.GenerateTheme(ctx, owner, ThemeIdea{}); invalidKey(err) != "validation.theme_idea" {
		t.Fatalf("empty: %v", err)
	}
	p, err := s.GenerateTheme(ctx, owner, ThemeIdea{Description: "calm green forest"})
	if err != nil {
		t.Fatal(err)
	}
	d := p.Data
	if p.Name != "Forest" || d.Light["accent"] != "#2e7d32" || d.Light["evil"] != "" || d.Body.Family != "Inter" || d.Display.Family != "" || d.Radius != 24 || d.Density != "" {
		t.Fatalf("proposal: %+v", p)
	}
	if probs := CheckThemeContrast(d); len(probs) != 0 {
		t.Fatalf("not readable: %+v", probs)
	}
	if err := validTheme(&d, ""); err != nil {
		t.Fatalf("invalid: %v", err)
	}
}

func TestGenerateThemeAdjusts(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	f := &fakeAI{text: `{"name":"Lime","dark":{"accent":"#c8ff1a"}}`}
	s.AI = f
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Somaro"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "markdown", Title: "Kraftraum design", Markdown: "The Kraftraum look: neon lime on near black, square corners."}); err != nil {
		t.Fatal(err)
	}
	cur := ThemeData{Light: map[string]string{"bg": "#ffffff"}, Dark: map[string]string{"bg": "#16181b", "accent": "#ff6600"}, Body: ThemeFont{Family: "Inter"}, Radius: -1, Density: "compact"}
	png := []byte("\x89PNG\r\n\x1a\n....")
	out, err := s.GenerateTheme(ctx, owner, ThemeIdea{Description: "Like the Kraftraum design, but lime accent", Current: &cur, Pages: true,
		Images: []ThemeImage{{Type: "image/png", Data: png}}})
	if err != nil {
		t.Fatal(err)
	}
	d := out.Data
	// Only the accent changed; everything else stays as on screen.
	if d.Dark["accent"] != "#c8ff1a" || d.Dark["bg"] != "#16181b" || d.Light["bg"] != "#ffffff" || d.Body.Family != "Inter" || d.Radius != -1 || d.Density != "compact" {
		t.Fatalf("adjusted: %+v", d)
	}
	if cur.Dark["accent"] != "#ff6600" {
		t.Fatal("the current theme was changed in place")
	}
	if len(out.Sources) != 1 || out.Sources[0].Title != "Kraftraum design" {
		t.Fatalf("sources: %+v", out.Sources)
	}
	msg := string(f.last.History[0].Raw)
	if !strings.Contains(msg, `"type":"image"`) || !strings.Contains(msg, "neon lime") || !strings.Contains(msg, "#ff6600") {
		t.Fatalf("prompt lacks picture, page or current theme: %.300s", msg)
	}
	if _, err := s.GenerateTheme(ctx, owner, ThemeIdea{Description: "x", Images: []ThemeImage{{Type: "image/svg+xml", Data: []byte("<svg/>")}}}); invalidKey(err) != "validation.theme_image_type" {
		t.Fatalf("svg: %v", err)
	}
}
