package store

import (
	"context"
	"testing"
	"time"
)

// External runs and transcripts (ADR-0104) in both dialects: runs without a
// hand-off, filters, appended events with ids, sizes, stop requests and
// pruning.
func TestRunsAndTranscripts(t *testing.T) {
	ctx := context.Background()
	for name, d := range testDBs(t) {
		t.Run(name, func(t *testing.T) {
			u, err := d.CreateUser(ctx, User{ID: id(), Email: "r@x.de", Name: "R"})
			if err != nil {
				t.Fatal(err)
			}
			p, err := d.CreateProject(ctx, Project{ID: id(), Slug: "p", Name: "P", Short: "P", PrimaryColor: "#F26A1B", AIWriteMode: "suggest", OwnerID: u.ID})
			if err != nil {
				t.Fatal(err)
			}
			run := Run{ID: id(), ProjectID: p.ID, Source: "external", Status: "running", Title: "Do it", Tool: "Coder", CreatedAt: Now(), StartedAt: Now()}
			if err := d.SaveRun(ctx, run); err != nil {
				t.Fatal(err)
			}
			evs, err := d.AddRunEvents(ctx, p.ID, run.ID, []RunEvent{{Kind: "message", Role: "user", Text: "hello"}, {Kind: "diff", Name: "a.go", Text: "+x", Data: JSON(`{"n":1}`)}})
			if err != nil || evs[0].ID == 0 || evs[1].ID <= evs[0].ID {
				t.Fatalf("add: %v %+v", err, evs)
			}
			got, err := d.GetRun(ctx, p.ID, run.ID)
			if err != nil || got.TranscriptBytes == 0 || got.HandoffID != "" || got.Source != "external" || got.Tool != "Coder" {
				t.Fatalf("run: %v %+v", err, got)
			}
			if size, _ := d.ProjectRunStorage(ctx, p.ID); size != got.TranscriptBytes {
				t.Fatalf("storage %d vs %d", size, got.TranscriptBytes)
			}
			tr, err := d.RunEvents(ctx, run.ID, evs[0].ID, 0)
			if err != nil || len(tr) != 1 || string(tr[0].Data) != `{"n":1}` {
				t.Fatalf("events: %v %+v", err, tr)
			}
			if list, _ := d.Runs(ctx, p.ID, RunFilter{Source: "external", Status: "running"}); len(list) != 1 {
				t.Fatalf("filter: %d", len(list))
			}
			if err := d.RequestRunStop(ctx, p.ID, run.ID); err != nil {
				t.Fatal(err)
			}
			got.Status, got.FinishedAt = "done", Now()
			if err := d.SaveRun(ctx, got); err != nil {
				t.Fatal(err)
			}
			got, _ = d.GetRun(ctx, p.ID, run.ID)
			if got.StopRequestedAt.IsZero() || got.TranscriptBytes == 0 {
				t.Fatalf("SaveRun must keep stop and size: %+v", got)
			}
			if n, err := d.PruneRunEvents(ctx, Time{Time: time.Now().Add(time.Hour)}); err != nil || n != 2 {
				t.Fatalf("prune: %v %d", err, n)
			}
			if got, _ = d.GetRun(ctx, p.ID, run.ID); got.TranscriptBytes != 0 {
				t.Fatalf("size after prune: %d", got.TranscriptBytes)
			}
		})
	}
}
