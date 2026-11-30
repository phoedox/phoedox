package core

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/phoedox/phoedox/internal/mail"
	"github.com/phoedox/phoedox/internal/store"
	"github.com/phoedox/phoedox/resources"
)

// Drafts (ADR-0027): editing a Markdown page happens in a draft shared by
// everyone who edits it. Readers, search, MCP reads and webhooks see the
// published content until someone publishes the draft.

// DraftReminder is how long a draft may stay unchanged before its
// participants are reminded (and again after each further period).
const DraftReminder = 14 * 24 * time.Hour

// Participant is someone who worked on a draft.
type Participant struct {
	Actor string `json:"actor"`
	Name  string `json:"name"`
	AI    bool   `json:"ai,omitempty"` // an AI client (MCP)
}

// DraftInfo is a draft as clients see it.
type DraftInfo struct {
	store.Draft
	Slug         string        `json:"slug,omitempty"`
	Participants []Participant `json:"participants"`
	StartedBy    Participant   `json:"startedBy"`
	UpdatedBy    Participant   `json:"updatedBy"`
	// Outdated: the published page changed after the draft started (e.g. a
	// restored version); publishing replaces that change.
	Outdated bool `json:"outdated"`
	// CanEnd tells whether the caller may publish or cancel.
	CanEnd bool `json:"canEnd"`
	// Approval: the project requires an owner's approval (ADR-0042);
	// CanPublish is false for editors there, they request a review.
	Approval   bool `json:"approval"`
	CanPublish bool `json:"canPublish"`
	// FourEyes: a second person publishes (ADR-0093); WroteIt tells that
	// the caller changed the draft, so someone else has to approve.
	FourEyes bool         `json:"fourEyes,omitempty"`
	WroteIt  bool         `json:"wroteIt,omitempty"`
	ReviewBy *Participant `json:"reviewBy,omitempty"`
	// Code is the pull request or branch the draft belongs to.
	Code *DraftCode `json:"code,omitempty"`
}

// DraftCode describes the pull request (or branch) of a draft.
type DraftCode struct {
	Repo   string `json:"repo"` // owner/name
	PR     int    `json:"pr,omitempty"`
	Branch string `json:"branch,omitempty"`
	URL    string `json:"url,omitempty"`
}

// DraftPatch changes a draft.
type DraftPatch struct {
	Markdown *string `json:"markdown,omitempty"`
	// Floorplan replaces the plan of a floor plan draft (live editing).
	Floorplan *Floorplan `json:"floorplan,omitempty"`
	// ADR is a decision's draft (only drafts tied to a pull request).
	ADR *ADR `json:"adr,omitempty"`
	// Content replaces the content of a plugin document's draft; the
	// plugin checks it (doc_validate) like a saved change.
	Content  json.RawMessage `json:"content,omitempty"`
	Title    *string         `json:"title,omitempty"`
	Category *string         `json:"category,omitempty"`
}

// errDraftOnly: drafts exist only for Markdown pages, floor plans and
// documents of plugin types.
func errDraftOnly() error {
	return invalid("validation.draft_markdown", nil, "only Markdown pages, floor plans and plugin documents have drafts")
}

// hasDrafts tells which document types are edited in drafts. A floor plan
// draft keeps the plan as JSON where Markdown drafts keep their text.
// Decisions have drafts only when tied to a pull request (LinkDraftCode);
// their draft holds the decision as JSON, like floor plans.
// Documents of plugin types keep their JSON content in the draft too; their
// element decides whether people edit live in a draft (manifest "drafts").
func hasDrafts(typ string) bool {
	return typ == store.DocMarkdown || typ == store.DocFloorplan || typ == store.DocADR || isPluginType(typ)
}

// jsonDraft: the draft holds the content as JSON instead of Markdown.
func jsonDraft(typ string) bool {
	return typ == store.DocFloorplan || typ == store.DocADR || isPluginType(typ)
}

