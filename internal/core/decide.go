package core

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

// Deciding proposed decisions (ADR-0062): a proposed decision can offer
// options. People with edit rights pick one of them, or answer "nothing
// fits", each time with an optional comment. Decisions with select "many"
// take several options at once (choices). Picking accepts the decision; "nothing fits" keeps it proposed so whoever prepared it (often
// an AI client) can offer new options. AI clients never decide.

// DecideInput is an answer to a proposed decision.
type DecideInput struct {
	Choice        string   `json:"choice,omitempty"`  // option id or "none"
	Choices       []string `json:"choices,omitempty"` // several option ids (decisions with select many)
	Comment       string   `json:"comment,omitempty"`
	ExpectVersion int      `json:"expectVersion,omitempty"`
}

const maxDecideComment = 4000

// Decide answers a proposed decision, or changes the choice of one that was
// accepted through its options.
func (s *Service) Decide(ctx context.Context, a Actor, ref, docRef string, in DecideInput) (DocResult, error) {
	if a.Via == "mcp" || a.Plugin != "" || a.Restricted() || a.User.ID == "" {
		return DocResult{}, ErrForbidden
	}
	p, cur, err := s.docAccess(ctx, a, ref, docRef, store.RoleEditor)
	if err != nil {
		return DocResult{}, err
	}
	if _, ok, err := s.canIn(ctx, a, ref, PermDecide); err != nil || !ok {
		return DocResult{}, ErrForbidden // custom roles may leave deciding out (ADR-0093)
	}
	if cur.Type != store.DocADR {
		return DocResult{}, invalid("validation.decide_not_adr", nil, "only decisions can be decided")
	}
	var adr ADR
	_ = json.Unmarshal(cur.Content, &adr)
	comment := strings.TrimSpace(in.Comment)
	if len([]rune(comment)) > maxDecideComment {
		return DocResult{}, invalid("validation.decide_comment_long", map[string]any{"max": maxDecideComment}, "the comment is too long")
	}
	resp := ADRResponse{Choice: strings.TrimSpace(in.Choice), Comment: comment, By: a.User.Name, ByID: a.User.ID, At: store.Now()}
	var next ADR
	if len(adr.Options) == 0 {
		if next, err = answerProposal(adr, &resp); err != nil {
			return DocResult{}, err
		}
	} else if next, err = answerOptions(adr, &resp, in.Choices); err != nil {
		return DocResult{}, err
	}
	if next.Status != "proposed" && a.User.Name != "" && !slices.Contains(next.Deciders, a.User.Name) {
		next.Deciders = append(slices.Clone(next.Deciders), a.User.Name)
	}
	// Responses and the choice are server-maintained, so they are written here
	// after the patch keeps the old ones.
	next.Responses = append(slices.Clone(adr.Responses), resp)
	b, _ := json.Marshal(next)
	doc := cur
	doc.Content = b
	doc, err = s.DB.UpdateDocument(ctx, doc, in.ExpectVersion, a.String())
	if err != nil {
		return DocResult{}, err
	}
	s.contentChanged(ctx, a, doc.ID)
	s.event(ctx, a, "decision.decide", doc.ID, map[string]any{"choice": resp.Choice, "choices": resp.Choices, "changed": resp.Changed, "option": resp.Option, "version": doc.Version})
	s.indexDocument(ctx, doc)
	if id := store.ActorUserID(cur.CreatedBy); id != "" && id != a.User.ID {
		if u, err := s.DB.UserByID(ctx, id); err == nil {
			body := resp.Option
			switch resp.Choice {
			case ChoiceNone:
				body = "–"
			case ChoiceAccept:
				body = "✓"
			case ChoiceReject:
				body = "✗"
			}
			if comment != "" {
				body = fmt.Sprintf("%s · %s", body, comment)
			}
			s.notify(ctx, u, Note{Kind: "decision.answered", ProjectID: p.ID, Project: p.Name, Subject: doc.ID, Title: doc.Title, Body: body,
				Link: "/p/" + p.Slug + "/d/" + doc.Slug, Actor: a.User.Name})
		}
	}
	return DocResult{Applied: true, Document: &doc}, nil
}

