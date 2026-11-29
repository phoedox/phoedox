package core

import (
	"context"
	"encoding/json"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

// Task boards (ADR-0030): a board is a document of type "board" holding its
// columns; tasks are its cards with their own table, so moving a card does
// not create a document version.

// Board is the content of a board document.
type Board struct {
	Description string        `json:"description,omitempty"` // Markdown above the board
	Columns     []BoardColumn `json:"columns"`
}

// BoardColumn is a column; tasks in a Done column count as done.
type BoardColumn struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Done bool   `json:"done,omitempty"`
}

var columnIDRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

// defaultColumns are used when a board is created without columns (the web
// app sends columns named in the user's language).
var defaultColumns = []BoardColumn{{ID: "todo", Name: "To do"}, {ID: "doing", Name: "In progress"}, {ID: "done", Name: "Done", Done: true}}

func boardContent(b *Board) (store.JSON, string, error) {
	if b == nil {
		b = &Board{}
	}
	if len(b.Columns) == 0 {
		b.Columns = slices.Clone(defaultColumns)
	}
	if len(b.Columns) > 20 {
		return nil, "", invalid("validation.board_columns", nil, "a board has 1 to 20 columns")
	}
	seen := map[string]bool{}
	for i := range b.Columns {
		c := &b.Columns[i]
		c.Name = strings.TrimSpace(c.Name)
		if c.ID == "" {
			c.ID = strings.Trim(slugish(c.Name), "-")
		}
		if c.Name == "" || !columnIDRe.MatchString(c.ID) || seen[c.ID] {
			return nil, "", invalid("validation.board_column", map[string]any{"column": c.Name}, "column %q needs a name and a unique id", c.Name)
		}
		seen[c.ID] = true
	}
	j, _ := json.Marshal(b)
	return j, b.Description, nil
}

func slugish(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == 'ä':
			b.WriteString("ae")
		case r == 'ö':
			b.WriteString("oe")
		case r == 'ü':
			b.WriteString("ue")
		case r == 'ß':
			b.WriteString("ss")
		default:
			b.WriteRune('-')
		}
	}
	out := b.String()
	if len(out) > 40 {
		out = out[:40]
	}
	return out
}

func boardOf(doc store.Document) Board {
	var b Board
	_ = json.Unmarshal(doc.Content, &b)
	return b
}

// column finds a column by id or (case-insensitive) name.
func (b Board) column(ref string) (BoardColumn, bool) {
	for _, c := range b.Columns {
		if c.ID == ref || strings.EqualFold(c.Name, ref) {
			return c, true
		}
	}
	return BoardColumn{}, false
}

// afterBoardChange keeps tasks on existing columns: cards of removed columns
// move to the first column.
func (s *Service) afterBoardChange(ctx context.Context, doc store.Document) {
	b := boardOf(doc)
	if len(b.Columns) == 0 {
		return
	}
	ids := make([]string, len(b.Columns))
	for i, c := range b.Columns {
		ids[i] = c.ID
	}
	_ = s.DB.MoveOrphanTasks(ctx, doc.ID, ids, b.Columns[0].ID, b.Columns[0].Done)
}

// TaskInput creates a task; TaskPatch changes one (nil = unchanged).
type TaskInput struct {
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	Column      string   `json:"column,omitempty"`   // id or name; default: first column
	Assignee    string   `json:"assignee,omitempty"` // user id or e-mail of a project member, or free text such as "Claude"
	Due         string   `json:"due,omitempty"`      // YYYY-MM-DD
	Priority    int      `json:"priority,omitempty"` // 0 none … 3 high
	Labels      []string `json:"labels,omitempty"`
	// Documents are pages, decisions or other documents to link: slugs, ids
	// or decision numbers like ADR-0003 (ADR-0064).
	Documents []string `json:"documents,omitempty"`
	// Subtasks are the card's checklist: title, done and an optional due date.
	Subtasks []store.Subtask `json:"subtasks,omitempty" jsonschema:"checklist of the card: [{title, done, due}]"`
}