// draftBody is what a new draft starts from.
func draftBody(doc store.Document) string {
	if jsonDraft(doc.Type) {
		return string(doc.Content)
	}
	return markdownOf(doc)
}

func (s *Service) participants(ctx context.Context, actors []string) []Participant {
	ids := make([]string, 0, len(actors))
	for _, a := range actors {
		if id := store.ActorUserID(a); id != "" {
			ids = append(ids, id)
		}
	}
	names, _ := s.DB.UserNames(ctx, ids)
	out := make([]Participant, 0, len(actors))
	for _, a := range actors {
		p := Participant{Actor: a, Name: names[store.ActorUserID(a)], AI: strings.HasPrefix(a, "mcp:")}
		if ref, ok := strings.CutPrefix(a, "code:"); ok && p.Name == "" {
			// A pull request of a code connection: owner/name#12.
			id, pr, _ := strings.Cut(ref, "#")
			if r, err := s.DB.CodeRepoByID(ctx, id); err == nil {
				p.Name = r.Owner + "/" + r.Name + "#" + pr
			}
		}
		if p.Name == "" {
			p.Name = a
		}
		out = append(out, p)
	}
	return out
}

func (s *Service) draftInfo(ctx context.Context, a Actor, p store.Project, doc store.Document, d store.Draft) DraftInfo {
	info := DraftInfo{Draft: d, Slug: doc.Slug, Participants: s.participants(ctx, d.Participants), Outdated: doc.Version != d.BaseVersion}
	if ps := s.participants(ctx, []string{d.StartedBy, d.UpdatedBy}); len(ps) == 2 {
		info.StartedBy, info.UpdatedBy = ps[0], ps[1]
	}
	info.CanEnd = s.mayEndDraft(a, p, d)
	info.Approval, _ = s.DB.ProjectApproval(ctx, p.ID)
	info.CanPublish = info.CanEnd && (!info.Approval || p.Role == store.RoleOwner)
	if info.FourEyes = s.fourEyes(ctx, p); info.FourEyes {
		info.WroteIt = d.WrittenBy(a.User.ID)
		info.CanPublish = !info.WroteIt && a.Via != "mcp" && rank[p.Role] >= rank[store.RoleEditor] && (!info.Approval || p.Role == store.RoleOwner)
	}
	if d.ReviewBy != "" {
		if ps := s.participants(ctx, []string{d.ReviewBy}); len(ps) == 1 {
			info.ReviewBy = &ps[0]
		}
	}
	if d.CodeRepo != "" {
		if r, err := s.DB.GetCodeRepo(ctx, p.ID, d.CodeRepo); err == nil {
			info.Code = &DraftCode{Repo: r.Owner + "/" + r.Name, PR: d.CodePR, Branch: d.CodeBranch}
			if d.CodePR > 0 {
				info.Code.URL = prURL(r, d.CodePR)
			}
		}
	}
	return info
}

// mayEndDraft: participants with editor rights and project owners may
// publish or cancel a draft.
func (s *Service) mayEndDraft(a Actor, p store.Project, d store.Draft) bool {
	if p.Role == store.RoleOwner {
		return true
	}
	if rank[p.Role] < rank[store.RoleEditor] {
		return false
	}
	return slices.ContainsFunc(d.Participants, func(x string) bool { return store.ActorUserID(x) == a.User.ID })
}

func markdownOf(doc store.Document) string {
	var c struct {
		Markdown string `json:"markdown"`
	}
	_ = json.Unmarshal(doc.Content, &c)
	return c.Markdown
}

// Draft returns the draft of a page (editors only).
func (s *Service) Draft(ctx context.Context, a Actor, ref, docRef string) (DraftInfo, error) {
	p, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleEditor)
	if err != nil {
		return DraftInfo{}, err
	}
	d, err := s.DB.GetDraft(ctx, doc.ID)
	if err != nil {
		return DraftInfo{}, err
	}
	return s.draftInfo(ctx, a, p, doc, d), nil
}

