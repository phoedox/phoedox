package core

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/phoedox/phoedox/internal/store"
)

// Runs of coding agents (ADR-0104, option A+B 1). Phoedox's own agent loop
// (ADR-0094) and external tools share one model: a run belongs to a
// hand-off, a card or an entry, shows status, steps, cost and results, can
// be asked to stop, and carries a transcript (messages, tool calls, diffs)
// that streams live and can be replayed afterwards. External tools create
// and report their runs through the REST API or MCP (report_run).

const (
	// maxRunTranscript is the transcript size of one run.
	maxRunTranscript = 20 << 20
	// maxRunEventText limits one transcript entry.
	maxRunEventText = 256 << 10
	maxRunEvents    = 200
	maxRunResults   = 50
)

var (
	runStatuses  = []string{"queued", "running", "done", "failed", "cancelled"}
	runEventKind = []string{"message", "tool_call", "tool_result", "diff", "log", "error", "status"}
	runRoles     = []string{"", "user", "assistant", "system", "tool"}
	runResultKnd = []string{"branch", "pr", "commit", "page", "file", "url"}
)

// RunResult links something a run produced.
type RunResult struct {
	Kind  string `json:"kind"` // branch | pr | commit | page | file | url
	Label string `json:"label,omitempty"`
	URL   string `json:"url,omitempty"`
	// Ref is a page (slug) or file (id) of the project, or a branch/commit name.
	Ref string `json:"ref,omitempty"`
}

// RunInput starts a run of an external tool.
type RunInput struct {
	Title  string `json:"title"`
	Tool   string `json:"tool,omitempty"`
	Model  string `json:"model,omitempty"`
	Task   string `json:"task,omitempty"`   // card id
	Entity string `json:"entity,omitempty"` // entry slug or id
	Status string `json:"status,omitempty"` // queued | running (default)
	// Events are first transcript entries (optional).
	Events []RunEventInput `json:"events,omitempty"`
}

// RunPatch reports progress of an external run; given fields change.
type RunPatch struct {
	Status     *string      `json:"status,omitempty"`
	Title      *string      `json:"title,omitempty"`
	Model      *string      `json:"model,omitempty"`
	Steps      *int         `json:"steps,omitempty"`
	CostMicros *int64       `json:"costMicros,omitempty"`
	Summary    *string      `json:"summary,omitempty"`
	Error      *string      `json:"error,omitempty"`
	Results    *[]RunResult `json:"results,omitempty"`
	// Events are appended to the transcript.
	Events []RunEventInput `json:"events,omitempty"`
}

// RunEventInput is one transcript entry as tools send it.
type RunEventInput struct {
	Kind string          `json:"kind"` // message | tool_call | tool_result | diff | log | error | status
	Role string          `json:"role,omitempty"`
	Name string          `json:"name,omitempty"` // tool name, file path …
	Text string          `json:"text,omitempty"`
	Data json.RawMessage `json:"data,omitempty"` // any JSON, e.g. tool input
	At   string          `json:"at,omitempty"`   // RFC 3339; default now
}

// RunStreamItem is what a run's live stream sends.
type RunStreamItem struct {
	Type  string          `json:"type"` // event | run | stop
	Event *store.RunEvent `json:"event,omitempty"`
	Run   *store.Run      `json:"run,omitempty"`
}

// RunFilterInput selects runs (refs as people use them).
type RunFilterInput struct {
	Task, Entity, Handoff, Status, Source string
	Limit                                 int
}

func runFinal(status string) bool {
	return status == "done" || status == "failed" || status == "cancelled"
}

// runClip shortens to n characters.
func runClip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// runAccess opens a run of a project with at least the given role.
func (s *Service) runAccess(ctx context.Context, a Actor, ref, id, need string) (store.Project, store.Run, error) {
	p, err := s.project(ctx, a, ref, need)
	if err != nil {
		return p, store.Run{}, err
	}
	run, err := s.DB.GetRun(ctx, p.ID, id)
	return p, run, err
}

func (s *Service) runChanged(run store.Run) {
	r := run
	s.runFeed.publishTo(run.ID, RunStreamItem{Type: "run", Run: &r})
}