type TaskPatch struct {
	Title       *string   `json:"title,omitempty"`
	Description *string   `json:"description,omitempty"`
	Column      *string   `json:"column,omitempty"`
	Position    *float64  `json:"position,omitempty"` // within the column; default: end when the column changes
	Assignee    *string   `json:"assignee,omitempty"` // "" removes
	Due         *string   `json:"due,omitempty"`
	Priority    *int      `json:"priority,omitempty"`
	Labels      *[]string `json:"labels,omitempty"`
	Board       *string   `json:"board,omitempty"` // move to another board of the project
	// Documents replaces the linked documents (slugs, ids or ADR-0003);
	// an empty list removes them all.
	Documents *[]string `json:"documents,omitempty" jsonschema:"replaces the linked pages and decisions (slugs, ids or ADR-0003); an empty list removes them"`
	// Subtasks replaces the checklist; keep the ids of existing items.
	Subtasks *[]store.Subtask `json:"subtasks,omitempty" jsonschema:"replaces the whole checklist [{id, title, done, due}]; keep the ids of existing items (read them with list_tasks); an empty list removes all"`
}

const maxSubtasks = 100

// cleanSubtasks checks a checklist: titles 1–300 characters, at most 100
// items, valid dates; new items get an id.
// checklistRe matches a Markdown checklist item: "- [ ] text" or "* [x] text".
var checklistRe = regexp.MustCompile(`^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$`)

// checklistToSubtasks moves the Markdown checklist of a description into
// subtasks; the rest of the description stays. Without a checklist the
// description comes back unchanged and subtasks is nil.
func checklistToSubtasks(desc string) (string, []store.Subtask) {
	var subs []store.Subtask
	var rest []string
	fence := "" // checklist lines inside a code block stay text
	for _, line := range strings.Split(desc, "\n") {
		if t := strings.TrimSpace(line); strings.HasPrefix(t, "```") || strings.HasPrefix(t, "~~~") {
			switch {
			case fence == "":
				fence = t[:3]
			case strings.HasPrefix(t, fence) && strings.Trim(t, "`~") == "":
				fence = ""
			}
		}
		if m := checklistRe.FindStringSubmatch(line); m != nil && fence == "" && len(subs) < maxSubtasks && len([]rune(m[2])) <= 300 {
			subs = append(subs, store.Subtask{ID: newID(), Title: m[2], Done: m[1] != " "})
			continue
		}
		rest = append(rest, line)
	}
	if len(subs) == 0 {
		return desc, nil
	}
	return strings.TrimSpace(regexp.MustCompile(`\n{3,}`).ReplaceAllString(strings.Join(rest, "\n"), "\n\n")), subs
}

func cleanSubtasks(in []store.Subtask) ([]store.Subtask, error) {
	if len(in) > maxSubtasks {
		return nil, invalid("validation.subtasks_count", map[string]any{"max": maxSubtasks}, "at most %d subtasks", maxSubtasks)
	}
	out := make([]store.Subtask, 0, len(in))
	seen := map[string]bool{}
	for _, st := range in {
		st.Title = strings.TrimSpace(st.Title)
		if st.Title == "" || len([]rune(st.Title)) > 300 {
			return nil, invalid("validation.subtask_title", nil, "every subtask needs a title of up to 300 characters")
		}
		if st.Due != "" {
			if _, err := time.Parse("2006-01-02", st.Due); err != nil {
				return nil, invalid("validation.due", nil, "due must be YYYY-MM-DD")
			}
		}
		if st.ID == "" || seen[st.ID] || len(st.ID) > 40 {
			st.ID = newID()
		}
		seen[st.ID] = true
		out = append(out, st)
	}
	return out, nil
}

// boardAccess loads a board document with the needed role.
func (s *Service) boardAccess(ctx context.Context, a Actor, ref, boardRef, need string) (store.Project, store.Document, error) {
	p, doc, err := s.docAccess(ctx, a, ref, boardRef, need)
	if err != nil {
		return p, doc, err
	}
	if doc.Type != store.DocBoard {
		return p, doc, invalid("validation.not_a_board", nil, "this document is not a board")
	}
	if rank[need] > rank[store.RoleReader] && a.Via == "mcp" && p.AIWriteMode != AIDirect {
		// Tasks have no suggestions; AI clients change them only when allowed to write directly.
		return p, doc, invalid("validation.ai_tasks_direct", nil, "AI clients change tasks only in projects where AI writes directly")
	}
	return p, doc, nil
}