// ProjectDrafts lists the open drafts of a project (editors; others get none).
func (s *Service) ProjectDrafts(ctx context.Context, a Actor, ref string) ([]DraftInfo, error) {
	p, err := s.project(ctx, a, ref, store.RoleDoc)
	if err != nil {
		return nil, err
	}
	out := []DraftInfo{}
	if rank[p.Role] < rank[store.RoleEditor] {
		return out, nil
	}
	list, err := s.DB.ProjectDrafts(ctx, p.ID)
	if err != nil {
		return nil, err
	}
	allowed, err := s.docFilter(ctx, a, p)
	if err != nil {
		return nil, err
	}
	for _, d := range list {
		doc, err := s.DB.GetDocument(ctx, p.ID, d.DocumentID)
		if err != nil || !allowed(doc.ID, doc.Restricted) {
			continue
		}
		out = append(out, s.draftInfo(ctx, a, p, doc, d.Draft))
	}
	return out, nil
}

// StartDraft opens (or joins) the draft of a page for editing.
func (s *Service) StartDraft(ctx context.Context, a Actor, ref, docRef string) (DraftInfo, error) {
	p, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleEditor)
	if err != nil {
		return DraftInfo{}, err
	}
	if !hasDrafts(doc.Type) || doc.Type == store.DocADR {
		return DraftInfo{}, errDraftOnly()
	}
	d, err := s.startDraft(ctx, a, doc)
	if err != nil {
		return DraftInfo{}, err
	}
	return s.draftInfo(ctx, a, p, doc, d), nil
}

// startDraft opens (or joins) a document's draft.
func (s *Service) startDraft(ctx context.Context, a Actor, doc store.Document) (store.Draft, error) {
	d, err := s.DB.GetDraft(ctx, doc.ID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		now := store.Now()
		d = store.Draft{DocumentID: doc.ID, BaseVersion: doc.Version, Title: doc.Title, Category: doc.Category, Markdown: draftBody(doc),
			StartedBy: a.String(), StartedAt: now, UpdatedBy: a.String(), UpdatedAt: now}
		d.AddParticipant(a.String())
		if err := s.DB.SaveDraft(ctx, d); err != nil {
			return d, err
		}
		s.event(ctx, a, "document.draft_start", doc.ID, map[string]int{"base": doc.Version})
	case err != nil:
		return d, err
	default:
		if !slices.Contains(d.Participants, a.String()) {
			d.AddParticipant(a.String())
			if err := s.DB.SaveDraft(ctx, d); err != nil {
				return d, err
			}
		}
	}
	return d, nil
}

// SaveDraft stores changes of the live editor (or a form) in the draft.
func (s *Service) SaveDraft(ctx context.Context, a Actor, ref, docRef string, patch DraftPatch) (DraftInfo, error) {
	p, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleEditor)
	if err != nil {
		return DraftInfo{}, err
	}
	if !hasDrafts(doc.Type) {
		return DraftInfo{}, errDraftOnly()
	}
	if err := s.planFiles(ctx, p, patch.Floorplan); err != nil {
		return DraftInfo{}, err
	}
	if err := s.checkDraftContent(ctx, p, doc.Type, &patch); err != nil {
		return DraftInfo{}, err
	}
	d, err := s.DB.GetDraft(ctx, doc.ID)
	if errors.Is(err, store.ErrNotFound) {
		// Ended meanwhile (published or cancelled): do not silently reopen.
		return DraftInfo{}, invalid("validation.draft_ended", nil, "the draft was published or cancelled")
	}
	if err != nil {
		return DraftInfo{}, err
	}
	if err := applyDraftPatch(&d, doc.Type, patch); err != nil {
		return DraftInfo{}, err
	}
	d.AddWriter(a.String())
	d.UpdatedBy, d.UpdatedAt = a.String(), store.Now()
	if err := s.DB.SaveDraft(ctx, d); err != nil {
		return DraftInfo{}, err
	}
	return s.draftInfo(ctx, a, p, doc, d), nil
}