// StartRun creates a run of an external tool (editors).
func (s *Service) StartRun(ctx context.Context, a Actor, ref string, in RunInput) (store.Run, error) {
	p, err := s.project(ctx, a, ref, store.RoleEditor)
	if err != nil {
		return store.Run{}, err
	}
	in.Title, in.Tool, in.Model = strings.TrimSpace(in.Title), strings.TrimSpace(in.Tool), strings.TrimSpace(in.Model)
	if in.Title == "" {
		return store.Run{}, invalid("validation.run_title", nil, "a run needs a title")
	}
	if in.Tool == "" {
		in.Tool = "external"
	}
	switch in.Status {
	case "":
		in.Status = "running"
	case "queued", "running":
	default:
		return store.Run{}, invalid("validation.run_status", map[string]any{"status": in.Status}, "a run starts as queued or running")
	}
	run := store.Run{ID: newID(), ProjectID: p.ID, Source: "external", Status: in.Status, Title: runClip(in.Title, 200), Tool: runClip(in.Tool, 100),
		Model: runClip(in.Model, 100), CreatedBy: a.String(), CreatedAt: store.Now()}
	if in.Status == "running" {
		run.StartedAt = store.Now()
	}
	if in.Task != "" {
		t, err := s.DB.GetTask(ctx, p.ID, in.Task)
		if err != nil {
			return store.Run{}, invalid("validation.run_task", map[string]any{"task": in.Task}, "unknown card %s", in.Task)
		}
		run.TaskID = t.ID
	}
	if in.Entity != "" {
		e, err := s.DB.GetEntity(ctx, p.ID, in.Entity)
		if err != nil {
			return store.Run{}, invalid("validation.run_entity", map[string]any{"entity": in.Entity}, "unknown entry %s", in.Entity)
		}
		run.EntityID = e.ID
	}
	if err := s.DB.SaveRun(ctx, run); err != nil {
		return store.Run{}, err
	}
	s.event(ctx, a, "run.start", run.ID, map[string]any{"run": run.ID, "title": run.Title, "tool": run.Tool, "task": run.TaskID, "entity": run.EntityID})
	if len(in.Events) > 0 {
		if _, err := s.appendRunEvents(ctx, p, run, in.Events); err != nil {
			return run, err
		}
	}
	return s.DB.GetRun(ctx, p.ID, run.ID)
}

// UpdateRun reports progress, the result or the end of an external run (editors).
func (s *Service) UpdateRun(ctx context.Context, a Actor, ref, id string, in RunPatch) (store.Run, error) {
	p, run, err := s.runAccess(ctx, a, ref, id, store.RoleEditor)
	if err != nil {
		return run, err
	}
	if run.Source != "external" {
		return run, invalid("validation.run_internal", nil, "Phoedox reports its own runs")
	}
	wasFinal := runFinal(run.Status)
	if in.Status != nil && *in.Status != run.Status {
		if !slices.Contains(runStatuses, *in.Status) {
			return run, invalid("validation.run_status", map[string]any{"status": *in.Status}, "unknown status %s", *in.Status)
		}
		if wasFinal {
			return run, invalid("validation.run_finished", nil, "the run has finished")
		}
		run.Status = *in.Status
		if run.Status == "running" && run.StartedAt.IsZero() {
			run.StartedAt = store.Now()
		}
		if runFinal(run.Status) {
			run.FinishedAt = store.Now()
			if run.StartedAt.IsZero() {
				run.StartedAt = run.FinishedAt
			}
		}
	}
	if in.Title != nil && strings.TrimSpace(*in.Title) != "" {
		run.Title = runClip(strings.TrimSpace(*in.Title), 200)
	}
	if in.Model != nil {
		run.Model = runClip(strings.TrimSpace(*in.Model), 100)
	}
	if in.Steps != nil {
		if *in.Steps < 0 {
			return run, invalid("validation.run_number", map[string]any{"field": "steps"}, "steps cannot be negative")
		}
		run.Steps = *in.Steps
	}
	if in.CostMicros != nil {
		if *in.CostMicros < 0 {
			return run, invalid("validation.run_number", map[string]any{"field": "costMicros"}, "cost cannot be negative")
		}
		run.CostMicros = *in.CostMicros
	}
	if in.Summary != nil {
		run.Summary = runClip(*in.Summary, 20000)
	}
	if in.Error != nil {
		run.Error = runClip(*in.Error, 4000)
	}
	if in.Results != nil {
		res, err := s.checkRunResults(ctx, p, *in.Results)
		if err != nil {
			return run, err
		}
		run.Results, _ = json.Marshal(res)
	}
	if err := s.DB.SaveRun(ctx, run); err != nil {
		return run, err
	}
	if len(in.Events) > 0 {
		if _, err := s.appendRunEvents(ctx, p, run, in.Events); err != nil {
			return run, err
		}
	}
	run, err = s.DB.GetRun(ctx, p.ID, run.ID)
	if err != nil {
		return run, err
	}
	if !wasFinal && runFinal(run.Status) {
		s.event(ctx, a, "run.finish", run.ID, map[string]any{"run": run.ID, "status": run.Status, "steps": run.Steps, "cost": run.CostMicros})
	} else {
		s.projectChanged(a, p.ID, "run.update", run.ID)
	}
	s.runChanged(run)
	return run, nil
}

