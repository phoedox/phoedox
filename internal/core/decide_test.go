package core

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/phoedox/phoedox/internal/store"
)

func TestDecideOptions(t *testing.T) {
	ctx := context.Background()
	s, owner, reader, _ := setup(t)
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Entscheiden"})
	if err != nil {
		t.Fatal(err)
	}
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	adrOf := func(d *store.Document) ADR {
		var a ADR
		_ = json.Unmarshal(d.Content, &a)
		return a
	}

	// Without options an empty decision text is still an error.
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "Leer", ADR: &ADR{Status: "proposed"}}); invalidKey(err) != "validation.adr_decision_required" {
		t.Fatalf("empty: %v", err)
	}
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "Leer", ADR: &ADR{Status: "accepted", Options: []ADROption{{Title: "A"}}}}); invalidKey(err) != "validation.adr_decision_required" {
		t.Fatalf("accepted without text: %v", err)
	}
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "X", ADR: &ADR{Status: "proposed", Options: []ADROption{{Description: "no title"}}}}); invalidKey(err) != "validation.adr_option_title" {
		t.Fatalf("option without title: %v", err)
	}
	res, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "Datenbank", ADR: &ADR{Status: "proposed", Context: "Wir brauchen eine DB.",
		Options:   []ADROption{{Title: "PostgreSQL", Description: "+ RLS"}, {Title: "SQLite", Description: "+ einfach"}, {Title: "  "}},
		Responses: []ADRResponse{{Choice: "o1", By: "Fake"}}, Chosen: "o1"}})
	if err != nil {
		t.Fatal(err)
	}
	doc := res.Document
	a := adrOf(doc)
	if len(a.Options) != 2 || a.Options[0].ID != "o1" || a.Options[1].ID != "o2" || len(a.Responses) != 0 || a.Chosen != "" {
		t.Fatalf("created: %+v", a)
	}

	// Readers and AI clients cannot decide; unknown choices are refused.
	if _, err := s.Decide(ctx, reader, p.Slug, doc.Slug, DecideInput{Choice: "o1"}); err == nil {
		t.Fatal("reader decided")
	}
	if _, err := s.Decide(ctx, Actor{User: owner.User, Via: "mcp"}, p.Slug, doc.Slug, DecideInput{Choice: "o1"}); err != ErrForbidden {
		t.Fatalf("ai decided: %v", err)
	}
	if _, err := s.Decide(ctx, owner, p.Slug, doc.Slug, DecideInput{Choice: "o9"}); invalidKey(err) != "validation.decide_choice" {
		t.Fatalf("unknown choice: %v", err)
	}

	// Nothing fits: stays proposed, the answer is kept, new options are asked for.
	r, err := s.Decide(ctx, owner, p.Slug, doc.Slug, DecideInput{Choice: ChoiceNone, Comment: "Wir brauchen etwas Verteiltes."})
	if err != nil {
		t.Fatal(err)
	}
	a = adrOf(r.Document)
	if a.Status != "proposed" || len(a.Responses) != 1 || a.Responses[0].Comment != "Wir brauchen etwas Verteiltes." || a.Responses[0].By != owner.User.Name {
		t.Fatalf("none: %+v", a)
	}
	ds, _ := s.Decisions(ctx, owner, p.Slug, "", "")
	if len(ds) != 1 || !ds[0].NeedsOptions || ds[0].Options != 2 {
		t.Fatalf("summary: %+v", ds)
	}

	// New options replace the old ones; the answers stay.
	next := a
	next.Options = []ADROption{{Title: "CockroachDB", Description: "verteilt"}, {Title: "PostgreSQL mit Patroni"}}
	next.Responses = nil
	u, err := s.UpdateDocument(ctx, owner, p.Slug, doc.Slug, DocumentPatch{ADR: &next})
	if err != nil {
		t.Fatal(err)
	}
	if a = adrOf(u.Document); len(a.Responses) != 1 || a.Options[0].Title != "CockroachDB" {
		t.Fatalf("new options: %+v", a)
	}

	// Choosing accepts the decision.
	r, err = s.Decide(ctx, owner, p.Slug, doc.Slug, DecideInput{Choice: a.Options[1].ID, Comment: "Passt."})
	if err != nil {
		t.Fatal(err)
	}
	a = adrOf(r.Document)
	if a.Status != "accepted" || a.Chosen != a.Options[1].ID || !strings.Contains(a.Decision, "PostgreSQL mit Patroni") ||
		!strings.Contains(a.Alternatives, "CockroachDB") || len(a.Responses) != 2 || a.Responses[1].Option != "PostgreSQL mit Patroni" ||
		len(a.Deciders) != 1 || a.Date == "" {
		t.Fatalf("chosen: %+v", a)
	}
	if OpenOptions(r.Document.Content) != "" || ResponsesMarkdown(r.Document.Content) == "" {
		t.Fatal("markdown helpers")
	}

	// The choice can be changed: the new option replaces the old one in the
	// decision text and the alternatives.
	r, err = s.Decide(ctx, owner, p.Slug, doc.Slug, DecideInput{Choice: a.Options[0].ID, Comment: "Doch verteilt."})
	if err != nil {
		t.Fatal(err)
	}
	a = adrOf(r.Document)
	if a.Status != "accepted" || a.Chosen != a.Options[0].ID || !strings.HasPrefix(a.Decision, "**CockroachDB**") || strings.Contains(a.Decision, "Patroni") ||
		!strings.Contains(a.Alternatives, "PostgreSQL mit Patroni") || strings.Contains(a.Alternatives, "CockroachDB") ||
		len(a.Responses) != 3 || !a.Responses[2].Changed || a.Responses[1].Changed {
		t.Fatalf("changed: %+v", a)
	}
	if !strings.Contains(ResponsesMarkdown(r.Document.Content), "changed the choice to CockroachDB") {
		t.Fatal(ResponsesMarkdown(r.Document.Content))
	}
	// "Nothing fits" reopens it without the generated text.
	r, err = s.Decide(ctx, owner, p.Slug, doc.Slug, DecideInput{Choice: ChoiceNone})
	if err != nil {
		t.Fatal(err)
	}
	if a = adrOf(r.Document); a.Status != "proposed" || a.Chosen != "" || a.Decision != "" || strings.Contains(a.Alternatives, "Patroni") {
		t.Fatalf("reopened: %+v", a)
	}
	// Decisions accepted by hand (without a choice) are not changed here.
	next = a
	next.Status, next.Decision = "accepted", "Von Hand."
	if _, err := s.UpdateDocument(ctx, owner, p.Slug, doc.Slug, DocumentPatch{ADR: &next}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Decide(ctx, owner, p.Slug, doc.Slug, DecideInput{Choice: "o1"}); invalidKey(err) != "validation.decide_not_open" {
		t.Fatalf("accepted by hand: %v", err)
	}
}