func applyDraftPatch(d *store.Draft, typ string, patch DraftPatch) error {
	if patch.Title != nil {
		t := strings.TrimSpace(*patch.Title)
		if t == "" {
			return invalid("validation.title_required", nil, "title must not be empty")
		}
		d.Title = t
	}
	if patch.Category != nil {
		d.Category = strings.TrimSpace(*patch.Category)
	}
	if typ == store.DocADR {
		if patch.ADR != nil {
			next := *patch.ADR
			var cur ADR
			_ = json.Unmarshal([]byte(d.Markdown), &cur)
			next.SupersededBy, next.PartlySupersededBy, next.Responses, next.Chosen = cur.SupersededBy, cur.PartlySupersededBy, cur.Responses, cur.Chosen
			c, _, err := content(store.DocADR, "", &next, nil, nil, nil)
			if err != nil {
				return err
			}
			d.Markdown = string(c)
		}
		return nil
	}
	if isPluginType(typ) {
		if patch.Content != nil {
			d.Markdown = string(patch.Content) // checked by checkDraftContent
		}
		return nil
	}
	if typ == store.DocFloorplan {
		if patch.Floorplan != nil {
			c, _, err := floorplanContent(patch.Floorplan)
			if err != nil {
				return err
			}
			d.Markdown = string(c)
		}
		return nil
	}
	if patch.Markdown != nil {
		if _, _, err := content(store.DocMarkdown, *patch.Markdown, nil, nil, nil, nil); err != nil {
			return err
		}
		d.Markdown = strings.TrimRight(*patch.Markdown, "\n") + "\n"
	}
	return nil
}

// draftWrite puts a change made outside the live editor (API, MCP, accepted
// suggestion, restored version) into an open draft. It reports whether a
// draft was open. Live editors reload the draft.
func (s *Service) draftWrite(ctx context.Context, a Actor, p store.Project, cur store.Document, patch DocumentPatch) (DocResult, bool, error) {
	if !hasDrafts(cur.Type) || (patch.Markdown == nil && patch.Floorplan == nil && patch.ADR == nil && patch.Content == nil && patch.Title == nil && patch.Category == nil) {
		return DocResult{}, false, nil
	}
	d, err := s.DB.GetDraft(ctx, cur.ID)
	if errors.Is(err, store.ErrNotFound) {
		return DocResult{}, false, nil
	}
	if err != nil {
		return DocResult{}, true, err
	}
	if err := s.planFiles(ctx, p, patch.Floorplan); err != nil {
		return DocResult{}, true, err
	}
	dp := DraftPatch{Markdown: patch.Markdown, Floorplan: patch.Floorplan, ADR: patch.ADR, Content: patch.Content, Title: patch.Title, Category: patch.Category}
	if err := s.checkDraftContent(ctx, p, cur.Type, &dp); err != nil {
		return DocResult{}, true, err
	}
	if err := applyDraftPatch(&d, cur.Type, dp); err != nil {
		return DocResult{}, true, err
	}
	d.AddWriter(a.String())
	d.UpdatedBy, d.UpdatedAt = a.String(), store.Now()
	if err := s.DB.SaveDraft(ctx, d); err != nil {
		return DocResult{}, true, err
	}
	// Slug and position are not part of the draft: they change right away.
	// Address, folder and order are not reviewed content: they change right
	// away (the draft keeps the folder too, so publishing does not undo it).
	if patch.Slug != nil || patch.Position != nil || patch.After != "" || patch.Category != nil {
		if _, err := s.publishPatch(ctx, a, p, cur, DocumentPatch{Slug: patch.Slug, Position: patch.Position, After: patch.After, Category: patch.Category}); err != nil {
			return DocResult{}, true, err
		}
	}
	s.contentChanged(ctx, a, cur.ID)
	s.event(ctx, a, "document.draft_write", cur.ID, nil)
	info := s.draftInfo(ctx, a, p, cur, d)
	return DocResult{Applied: true, Document: &cur, Draft: &info}, true, nil
}