func (s *Service) checkRunResults(ctx context.Context, p store.Project, in []RunResult) ([]RunResult, error) {
	if len(in) > maxRunResults {
		return nil, invalid("validation.run_results", map[string]any{"max": maxRunResults}, "at most %d results", maxRunResults)
	}
	out := make([]RunResult, 0, len(in))
	for _, r := range in {
		r.Label, r.URL, r.Ref = runClip(strings.TrimSpace(r.Label), 200), strings.TrimSpace(r.URL), runClip(strings.TrimSpace(r.Ref), 300)
		if !slices.Contains(runResultKnd, r.Kind) {
			return nil, invalid("validation.run_result_kind", map[string]any{"kind": r.Kind}, "unknown result kind %s", r.Kind)
		}
		if r.URL != "" {
			u, err := url.Parse(r.URL)
			if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
				return nil, invalid("validation.run_result_url", nil, "result links must be http(s) addresses")
			}
		}
		if r.Kind == "page" && r.Ref != "" {
			if d, err := s.DB.GetDocument(ctx, p.ID, r.Ref); err == nil {
				r.Ref = d.Slug
				if r.Label == "" {
					r.Label = d.Title
				}
			}
		}
		if r.URL == "" && r.Ref == "" {
			return nil, invalid("validation.run_result_url", nil, "a result needs a link or a reference")
		}
		out = append(out, r)
	}
	return out, nil
}

// AppendRunEvents adds transcript entries to an external run (editors).
func (s *Service) AppendRunEvents(ctx context.Context, a Actor, ref, id string, evs []RunEventInput) ([]store.RunEvent, error) {
	p, run, err := s.runAccess(ctx, a, ref, id, store.RoleEditor)
	if err != nil {
		return nil, err
	}
	if run.Source != "external" {
		return nil, invalid("validation.run_internal", nil, "Phoedox reports its own runs")
	}
	out, err := s.appendRunEvents(ctx, p, run, evs)
	if err == nil {
		s.projectChanged(a, p.ID, "run.update", run.ID)
	}
	return out, err
}

func (s *Service) appendRunEvents(ctx context.Context, p store.Project, run store.Run, in []RunEventInput) ([]store.RunEvent, error) {
	if len(in) == 0 {
		return []store.RunEvent{}, nil
	}
	if len(in) > maxRunEvents {
		return nil, invalid("validation.run_events", map[string]any{"max": maxRunEvents}, "at most %d entries per call", maxRunEvents)
	}
	evs := make([]store.RunEvent, 0, len(in))
	var size int64
	for _, e := range in {
		if !slices.Contains(runEventKind, e.Kind) {
			return nil, invalid("validation.run_event_kind", map[string]any{"kind": e.Kind}, "unknown entry kind %s", e.Kind)
		}
		if !slices.Contains(runRoles, e.Role) {
			return nil, invalid("validation.run_event_role", map[string]any{"role": e.Role}, "unknown role %s", e.Role)
		}
		if len(e.Text) > maxRunEventText || len(e.Data) > maxRunEventText {
			return nil, invalid("validation.run_event_size", map[string]any{"kb": maxRunEventText >> 10}, "an entry can hold at most %d KB", maxRunEventText>>10)
		}
		if len(e.Data) > 0 && !json.Valid(e.Data) {
			return nil, invalid("validation.run_event_data", nil, "data must be JSON")
		}
		x := store.RunEvent{Kind: e.Kind, Role: e.Role, Name: runClip(e.Name, 300), Text: e.Text, Data: store.JSON(e.Data)}
		if e.At != "" {
			t, err := time.Parse(time.RFC3339Nano, e.At)
			if err != nil {
				return nil, invalid("validation.run_event_at", nil, "at must be an RFC 3339 time")
			}
			x.At = store.Time{Time: t.UTC()}
		}
		size += int64(len(x.Kind) + len(x.Role) + len(x.Name) + len(x.Text) + len(x.Data))
		evs = append(evs, x)
	}
	if run.TranscriptBytes+size > maxRunTranscript {
		return nil, invalid("validation.run_transcript_full", map[string]any{"mb": maxRunTranscript >> 20}, "the run's transcript is full (%d MB)", maxRunTranscript>>20)
	}
	if err := s.checkQuota(ctx, p, size); err != nil {
		return nil, err
	}
	evs, err := s.DB.AddRunEvents(ctx, p.ID, run.ID, evs)
	if err != nil {
		return nil, err
	}
	for i := range evs {
		e := evs[i]
		s.runFeed.publishTo(run.ID, RunStreamItem{Type: "event", Event: &e})
	}
	return evs, nil
}