func TestDecideMany(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Mehrfach"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "X", ADR: &ADR{Status: "proposed", Select: "several", Options: []ADROption{{Title: "A"}}}}); invalidKey(err) != "validation.adr_select" {
		t.Fatalf("bad select: %v", err)
	}
	one, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "Eins", ADR: &ADR{Status: "proposed", Select: "one", Options: []ADROption{{Title: "A"}, {Title: "B"}}}})
	if err != nil {
		t.Fatal(err)
	}
	var a ADR
	_ = json.Unmarshal(one.Document.Content, &a)
	if a.Select != "" {
		t.Fatalf("one is the default: %q", a.Select)
	}
	if _, err := s.Decide(ctx, owner, p.Slug, one.Document.Slug, DecideInput{Choices: []string{"o1", "o2"}}); invalidKey(err) != "validation.decide_choice" {
		t.Fatalf("two options on a single choice: %v", err)
	}

	res, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "Chats", ADR: &ADR{Status: "proposed", Select: SelectMany,
		Options: []ADROption{{Title: "Alle sehen alles"}, {Title: "Eigene plus Projekte", Description: "saubere Trennung"}, {Title: "Teilen per Link"}}}})
	if err != nil {
		t.Fatal(err)
	}
	slug := res.Document.Slug
	for _, bad := range [][]string{{"o2", "o9"}, {"none", "o1"}, {}} {
		if _, err := s.Decide(ctx, owner, p.Slug, slug, DecideInput{Choices: bad}); invalidKey(err) != "validation.decide_choice" {
			t.Fatalf("choices %v: %v", bad, err)
		}
	}
	r, err := s.Decide(ctx, owner, p.Slug, slug, DecideInput{Choices: []string{"o3", "o2", "o3"}, Comment: "B + C"})
	if err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(r.Document.Content, &a)
	if a.Status != "accepted" || a.Chosen != "o2" || strings.Join(a.ChosenOptions, ",") != "o2,o3" ||
		!strings.Contains(a.Decision, "**Eigene plus Projekte**") || !strings.Contains(a.Decision, "**Teilen per Link**") ||
		!strings.Contains(a.Alternatives, "Alle sehen alles") || strings.Contains(a.Alternatives, "Teilen") {
		t.Fatalf("many: %+v", a)
	}
	if rs := a.Responses; len(rs) != 1 || rs[0].Option != "Eigene plus Projekte + Teilen per Link" || strings.Join(rs[0].Choices, ",") != "o2,o3" {
		t.Fatalf("response: %+v", rs)
	}
	// Changing it to one option of the two keeps a single block of text.
	r2, err := s.Decide(ctx, owner, p.Slug, slug, DecideInput{Choices: []string{"o1"}})
	if err != nil {
		t.Fatal(err)
	}
	var b ADR
	_ = json.Unmarshal(r2.Document.Content, &b)
	if b.Decision != "**Alle sehen alles**" || strings.Join(b.ChosenOptions, ",") != "o1" || strings.Count(b.Alternatives, "Eigene plus Projekte") != 1 ||
		strings.Count(b.Alternatives, "Alle sehen alles") != 0 {
		t.Fatalf("changed many: %+v", b)
	}
	r, err = s.Decide(ctx, owner, p.Slug, slug, DecideInput{Choices: []string{"o2", "o3"}})
	if err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(r.Document.Content, &a)
	// Editing the accepted decision keeps the server-maintained choice.
	next := a
	next.Context = "Neu"
	next.ChosenOptions = nil
	u, err := s.UpdateDocument(ctx, owner, p.Slug, slug, DocumentPatch{ADR: &next})
	if err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(u.Document.Content, &a)
	if strings.Join(a.ChosenOptions, ",") != "o2,o3" {
		t.Fatalf("kept: %+v", a.ChosenOptions)
	}
}