// assignee resolves an assignee: a project member (id or e-mail) becomes a
// user id, anything else is kept as free text (e.g. "Claude", "ChatGPT").
// An e-mail of someone who is not a member stays an error, it is a typo or a
// missing invitation.
func (s *Service) assignee(ctx context.Context, p store.Project, ref string) (id, text string, err error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", "", nil
	}
	if id, err := s.resolveAssignee(ctx, p, ref); err == nil {
		return id, "", nil
	}
	if strings.Contains(ref, "@") {
		return "", "", invalid("validation.assignee", map[string]any{"user": ref}, "%q is not a member of this project", ref)
	}
	if r := []rune(ref); len(r) > 60 {
		ref = string(r[:60])
	}
	return "", ref, nil
}

func (s *Service) resolveAssignee(ctx context.Context, p store.Project, ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", nil
	}
	var u store.User
	var err error
	if strings.Contains(ref, "@") {
		u, err = s.DB.UserByEmail(ctx, ref)
	} else {
		u, err = s.DB.UserByID(ctx, ref)
	}
	if err == nil {
		if m, err2 := s.DB.ProjectFor(ctx, p.ID, u.ID); err2 == nil && m.Role != "" && m.Role != store.RoleDoc {
			return u.ID, nil
		}
	}
	return "", invalid("validation.assignee", map[string]any{"user": ref}, "%q is not a member of this project", ref)
}

func validDue(d string) error {
	if d == "" {
		return nil
	}
	if _, err := time.Parse("2006-01-02", d); err != nil {
		return invalid("validation.due", nil, "due must be YYYY-MM-DD")
	}
	return nil
}

func cleanLabels(in []string) []string {
	out := []string{}
	for _, l := range in {
		l = strings.TrimSpace(strings.ReplaceAll(l, ",", " "))
		if l != "" && !slices.Contains(out, l) && len(out) < 10 {
			out = append(out, l)
		}
	}
	return out
}

// Tasks lists the tasks of a project, one board or one assignee.
func (s *Service) Tasks(ctx context.Context, a Actor, ref string, boardRef, column, assignee string, open bool) ([]store.Task, error) {
	f := store.TaskFilter{Open: open}
	var p store.Project
	var err error
	if boardRef != "" {
		var doc store.Document
		if p, doc, err = s.boardAccess(ctx, a, ref, boardRef, store.RoleVisitor); err != nil {
			return nil, err
		}
		f.BoardID = doc.ID
		if column != "" {
			if c, ok := boardOf(doc).column(column); ok {
				f.Column = c.ID
			} else {
				return []store.Task{}, nil
			}
		}
	} else if p, err = s.project(ctx, a, ref, store.RoleDoc); err != nil {
		return nil, err
	}
	if assignee == "me" {
		f.AssigneeID = a.User.ID
	} else if assignee != "" {
		var text string
		if f.AssigneeID, text, err = s.assignee(ctx, p, assignee); err == nil && text != "" {
			f.AssigneeText = text
		}
		if err != nil {
			return nil, err
		}
	}
	list, err := s.DB.ListTasks(ctx, p.ID, f)
	if err != nil {
		return nil, err
	}
	see, err := s.docFilter(ctx, a, p)
	if err != nil {
		return nil, err
	}
	out := list[:0]
	for _, t := range list {
		if see(t.BoardID, false) || boardRef != "" {
			out = append(out, t)
		}
	}
	s.attachCodeLinks(ctx, p.ID, out)
	s.attachTaskDocs(ctx, a, p, out)
	s.attachMinutes(ctx, p.ID, out)
	s.attachFeedback(ctx, p.ID, out)
	return out, nil
}