// answerOptions applies an answer to a decision with options: one or more
// options accept it, "nothing fits" keeps (or makes) it open. Decisions
// accepted through their options can be answered again (ADR-0107).
func answerOptions(adr ADR, resp *ADRResponse, choices []string) (ADR, error) {
	if adr.Status != "proposed" && (adr.Status != "accepted" || adr.Chosen == "") {
		return ADR{}, invalid("validation.decide_not_open", nil, "this decision has no open options")
	}
	resp.Changed = adr.Chosen != ""
	next := adr
	if adr.Chosen != "" {
		// An earlier choice is replaced, not stacked: its text leaves the
		// decision and the alternatives first.
		next.Decision, next.Alternatives = withoutChoice(adr)
		next.Chosen, next.ChosenOptions = "", nil
	}
	if resp.Choice == ChoiceNone && len(choices) == 0 {
		// Open (again): new options are expected.
		next.Status = "proposed"
	} else {
		picked, err := pickOptions(adr, resp.Choice, choices)
		if err != nil {
			return ADR{}, err
		}
		var titles, ids []string
		for _, o := range picked {
			ids = append(ids, o.ID)
			titles = append(titles, o.Title)
		}
		resp.Choice, resp.Option = ids[0], strings.Join(titles, " + ")
		next.Status, next.Chosen = "accepted", ids[0]
		if adr.Select == SelectMany {
			resp.Choices, next.ChosenOptions = ids, ids
		}
		if next.Date == "" || next.Date < time.Now().UTC().Format(time.DateOnly) {
			next.Date = time.Now().UTC().Format(time.DateOnly)
		}
		text := chosenText(picked)
		if strings.TrimSpace(next.Decision) == "" {
			next.Decision = text
		} else {
			next.Decision = text + "\n\n" + strings.TrimSpace(next.Decision)
		}
		// The other options become the considered alternatives.
		var alt []string
		for _, x := range adr.Options {
			if slices.Contains(ids, x.ID) || strings.Contains(next.Alternatives, x.Title) {
				continue
			}
			alt = append(alt, altLine(x))
		}
		if len(alt) > 0 {
			next.Alternatives = strings.TrimSpace(strings.TrimSpace(next.Alternatives) + "\n\n" + strings.Join(alt, "\n"))
		}
	}
	return next, nil
}

// Answers to a proposal without options (ADR-0108).
const (
	ChoiceAccept = "accept"
	ChoiceReject = "reject"
)

// answerProposal applies an answer to a proposed decision without options:
// accept it, reject it, or ask for changes ("none", it stays proposed). An
// answer given this way can be changed later.
func answerProposal(adr ADR, resp *ADRResponse) (ADR, error) {
	last := ""
	if n := len(adr.Responses); n > 0 {
		last = adr.Responses[n-1].Choice
	}
	answered := (adr.Status == "accepted" && last == ChoiceAccept) || (adr.Status == "rejected" && last == ChoiceReject)
	if (adr.Status != "proposed" && !answered) || strings.TrimSpace(adr.Decision) == "" {
		return ADR{}, invalid("validation.decide_not_open", nil, "this decision has no open options")
	}
	resp.Changed = answered
	next := adr
	switch resp.Choice {
	case ChoiceAccept:
		next.Status = "accepted"
	case ChoiceReject:
		next.Status = "rejected"
	case ChoiceNone:
		next.Status = "proposed"
		return next, nil
	default:
		return ADR{}, invalid("validation.decide_choice", nil, "accept, reject or ask for changes")
	}
	if today := time.Now().UTC().Format(time.DateOnly); next.Date == "" || next.Date < today {
		next.Date = today
	}
	return next, nil
}

