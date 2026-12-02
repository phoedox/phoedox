package core

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

// External runs (ADR-0104): a tool starts a run on a card, appends its
// transcript, reports results and the end; people watch it live, readers
// only read, and a stop request reaches the tool.
func TestExternalRuns(t *testing.T) {
	ctx := context.Background()
	s, owner, editor, reader := setup(t)
	p, _ := s.CreateProject(ctx, owner, ProjectInput{Name: "Shop"})
	_ = s.SetMember(ctx, owner, p.Slug, editor.User.Email, store.RoleEditor)
	_ = s.SetMember(ctx, owner, p.Slug, reader.User.Email, store.RoleReader)
	board, _ := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "board", Title: "Dev"})
	task, err := s.CreateTask(ctx, owner, p.Slug, board.Document.Slug, TaskInput{Title: "CSV export"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.StartRun(ctx, reader, p.Slug, RunInput{Title: "x"}); err == nil {
		t.Fatal("readers cannot start runs")
	}
	if _, err := s.StartRun(ctx, editor, p.Slug, RunInput{Task: task.ID}); invalidKey(err) != "validation.run_title" {
		t.Fatalf("title: %v", err)
	}
	run, err := s.StartRun(ctx, editor, p.Slug, RunInput{Title: "Implement CSV export", Tool: "Coder", Model: "m1", Task: task.ID,
		Events: []RunEventInput{{Kind: "message", Role: "user", Text: "Add a CSV export"}}})
	if err != nil {
		t.Fatal(err)
	}
	if run.Source != "external" || run.Status != "running" || run.TaskID != task.ID || run.StartedAt.IsZero() || run.TranscriptBytes == 0 {
		t.Fatalf("run: %+v", run)
	}

	// live stream
	ch, stop, err := s.WatchRun(ctx, reader, p.Slug, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	evs, err := s.AppendRunEvents(ctx, editor, p.Slug, run.ID, []RunEventInput{
		{Kind: "tool_call", Name: "edit_file", Text: "export.go", Data: json.RawMessage(`{"path":"export.go"}`)},
		{Kind: "diff", Name: "export.go", Text: "+func Export() {}"},
	})
	if err != nil || len(evs) != 2 || evs[0].ID == 0 {
		t.Fatalf("append: %v %+v", err, evs)
	}
	select {
	case it := <-ch:
		if it.Type != "event" || it.Event.Kind != "tool_call" {
			t.Fatalf("stream: %+v", it)
		}
	case <-time.After(time.Second):
		t.Fatal("no live event")
	}
	if _, err := s.AppendRunEvents(ctx, editor, p.Slug, run.ID, []RunEventInput{{Kind: "nonsense"}}); invalidKey(err) != "validation.run_event_kind" {
		t.Fatalf("kind: %v", err)
	}
	if _, err := s.AppendRunEvents(ctx, editor, p.Slug, run.ID, []RunEventInput{{Kind: "log", Data: json.RawMessage(`{`)}}); err == nil {
		t.Fatal("invalid JSON data")
	}
	if _, err := s.AppendRunEvents(ctx, reader, p.Slug, run.ID, []RunEventInput{{Kind: "log", Text: "x"}}); err == nil {
		t.Fatal("readers cannot append")
	}
	tr, err := s.RunTranscript(ctx, reader, p.Slug, run.ID, 0, 0)
	if err != nil || len(tr) != 3 || tr[0].Role != "user" || tr[2].Kind != "diff" {
		t.Fatalf("transcript: %v %+v", err, tr)
	}
	if more, _ := s.RunTranscript(ctx, reader, p.Slug, run.ID, tr[1].ID, 0); len(more) != 1 {
		t.Fatalf("after: %+v", more)
	}

	// stop request
	if err := s.CancelRun(ctx, editor, p.Slug, run.ID); err != nil {
		t.Fatal(err)
	}
	got, _ := s.GetRun(ctx, reader, p.Slug, run.ID)
	if got.StopRequestedAt.IsZero() || got.Status != "running" {
		t.Fatalf("stop: %+v", got)
	}

	// results and end
	done, steps, cost, summary := "done", 7, int64(420000), "Added the export."
	if _, err := s.UpdateRun(ctx, editor, p.Slug, run.ID, RunPatch{Results: &[]RunResult{{Kind: "pr", URL: "javascript:alert(1)"}}}); invalidKey(err) != "validation.run_result_url" {
		t.Fatalf("bad url: %v", err)
	}
	got, err = s.UpdateRun(ctx, editor, p.Slug, run.ID, RunPatch{Status: &done, Steps: &steps, CostMicros: &cost, Summary: &summary,
		Results: &[]RunResult{{Kind: "pr", Label: "#12", URL: "https://git.example/pr/12"}, {Kind: "page", Ref: board.Document.Slug}}})
	if err != nil {
		t.Fatal(err)
	}
	var res []RunResult
	_ = json.Unmarshal(got.Results, &res)
	if got.Status != "done" || got.FinishedAt.IsZero() || got.Steps != 7 || got.CostMicros != 420000 || len(res) != 2 || res[1].Label != "Dev" {
		t.Fatalf("finished: %+v %+v", got, res)
	}
	running := "running"
	if _, err := s.UpdateRun(ctx, editor, p.Slug, run.ID, RunPatch{Status: &running}); invalidKey(err) != "validation.run_finished" {
		t.Fatalf("reopen: %v", err)
	}
	if err := s.CancelRun(ctx, editor, p.Slug, run.ID); invalidKey(err) != "validation.run_finished" {
		t.Fatalf("stop after end: %v", err)
	}

	// lists, events
	list, err := s.ListRuns(ctx, reader, p.Slug, RunFilterInput{Task: task.ID})
	if err != nil || len(list) != 1 {
		t.Fatalf("list: %v %d", err, len(list))
	}
	ev, _ := s.DB.Events(ctx, store.EventFilter{ProjectID: p.ID, Kind: "run."})
	kinds := []string{}
	for _, e := range ev {
		kinds = append(kinds, e.Kind)
	}
	if j := strings.Join(kinds, ","); !strings.Contains(j, "run.start") || !strings.Contains(j, "run.stop_request") || !strings.Contains(j, "run.finish") {
		t.Fatalf("events: %s", j)
	}

	// Phoedox's own runs are not reported from outside.
	own := store.Run{ID: newID(), ProjectID: p.ID, Status: "running", CreatedAt: store.Now()}
	if err := s.DB.SaveRun(ctx, own); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateRun(ctx, editor, p.Slug, own.ID, RunPatch{Status: &done}); invalidKey(err) != "validation.run_internal" {
		t.Fatalf("internal run: %v", err)
	}

	// transcripts of old runs are pruned, the run stays
	s.RunTranscriptDays = 1
	s.PruneRunTranscripts(ctx, time.Now().Add(48*time.Hour))
	if tr, _ := s.RunTranscript(ctx, reader, p.Slug, run.ID, 0, 0); len(tr) != 0 {
		t.Fatalf("pruned: %d", len(tr))
	}
	if got, err := s.GetRun(ctx, reader, p.Slug, run.ID); err != nil || got.TranscriptBytes != 0 || got.Summary == "" {
		t.Fatalf("after prune: %v %+v", err, got)
	}
}
