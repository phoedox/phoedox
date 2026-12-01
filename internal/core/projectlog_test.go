package core

import (
	"context"
	"testing"
	"time"
)

func TestPollProject(t *testing.T) {
	ctx := context.Background()
	s, owner, _, stranger := setup(t)
	p, err := s.CreateProject(ctx, owner, ProjectInput{Name: "Poll"})
	if err != nil {
		t.Fatal(err)
	}
	// Without a cursor: the current one at once.
	first, err := s.PollProject(ctx, owner, p.Slug, 0, time.Second)
	if err != nil || len(first.Changes) != 0 {
		t.Fatalf("first: %+v %v", first, err)
	}
	// A change made after the cursor comes back.
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "markdown", Title: "Neu", Markdown: "x"}); err != nil {
		t.Fatal(err)
	}
	got, err := s.PollProject(ctx, owner, p.Slug, first.Cursor, time.Second)
	if err != nil || len(got.Changes) == 0 || got.Changes[0].Kind != "document.create" || got.Cursor <= first.Cursor {
		t.Fatalf("after change: %+v %v", got, err)
	}
	// Nothing new: waits and answers empty with the same cursor.
	start := time.Now()
	idle, err := s.PollProject(ctx, owner, p.Slug, got.Cursor, 150*time.Millisecond)
	if err != nil || len(idle.Changes) != 0 || idle.Cursor != got.Cursor || time.Since(start) < 140*time.Millisecond {
		t.Fatalf("idle: %+v %v", idle, err)
	}
	// A waiting poll wakes up on the next change.
	done := make(chan *ProjectPoll, 1)
	go func() {
		r, _ := s.PollProject(ctx, owner, p.Slug, got.Cursor, 5*time.Second)
		done <- r
	}()
	time.Sleep(50 * time.Millisecond)
	if _, err := s.CreateDocument(ctx, owner, p.Slug, DocumentInput{Type: "markdown", Title: "Zwei", Markdown: "y"}); err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-done:
		if r == nil || len(r.Changes) == 0 {
			t.Fatalf("woken: %+v", r)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("poll did not wake up")
	}
	// A cursor from before a restart (larger than any known) asks for a reload.
	if r, _ := s.PollProject(ctx, owner, p.Slug, 1<<40, time.Second); !r.Reset {
		t.Fatalf("reset: %+v", r)
	}
	// Only people who can read the project.
	if _, err := s.PollProject(ctx, stranger, p.Slug, 0, time.Second); err == nil {
		t.Fatal("stranger may not poll")
	}
}
