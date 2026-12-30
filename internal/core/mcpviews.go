package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"regexp"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

// Views in AI chats (MCP Apps, ADR-0133): the MCP tools show_board,
// show_page, show_app and show_graph answer hosts such as Claude or ChatGPT
// with an interactive view. A click in a view (move a card, tick a
// checklist item, choose a decision option) is the person's own action,
// not the AI's: it runs with Via "mcpapp", so AI write rules do not apply,
// and the event names the MCP App as the channel. The view proves it was
// opened for this person, project and document with a sealed token that
// the show tool puts into the result's _meta (hosts do not hand _meta to
// the model).

// ViaMCPApp is the channel of clicks in a view inside an AI chat.
const ViaMCPApp = "mcpapp"

// ViewKind is what a view shows.
const (
	ViewBoard    = "board"
	ViewPage     = "page"
	ViewDecision = "decision"
)

const viewTTL = 24 * time.Hour

type viewClaims struct {
	Tenant  string `json:"t"`
	User    string `json:"u"`
	Project string `json:"p"`
	Doc     string `json:"d"`
	Kind    string `json:"k"`
	Exp     int64  `json:"e"`
}

// SealView gives a view the token it sends with every click: it binds the
// person, the project, the document and the kind of view.
func (s *Service) SealView(ctx context.Context, a Actor, projectID, docID, kind string) (string, error) {
	raw, _ := json.Marshal(viewClaims{Tenant: store.TenantOf(ctx), User: a.User.ID, Project: projectID, Doc: docID, Kind: kind, Exp: time.Now().Add(viewTTL).Unix()})
	if s.Box == nil {
		return base64.RawURLEncoding.EncodeToString([]byte(frameKey + "|" + string(raw))), nil
	}
	sealed, err := s.Box.Seal(raw, "mcp-view")
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString([]byte(sealed)), nil
}

func (s *Service) openView(tok string) (viewClaims, error) {
	var c viewClaims
	raw, err := base64.RawURLEncoding.DecodeString(tok)
	if err != nil {
		return c, ErrForbidden
	}
	var plain []byte
	if s.Box == nil {
		k, rest, ok := strings.Cut(string(raw), "|")
		if !ok || k != frameKey {
			return c, ErrForbidden
		}
		plain = []byte(rest)
	} else if plain, err = s.Box.Open(string(raw), "mcp-view"); err != nil {
		return c, ErrForbidden
	}
	if json.Unmarshal(plain, &c) != nil || time.Now().Unix() > c.Exp {
		return c, ErrForbidden
	}
	return c, nil
}

// ViewAction is a click in a view.
type ViewAction struct {
	Token  string `json:"token"`
	Action string `json:"action"` // move_task | subtask | decide | tick
	// move_task and subtask: the card; move_task: the target column;
	// subtask: the checklist item and its new state.
	Task    string `json:"task,omitempty"`
	Column  string `json:"column,omitempty"`
	Subtask string `json:"subtask,omitempty"`
	Done    bool   `json:"done,omitempty"`
	// decide: the chosen option (or "none"), several options, a comment.
	Choice  string   `json:"choice,omitempty"`
	Choices []string `json:"choices,omitempty"`
	Comment string   `json:"comment,omitempty"`
	// tick: the n-th checkbox of the page (from 0), its new state and the
	// number of checkboxes the view shows.
	N       int  `json:"n,omitempty"`
	Checked bool `json:"checked,omitempty"`
	Count   int  `json:"count,omitempty"`
	// Version is the document version the view shows (pages, decisions).
	Version int `json:"version,omitempty"`
}

// ViewTarget is the document a view shows, for re-reading it after a click.
type ViewTarget struct {
	Project string // project id
	Doc     string // document id
	Kind    string
}