func TestDecideProposal(t *testing.T) {
	ctx := context.Background()
	s, owner, _, _ := setup(t)
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Vorschlag"})
	if err != nil {
		t.Fatal(err)
	}
	res, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "CIMD", ADR: &ADR{Context: "OAuth", Decision: "CIMD unterstützen."}})
	if err != nil {
		t.Fatal(err)
	}
	slug := res.Document.Slug
	adrOf := func(d *store.Document) ADR {
		var a ADR
		_ = json.Unmarshal(d.Content, &a)
		return a
	}
	if a := adrOf(res.Document); a.Status != "proposed" {
		t.Fatalf("default: %q", a.Status)
	}
	if _, err := s.Decide(ctx, owner, p.Slug, slug, DecideInput{Choice: "o1"}); invalidKey(err) != "validation.decide_choice" {
		t.Fatalf("option on a proposal: %v", err)
	}
	// Asking for changes keeps it proposed and marks it in the list.
	if _, err := s.Decide(ctx, owner, p.Slug, slug, DecideInput{Choice: ChoiceNone, Comment: "Erst DCR."}); err != nil {
		t.Fatal(err)
	}
	if ds, _ := s.Decisions(ctx, owner, p.Slug, "", ""); len(ds) != 1 || ds[0].Status != "proposed" || !ds[0].NeedsOptions {
		t.Fatalf("changes: %+v", ds)
	}
	r, err := s.Decide(ctx, owner, p.Slug, slug, DecideInput{Choice: ChoiceAccept})
	if err != nil {
		t.Fatal(err)
	}
	a := adrOf(r.Document)
	if a.Status != "accepted" || a.Decision != "CIMD unterstützen." || len(a.Deciders) != 1 || a.Date == "" || len(a.Responses) != 2 || a.Responses[1].Changed {
		t.Fatalf("accepted: %+v", a)
	}
	// The answer can be changed.
	if r, err = s.Decide(ctx, owner, p.Slug, slug, DecideInput{Choice: ChoiceReject}); err != nil {
		t.Fatal(err)
	}
	if a = adrOf(r.Document); a.Status != "rejected" || !a.Responses[2].Changed {
		t.Fatalf("rejected: %+v", a)
	}
	if !strings.Contains(ResponsesMarkdown(r.Document.Content), "rejected it") {
		t.Fatal(ResponsesMarkdown(r.Document.Content))
	}
	// Decisions accepted by hand are not answered here.
	h, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "adr", Title: "Hand", ADR: &ADR{Status: "accepted", Decision: "x"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Decide(ctx, owner, p.Slug, h.Document.Slug, DecideInput{Choice: ChoiceReject}); invalidKey(err) != "validation.decide_not_open" {
		t.Fatalf("by hand: %v", err)
	}
}