// CreateTask adds a card to a board (at the end of its column).
func (s *Service) CreateTask(ctx context.Context, a Actor, ref, boardRef string, in TaskInput) (store.Task, error) {
	p, doc, err := s.boardAccess(ctx, a, ref, boardRef, store.RoleEditor)
	if err != nil {
		return store.Task{}, err
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return store.Task{}, invalid("validation.title_required", nil, "title is required")
	}
	b := boardOf(doc)
	col := b.Columns[0]
	if in.Column != "" {
		var ok bool
		if col, ok = b.column(in.Column); !ok {
			return store.Task{}, invalid("validation.board_column_unknown", map[string]any{"column": in.Column}, "unknown column %q", in.Column)
		}
	}
	if err := validDue(in.Due); err != nil {
		return store.Task{}, err
	}
	assignee, assigneeText, err := s.assignee(ctx, p, in.Assignee)
	if err != nil {
		return store.Task{}, err
	}
	pos, err := s.DB.MaxTaskPosition(ctx, doc.ID, col.ID)
	if err != nil {
		return store.Task{}, err
	}
	now := store.Now()
	if len(in.Subtasks) == 0 {
		// A checklist in the description becomes the card's subtasks.
		in.Description, in.Subtasks = checklistToSubtasks(in.Description)
	}
	subs, err := cleanSubtasks(in.Subtasks)
	if err != nil {
		return store.Task{}, err
	}
	t := store.Task{ID: newID(), ProjectID: p.ID, BoardID: doc.ID, Column: col.ID, Position: pos + 1, Title: in.Title, Description: in.Description,
		AssigneeID: assignee, AssigneeText: assigneeText, Due: in.Due, Priority: min(max(in.Priority, 0), 3), Labels: cleanLabels(in.Labels), CreatedBy: a.String(), CreatedAt: now, UpdatedAt: now, Subtasks: subs}
	if col.Done {
		t.DoneAt = now
	}
	docIDs, err := s.resolveTaskDocs(ctx, a, p, in.Documents)
	if err != nil {
		return t, err
	}
	// Pages and decisions linked in the description ([[ADR-0009]]) are linked to the card too.
	for _, id := range s.descDocs(ctx, a, p, in.Description) {
		if !slices.Contains(docIDs, id) && len(docIDs) < maxTaskDocs {
			docIDs = append(docIDs, id)
		}
	}
	if err := s.DB.SaveTask(ctx, t); err != nil {
		return t, err
	}
	if len(docIDs) > 0 {
		if err := s.DB.SetTaskDocs(ctx, p.ID, t.ID, docIDs, a.String()); err != nil {
			return t, err
		}
	}
	s.event(ctx, a, "task.create", t.ID, map[string]any{"board": doc.ID, "title": t.Title, "column": t.Column, "documents": docIDs})
	s.taskChanged(ctx, a, p, doc, t, "task.create")
	s.notifyAssignee(ctx, a, p, doc, t)
	t, err = s.DB.GetTask(ctx, p.ID, t.ID)
	return s.withTaskExtras(ctx, a, p, t), err
}