// PublishDraft makes the draft the published page and ends the session for
// everyone (one version, all participants as co-authors).
func (s *Service) PublishDraft(ctx context.Context, a Actor, ref, docRef string) (DocResult, error) {
	p, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleEditor)
	if err != nil {
		return DocResult{}, err
	}
	if a.Via == "mcp" || a.Plugin != "" {
		return DocResult{}, ErrForbidden // publishing stays with people (ADR-0027)
	}
	d, err := s.DB.GetDraft(ctx, doc.ID)
	if err != nil {
		return DocResult{}, err
	}
	if s.fourEyes(ctx, p) {
		// A second person publishes: someone with edit rights (owners in
		// approval projects) who did not change the draft.
		if d.WrittenBy(a.User.ID) {
			return DocResult{}, invalid("validation.four_eyes", nil, "a second person has to approve your change")
		}
		if rank[p.Role] < rank[store.RoleEditor] {
			return DocResult{}, ErrForbidden
		}
	} else if !s.mayEndDraft(a, p, d) {
		return DocResult{}, ErrForbidden
	}
	if s.needsApproval(ctx, p) {
		return DocResult{}, invalid("validation.approval_required", nil, "an owner has to approve this change")
	}
	if _, ok, err := s.canIn(ctx, a, ref, PermPublish); err != nil || !ok {
		return DocResult{}, invalid("validation.publish_permission", nil, "your role cannot publish; someone else publishes this draft")
	}
	return s.publishDraft(ctx, a, p, doc, d)
}

// publishDraft makes a draft the published page (checks done by callers).
func (s *Service) publishDraft(ctx context.Context, a Actor, p store.Project, doc store.Document, d store.Draft) (DocResult, error) {
	var err error
	res := DocResult{Applied: true, Document: &doc}
	pub := DocumentPatch{Markdown: &d.Markdown, Title: &d.Title, Category: &d.Category}
	changed := d.Title != doc.Title || d.Category != doc.Category
	if doc.Type == store.DocFloorplan {
		var fp Floorplan
		if err := json.Unmarshal([]byte(d.Markdown), &fp); err != nil {
			return DocResult{}, err
		}
		pub.Markdown, pub.Floorplan = nil, &fp
		changed = changed || !sameJSON([]byte(d.Markdown), doc.Content)
	} else if isPluginType(doc.Type) {
		pub.Markdown, pub.Content = nil, json.RawMessage(d.Markdown)
		changed = changed || !sameJSON([]byte(d.Markdown), doc.Content)
	} else if doc.Type == store.DocADR {
		var adr ADR
		if err := json.Unmarshal([]byte(d.Markdown), &adr); err != nil {
			return DocResult{}, err
		}
		pub.Markdown, pub.ADR = nil, &adr
		changed = changed || !sameJSON([]byte(d.Markdown), doc.Content)
	} else {
		changed = changed || d.Markdown != markdownOf(doc)
	}
	if changed {
		res, err = s.publishPatch(context.WithValue(ctx, publishingKey{}, doc.ID), a, p, doc, pub)
		if err != nil {
			return res, err
		}
		var co []string
		for _, x := range d.Participants {
			if id := store.ActorUserID(x); id != "" && id != a.User.ID && !slices.Contains(co, id) {
				co = append(co, id)
			}
		}
		if len(co) > 0 {
			_ = s.DB.SetCoauthors(ctx, doc.ID, res.Document.Version, co)
		}
	}
	if err := s.DB.DeleteDraft(ctx, doc.ID); err != nil {
		return res, err
	}
	s.event(ctx, a, "document.draft_publish", doc.ID, map[string]any{"changed": changed, "participants": d.Participants, "approved": d.ReviewBy != ""})
	if d.ReviewBy != "" {
		s.notifyParticipants(ctx, a, p, doc, d, "draft.approved", "")
	}
	s.draftEnded(ctx, a, doc.ID, "published")
	return res, nil
}