// chosenText is what a choice puts in front of the decision text.
func chosenText(opts []ADROption) string {
	parts := make([]string, 0, len(opts))
	for _, o := range opts {
		part := "**" + o.Title + "**"
		if o.Description != "" {
			part += "\n\n" + o.Description
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, "\n\n")
}

// altLine is how an option that was not chosen is listed as an alternative.
func altLine(o ADROption) string {
	line := "- **" + o.Title + "**"
	if o.Description != "" {
		line += ": " + strings.ReplaceAll(o.Description, "\n", " ")
	}
	return line
}

// withoutChoice returns decision text and alternatives without what the
// last choice added, so a changed choice replaces it. Text people wrote
// themselves stays.
func withoutChoice(adr ADR) (decision, alternatives string) {
	ids := adr.ChosenOptions
	if len(ids) == 0 && adr.Chosen != "" {
		ids = []string{adr.Chosen}
	}
	var prev []ADROption
	for _, o := range adr.Options {
		if slices.Contains(ids, o.ID) {
			prev = append(prev, o)
		}
	}
	decision = strings.TrimSpace(adr.Decision)
	if text := chosenText(prev); len(prev) > 0 && strings.HasPrefix(decision, text) {
		decision = strings.TrimSpace(strings.TrimPrefix(decision, text))
	}
	generated := map[string]bool{}
	for _, o := range adr.Options {
		generated[altLine(o)] = true
	}
	var keep []string
	for _, l := range strings.Split(adr.Alternatives, "\n") {
		if !generated[strings.TrimSpace(l)] {
			keep = append(keep, l)
		}
	}
	alternatives = strings.TrimSpace(strings.Join(keep, "\n"))
	return decision, alternatives
}

// pickOptions resolves the answer to options in their order: exactly one
// for ordinary decisions, one or more for decisions with select many.
func pickOptions(adr ADR, choice string, choices []string) ([]ADROption, error) {
	want := map[string]bool{}
	for _, c := range choices {
		if c = strings.TrimSpace(c); c != "" {
			want[c] = true
		}
	}
	if len(want) == 0 && choice != "" && choice != ChoiceNone {
		want[choice] = true
	}
	if len(want) == 0 || want[ChoiceNone] || (len(want) > 1 && adr.Select != SelectMany) {
		return nil, invalid("validation.decide_choice", nil, "choose one of the options or none")
	}
	var out []ADROption
	for _, o := range adr.Options {
		if want[o.ID] {
			out = append(out, o)
		}
	}
	if len(out) != len(want) {
		return nil, invalid("validation.decide_choice", nil, "choose one of the options or none")
	}
	return out, nil
}

// OpenOptions renders the options of a proposed decision as Markdown
// ("" when the decision is not open or has none).
func OpenOptions(content []byte) string {
	var adr ADR
	if json.Unmarshal(content, &adr) != nil || adr.Status != "proposed" || len(adr.Options) == 0 {
		return ""
	}
	var b strings.Builder
	if adr.Select == SelectMany {
		b.WriteString("(Several options can be chosen together.)\n\n")
	}
	for _, o := range adr.Options {
		fmt.Fprintf(&b, "### %s\n\n", o.Title)
		if o.Description != "" {
			b.WriteString(o.Description + "\n\n")
		}
	}
	return strings.TrimSpace(b.String())
}

// ResponsesMarkdown lists the answers to a decision ("" when there are none).
func ResponsesMarkdown(content []byte) string {
	var adr ADR
	if json.Unmarshal(content, &adr) != nil || len(adr.Responses) == 0 {
		return ""
	}
	var b strings.Builder
	for _, r := range adr.Responses {
		choice := "nothing fits"
		switch {
		case r.Choice == ChoiceAccept:
			choice = "accepted it"
		case r.Choice == ChoiceReject:
			choice = "rejected it"
		case r.Choice == ChoiceNone && len(adr.Options) == 0:
			choice = "asked for changes"
		case r.Choice != ChoiceNone && r.Changed:
			choice = "changed the choice to " + r.Option
		case r.Choice != ChoiceNone:
			choice = "chose " + r.Option
		case r.Changed:
			choice = "reopened it: nothing fits"
		}
		fmt.Fprintf(&b, "- %s, %s: %s", r.At.UTC().Format(time.DateOnly), r.By, choice)
		if r.Comment != "" {
			fmt.Fprintf(&b, " — %s", strings.ReplaceAll(r.Comment, "\n", " "))
		}
		b.WriteString("\n")
	}
	return strings.TrimSpace(b.String())
}