// UpdateTask changes or moves a card.
func (s *Service) UpdateTask(ctx context.Context, a Actor, ref, id string, patch TaskPatch) (store.Task, error) {
	p, err := s.project(ctx, a, ref, store.RoleDoc)
	if err != nil {
		return store.Task{}, err
	}
	t, err := s.DB.GetTask(ctx, p.ID, id)
	if err != nil {
		return t, err
	}
	boardRef, oldBoard := t.BoardID, t.BoardID
	if patch.Board != nil {
		boardRef = *patch.Board
	}
	_, doc, err := s.boardAccess(ctx, a, ref, boardRef, store.RoleEditor)
	if err != nil {
		return t, err
	}
	if doc.ID != t.BoardID { // moving away also needs edit rights on the old board
		if _, _, err := s.boardAccess(ctx, a, ref, t.BoardID, store.RoleEditor); err != nil {
			return t, err
		}
	}
	b := boardOf(doc)
	moved := doc.ID != t.BoardID
	t.BoardID = doc.ID
	if patch.Title != nil {
		if strings.TrimSpace(*patch.Title) == "" {
			return t, invalid("validation.title_required", nil, "title is required")
		}
		t.Title = strings.TrimSpace(*patch.Title)
	}
	if patch.Description != nil {
		t.Description = *patch.Description
	}
	col, ok := b.column(t.Column)
	if patch.Column != nil {
		if col, ok = b.column(*patch.Column); !ok {
			return t, invalid("validation.board_column_unknown", map[string]any{"column": *patch.Column}, "unknown column %q", *patch.Column)
		}
		moved = moved || col.ID != t.Column
	} else if !ok {
		col, moved = b.Columns[0], true
	}
	t.Column = col.ID
	if patch.Position != nil {
		t.Position = *patch.Position
	} else if moved {
		pos, err := s.DB.MaxTaskPosition(ctx, doc.ID, col.ID)
		if err != nil {
			return t, err
		}
		t.Position = pos + 1
	}
	wasDone := !t.DoneAt.IsZero()
	if col.Done && t.DoneAt.IsZero() {
		t.DoneAt = store.Now()
	} else if !col.Done {
		t.DoneAt = store.Time{}
	}
	oldAssignee := t.AssigneeID
	if patch.Assignee != nil {
		if t.AssigneeID, t.AssigneeText, err = s.assignee(ctx, p, *patch.Assignee); err != nil {
			return t, err
		}
	}
	if patch.Due != nil {
		if err := validDue(*patch.Due); err != nil {
			return t, err
		}
		t.Due = *patch.Due
	}
	if patch.Priority != nil {
		t.Priority = min(max(*patch.Priority, 0), 3)
	}
	if patch.Subtasks != nil {
		subs, err := cleanSubtasks(*patch.Subtasks)
		if err != nil {
			return store.Task{}, err
		}
		t.Subtasks = subs
	}
	if patch.Labels != nil {
		t.Labels = cleanLabels(*patch.Labels)
	}
	if patch.Description != nil {
		// A checklist in the description becomes subtasks, after the existing ones.
		if rest, subs := checklistToSubtasks(t.Description); len(subs) > 0 && len(t.Subtasks)+len(subs) <= maxSubtasks {
			t.Description = rest
			t.Subtasks = append(t.Subtasks, subs...)
		}
	}
	var docIDs []string
	if patch.Documents != nil {
		if docIDs, err = s.resolveTaskDocs(ctx, a, p, *patch.Documents); err != nil {
			return t, err
		}
	}
	t.UpdatedAt = store.Now()
	if err := s.DB.SaveTask(ctx, t); err != nil {
		return t, err
	}
	if wasDone != !t.DoneAt.IsZero() {
		// Topics from feedback portals follow their tickets.
		s.feedbackTaskDone(ctx, t.ID)
	}
	if patch.Documents != nil {
		// Documents the actor cannot see stay linked.
		see, err := s.docFilter(ctx, a, p)
		if err != nil {
			return t, err
		}
		if cur, err := s.DB.TaskDocs(ctx, p.ID, t.ID); err == nil {
			for _, d := range cur {
				if !see(d.ID, d.Restricted) && !slices.Contains(docIDs, d.ID) {
					docIDs = append(docIDs, d.ID)
				}
			}
		}
		if err := s.DB.SetTaskDocs(ctx, p.ID, t.ID, docIDs, a.String()); err != nil {
			return t, err
		}
	}
	if patch.Description != nil {
		// Pages and decisions newly linked in the description join the card's links.
		if extra := s.descDocs(ctx, a, p, t.Description); len(extra) > 0 {
			if cur, err := s.DB.TaskDocs(ctx, p.ID, t.ID); err == nil {
				ids := make([]string, 0, len(cur)+len(extra))
				for _, d := range cur {
					ids = append(ids, d.ID)
				}
				changed := false
				for _, id := range extra {
					if !slices.Contains(ids, id) && len(ids) < maxTaskDocs {
						ids = append(ids, id)
						changed = true
					}
				}
				if changed {
					if err := s.DB.SetTaskDocs(ctx, p.ID, t.ID, ids, a.String()); err != nil {
						return t, err
					}
				}
			}
		}
	}
	s.event(ctx, a, "task.update", t.ID, map[string]any{"board": t.BoardID, "column": t.Column, "patch": patch})
	s.taskChanged(ctx, a, p, doc, t, "task.update")
	if oldBoard != doc.ID {
		s.relinkBoard(ctx, p, oldBoard)
		s.boardChanged(a, oldBoard, t.ID, "task.delete")
	}
	if t.AssigneeID != "" && t.AssigneeID != oldAssignee {
		s.notifyAssignee(ctx, a, p, doc, t)
	}
	t, err = s.DB.GetTask(ctx, p.ID, t.ID)
	return s.withTaskExtras(ctx, a, p, t), err
}