// CancelDraft discards the draft of all participants and ends the session.
func (s *Service) CancelDraft(ctx context.Context, a Actor, ref, docRef string) error {
	p, doc, err := s.docAccess(ctx, a, ref, docRef, store.RoleEditor)
	if err != nil {
		return err
	}
	if a.Via == "mcp" || a.Plugin != "" {
		return ErrForbidden
	}
	d, err := s.DB.GetDraft(ctx, doc.ID)
	if err != nil {
		return err
	}
	if !s.mayEndDraft(a, p, d) {
		return ErrForbidden
	}
	if err := s.DB.DeleteDraft(ctx, doc.ID); err != nil {
		return err
	}
	s.event(ctx, a, "document.draft_cancel", doc.ID, map[string]any{"participants": d.Participants})
	s.draftEnded(ctx, a, doc.ID, "cancelled")
	return nil
}

func (s *Service) draftEnded(ctx context.Context, a Actor, docID, reason string) {
	if s.OnDraftEnd != nil {
		s.OnDraftEnd(ctx, docID, reason, a.User.Name)
	}
}

// RemindDrafts reminds the participants of drafts unchanged for
// DraftReminder (System context, all tenants). Drafts are never discarded.
func (s *Service) RemindDrafts(ctx context.Context, now time.Time) {
	before := store.Time{Time: now.Add(-DraftReminder)}
	due, err := s.DB.DueDrafts(ctx, before)
	if err != nil {
		slog.Warn("draft reminders", "err", err)
		return
	}
	for _, d := range due {
		tctx := store.WithTenant(ctx, d.TenantID)
		doc, err := s.DB.GetDocument(tctx, d.ProjectID, d.DocumentID)
		if err != nil {
			continue
		}
		p, err := s.DB.ProjectFor(tctx, d.ProjectID, "")
		if err != nil {
			continue
		}
		sent := map[string]bool{}
		for _, actor := range d.Participants {
			id := store.ActorUserID(actor)
			if id == "" || sent[id] {
				continue
			}
			sent[id] = true
			u, err := s.DB.UserByID(tctx, id)
			if err != nil || u.Disabled {
				continue
			}
			s.mailDraftReminder(tctx, u, p, doc, d.Draft, now)
		}
		_ = s.DB.MarkDraftReminded(tctx, d.DocumentID, store.Time{Time: now})
		_ = s.DB.AddEvent(tctx, "system", "document.draft_reminder", d.DocumentID, map[string]int{"days": int(now.Sub(d.UpdatedAt.Time).Hours() / 24)})
	}
}

func (s *Service) mailDraftReminder(ctx context.Context, u store.User, p store.Project, doc store.Document, d store.Draft, now time.Time) {
	if s.Mail == nil || !s.Mail.Enabled() || s.PublicURL == "" {
		return
	}
	locale := u.Locale
	if locale == "" {
		locale = s.DefaultLocale
	}
	subject, body, err := resources.Mail("draft", locale, map[string]any{
		"Name": u.Name, "Title": d.Title, "Project": p.Name, "Days": int(now.Sub(d.UpdatedAt.Time).Hours() / 24),
		"Link": s.PublicURL + "/p/" + p.Slug + "/d/" + doc.Slug,
	})
	if err == nil {
		err = s.Mail.Send(ctx, mail.Message{To: u.Email, Subject: subject, Body: body, OrgID: p.OrgID, Lang: locale})
	}
	if err != nil {
		slog.Warn("draft reminder mail failed", "user", u.ID, "err", err)
	}
}

// checkDraftContent lets the plugin check (and normalize) the content of a
// plugin document's draft, as for a saved change.
func (s *Service) checkDraftContent(ctx context.Context, p store.Project, typ string, patch *DraftPatch) error {
	if patch.Content == nil {
		return nil
	}
	if !isPluginType(typ) {
		return invalid("validation.doc_content", nil, "content is only for documents of plugin types")
	}
	pd, err := s.pluginDocContent(ctx, p, typ, patch.Content)
	if err != nil {
		return err
	}
	patch.Content = json.RawMessage(pd.content)
	return nil
}