// DoViewAction runs a click in a view as the person. Only MCP clients
// send it, with a token from a show tool of the same person; the project
// must still be visible to AI clients.
func (s *Service) DoViewAction(ctx context.Context, a Actor, in ViewAction) (ViewTarget, error) {
	if a.Via != "mcp" || a.Plugin != "" || a.User.ID == "" {
		return ViewTarget{}, ErrForbidden
	}
	c, err := s.openView(in.Token)
	if err != nil || c.Tenant != store.TenantOf(ctx) || c.User != a.User.ID {
		return ViewTarget{}, ErrForbidden
	}
	t := ViewTarget{Project: c.Project, Doc: c.Doc, Kind: c.Kind}
	// The AI client must still see the page (AI access may be off by now).
	if _, _, err := s.docAccess(ctx, a, c.Project, c.Doc, store.RoleVisitor); err != nil {
		return t, err
	}
	person := a
	person.Via = ViaMCPApp
	switch {
	case in.Action == "move_task" && c.Kind == ViewBoard:
		task, err := s.viewTask(ctx, c, in.Task)
		if err != nil {
			return t, err
		}
		col := in.Column
		_, err = s.UpdateTask(ctx, person, c.Project, task.ID, TaskPatch{Column: &col})
		return t, err
	case in.Action == "subtask" && c.Kind == ViewBoard:
		task, err := s.viewTask(ctx, c, in.Task)
		if err != nil {
			return t, err
		}
		subs := append([]store.Subtask(nil), task.Subtasks...)
		found := false
		for i := range subs {
			if subs[i].ID == in.Subtask {
				subs[i].Done, found = in.Done, true
			}
		}
		if !found {
			return t, ErrNotFound
		}
		_, err = s.UpdateTask(ctx, person, c.Project, task.ID, TaskPatch{Subtasks: &subs})
		return t, err
	case in.Action == "decide" && c.Kind == ViewDecision:
		_, err := s.Decide(ctx, person, c.Project, c.Doc, DecideInput{Choice: in.Choice, Choices: in.Choices, Comment: in.Comment, ExpectVersion: in.Version})
		return t, err
	case in.Action == "tick" && c.Kind == ViewPage:
		_, doc, err := s.docAccess(ctx, person, c.Project, c.Doc, store.RoleEditor)
		if err != nil {
			return t, err
		}
		var content struct {
			Markdown string `json:"markdown"`
		}
		_ = json.Unmarshal(doc.Content, &content)
		md, ok := ToggleTaskMarker(content.Markdown, in.N, in.Checked, in.Count)
		if !ok {
			return t, invalid("validation.view_tick", nil, "the checkbox no longer matches the page")
		}
		_, err = s.UpdateDocument(ctx, person, c.Project, c.Doc, DocumentPatch{Markdown: &md, ExpectVersion: in.Version})
		return t, err
	}
	return t, invalid("validation.view_action", nil, "this view does not offer that action")
}

// RoleCanEdit reports whether a project role may change pages and cards.
func RoleCanEdit(role string) bool { return rank[role] >= rank[store.RoleEditor] }

// AppFrameOrigins are the origins app frames load from (for the content
// security policy of views in AI chats); base is the instance's address.
func (s *Service) AppFrameOrigins(base string) []string {
	if d := s.appDomain(); d != "" {
		return []string{"https://*." + d}
	}
	if base == "" {
		return nil
	}
	return []string{base}
}

// viewTask is a card of the board the view shows.
func (s *Service) viewTask(ctx context.Context, c viewClaims, id string) (store.Task, error) {
	task, err := s.DB.GetTask(ctx, c.Project, id)
	if err != nil {
		return task, err
	}
	if task.BoardID != c.Doc {
		return task, ErrNotFound
	}
	return task, nil
}

// Task list items (- [ ] / - [x]) in Markdown, outside code fences: the
// same scan as the web app's page view (web/src/task-toggle.ts).
var (
	taskMarkRe  = regexp.MustCompile(`^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])\](?:[ \t]|$)`)
	taskFenceRe = regexp.MustCompile("^(?:[ \t]*>)*[ \t]{0,3}(`{3,}|~{3,})")
)

// TaskMarkers returns the offsets of the state character of every task
// marker in md, in order.
func TaskMarkers(md string) []int {
	var out []int
	fence := ""
	at := 0
	for _, line := range strings.Split(md, "\n") {
		if f := taskFenceRe.FindStringSubmatch(line); f != nil {
			if fence == "" {
				fence = f[1]
			} else if f[1][0] == fence[0] && len(f[1]) >= len(fence) {
				fence = ""
			}
		} else if fence == "" {
			if m := taskMarkRe.FindStringSubmatchIndex(line); m != nil {
				out = append(out, at+m[3])
			}
		}
		at += len(line) + 1
	}
	return out
}

// ToggleTaskMarker ticks (or unticks) task n of md. rendered is the number
// of checkboxes the reader sees; when it differs from the markers found,
// nothing is changed.
func ToggleTaskMarker(md string, n int, checked bool, rendered int) (string, bool) {
	marks := TaskMarkers(md)
	if len(marks) != rendered || n < 0 || n >= len(marks) {
		return md, false
	}
	c := " "
	if checked {
		c = "x"
	}
	i := marks[n]
	return md[:i] + c + md[i+1:], true
}