// DeleteTask removes a card.
func (s *Service) DeleteTask(ctx context.Context, a Actor, ref, id string) error {
	p, err := s.project(ctx, a, ref, store.RoleDoc)
	if err != nil {
		return err
	}
	t, err := s.DB.GetTask(ctx, p.ID, id)
	if err != nil {
		return err
	}
	if _, _, err := s.boardAccess(ctx, a, ref, t.BoardID, store.RoleEditor); err != nil {
		return err
	}
	if err := s.DB.DeleteTask(ctx, p.ID, id); err != nil {
		return err
	}
	s.event(ctx, a, "task.delete", id, map[string]any{"board": t.BoardID, "title": t.Title})
	s.unindex(ctx, id)
	s.relinkBoard(ctx, p, t.BoardID)
	s.boardChanged(a, t.BoardID, id, "task.delete")
	return nil
}

// notifyAssignee tells a person that a task was assigned to them (not
// when they took it themselves).
func (s *Service) notifyAssignee(ctx context.Context, a Actor, p store.Project, board store.Document, t store.Task) {
	if t.AssigneeID == "" || t.AssigneeID == a.User.ID {
		return
	}
	u, err := s.DB.UserByID(ctx, t.AssigneeID)
	if err != nil || !s.canRead(ctx, u, p, board) {
		return
	}
	s.notify(ctx, u, Note{Kind: "task.assigned", ProjectID: p.ID, Project: p.Name, Subject: t.ID, Title: t.Title, Body: excerpt(t.Description, 400),
		Link: "/p/" + p.Slug + "/d/" + board.Slug + "?task=" + t.ID, Actor: a.User.Name})
}

// taskChanged keeps search, mentions and open boards up to date.
func (s *Service) taskChanged(ctx context.Context, a Actor, p store.Project, board store.Document, t store.Task, kind string) {
	s.indexTask(ctx, board, t)
	s.relinkBoard(ctx, p, board.ID)
	s.boardChanged(a, board.ID, t.ID, kind)
}

// indexTask puts a card into the search index; Subtype holds the board id
// so search can check that the board is visible.
func (s *Service) indexTask(ctx context.Context, board store.Document, t store.Task) {
	body := plainMarkdown(t.Description)
	if t.AssigneeText != "" {
		body += "\n" + t.AssigneeText
	}
	if len(t.Labels) > 0 {
		body += "\n" + strings.Join(t.Labels, " ")
	}
	if err := s.DB.IndexPut(ctx, store.IndexEntry{RefID: t.ID, Kind: "task", ProjectID: t.ProjectID, Slug: board.Slug,
		Subtype: board.ID, Title: t.Title, Body: body}); err != nil {
		slog.Warn("search index update failed", "task", t.ID, "err", err)
	}
}

// relinkBoard recomputes which entries a board mentions: its description
// and the titles and descriptions of its cards.
func (s *Service) relinkBoard(ctx context.Context, p store.Project, boardID string) {
	doc, err := s.DB.GetDocument(ctx, p.ID, boardID)
	if err != nil {
		return
	}
	s.linkMentions(ctx, p, doc.ID, boardOf(doc).Description)
}

// MyTask is an open task of the actor with its project.
type MyTask struct {
	store.Task
	ProjectSlug string `json:"projectSlug"`
	ProjectName string `json:"projectName"`
}

// MyTasks lists the open tasks assigned to the actor in all visible
// projects, due ones first.
func (s *Service) MyTasks(ctx context.Context, a Actor) ([]MyTask, error) {
	ps, err := s.Projects(ctx, a)
	if err != nil {
		return nil, err
	}
	out := []MyTask{}
	for _, p := range ps {
		tasks, err := s.DB.ListTasks(ctx, p.ID, store.TaskFilter{AssigneeID: a.User.ID, Open: true})
		if err != nil {
			return nil, err
		}
		if len(tasks) == 0 {
			continue
		}
		see, err := s.docFilter(ctx, a, p)
		if err != nil {
			return nil, err
		}
		restricted, err := s.DB.RestrictedDocs(ctx, []string{p.ID})
		if err != nil {
			return nil, err
		}
		for _, t := range tasks {
			if p.Role == store.RoleOwner || see(t.BoardID, restricted[t.BoardID]) {
				out = append(out, MyTask{Task: t, ProjectSlug: p.Slug, ProjectName: p.Name})
			}
		}
	}
	slices.SortStableFunc(out, func(x, y MyTask) int {
		switch {
		case x.Due != "" && y.Due == "":
			return -1
		case x.Due == "" && y.Due != "":
			return 1
		case x.Due != y.Due:
			return strings.Compare(x.Due, y.Due)
		}
		return y.Priority - x.Priority
	})
	return out, nil
}