// GetRun returns one run (readers).
func (s *Service) GetRun(ctx context.Context, a Actor, ref, id string) (store.Run, error) {
	_, run, err := s.runAccess(ctx, a, ref, id, store.RoleReader)
	return run, err
}

// ListRuns lists runs of a project, of a card, an entry or a hand-off (readers).
func (s *Service) ListRuns(ctx context.Context, a Actor, ref string, f RunFilterInput) ([]store.Run, error) {
	p, err := s.project(ctx, a, ref, store.RoleReader)
	if err != nil {
		return nil, err
	}
	sf := store.RunFilter{HandoffID: f.Handoff, Status: f.Status, Source: f.Source, Limit: f.Limit}
	if f.Task != "" {
		t, err := s.DB.GetTask(ctx, p.ID, f.Task)
		if err != nil {
			return nil, err
		}
		sf.TaskID = t.ID
	}
	if f.Entity != "" {
		e, err := s.DB.GetEntity(ctx, p.ID, f.Entity)
		if err != nil {
			return nil, err
		}
		sf.EntityID = e.ID
	}
	return s.DB.Runs(ctx, p.ID, sf)
}

// RunTranscript returns a run's transcript after an entry id (readers).
func (s *Service) RunTranscript(ctx context.Context, a Actor, ref, id string, after int64, limit int) ([]store.RunEvent, error) {
	_, run, err := s.runAccess(ctx, a, ref, id, store.RoleReader)
	if err != nil {
		return nil, err
	}
	return s.DB.RunEvents(ctx, run.ID, after, limit)
}

// WatchRun subscribes to a run's live stream (readers).
func (s *Service) WatchRun(ctx context.Context, a Actor, ref, id string) (<-chan RunStreamItem, func(), error) {
	_, run, err := s.runAccess(ctx, a, ref, id, store.RoleReader)
	if err != nil {
		return nil, nil, err
	}
	ch, stop := s.runFeed.subscribe(run.ID)
	return ch, stop, nil
}

// requestStop asks an external tool to stop its run: the run shows the
// request, its stream sends "stop", and webhooks get run.stop_requested.
func (s *Service) requestStop(ctx context.Context, a Actor, p store.Project, run store.Run) error {
	if runFinal(run.Status) {
		return invalid("validation.run_finished", nil, "the run has finished")
	}
	if err := s.DB.RequestRunStop(ctx, p.ID, run.ID); err != nil {
		return err
	}
	run, _ = s.DB.GetRun(ctx, p.ID, run.ID)
	s.runFeed.publishTo(run.ID, RunStreamItem{Type: "stop", Run: &run})
	s.event(ctx, a, "run.stop_request", run.ID, map[string]any{"run": run.ID, "tool": run.Tool})
	return nil
}

// recordRunLog writes an entry of Phoedox's own runs into the transcript too,
// so both kinds of run share one view.
func (s *Service) recordRunLog(ctx context.Context, run store.Run, kind, tool, text string, failed bool) {
	e := store.RunEvent{Text: text}
	switch kind {
	case "text":
		e.Kind, e.Role = "message", "assistant"
	case "tool":
		e.Kind, e.Name = "tool_call", tool
	case "error":
		e.Kind = "error"
	default:
		e.Kind = "log"
	}
	if failed && e.Kind == "tool_call" {
		e.Kind = "tool_result"
		e.Text = "failed: " + text
	}
	evs, err := s.DB.AddRunEvents(ctx, run.ProjectID, run.ID, []store.RunEvent{e})
	if err != nil {
		slog.Warn("run transcript", "run", run.ID, "err", err)
		return
	}
	s.runFeed.publishTo(run.ID, RunStreamItem{Type: "event", Event: &evs[0]})
}

// PruneRunTranscripts drops transcripts of runs that finished longer ago
// than RunTranscriptDays (housekeeping); the runs stay.
func (s *Service) PruneRunTranscripts(ctx context.Context, now time.Time) {
	if s.RunTranscriptDays <= 0 {
		return
	}
	if n, err := s.DB.PruneRunEvents(ctx, store.Time{Time: now.Add(-time.Duration(s.RunTranscriptDays) * 24 * time.Hour)}); err != nil {
		slog.Warn("prune run transcripts", "err", err)
	} else if n > 0 {
		slog.Info("pruned run transcripts", "entries", n)
	}
}
