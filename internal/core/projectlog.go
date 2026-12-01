package core

import (
	"context"
	"sync"
	"time"

	"github.com/phoedox/phoedox/internal/store"
)

// projectLogSize is how many recent changes per project a poll can catch up on.
const projectLogSize = 200

// projectLog keeps the latest changes of each project with a sequence
// number, so clients that cannot hold the event stream open (proxies that
// buffer or block it) poll for them without missing one.
type projectLog struct {
	mu      sync.Mutex
	seq     uint64
	entries map[string][]loggedChange
	wake    map[string]chan struct{}
}

type loggedChange struct {
	seq uint64
	c   ProjectChange
}

func (l *projectLog) add(project string, c ProjectChange) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.entries == nil {
		l.entries = map[string][]loggedChange{}
		l.wake = map[string]chan struct{}{}
	}
	l.seq++
	list := append(l.entries[project], loggedChange{l.seq, c})
	if len(list) > projectLogSize {
		list = list[len(list)-projectLogSize:]
	}
	l.entries[project] = list
	if ch := l.wake[project]; ch != nil {
		close(ch)
		delete(l.wake, project)
	}
}

// since returns the changes after the cursor, the new cursor, whether the
// cursor is too old or from before a restart (the client reloads all), and
// a channel that closes on the next change of the project.
func (l *projectLog) since(project string, after uint64) ([]ProjectChange, uint64, bool, <-chan struct{}) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.wake == nil {
		l.entries = map[string][]loggedChange{}
		l.wake = map[string]chan struct{}{}
	}
	list := l.entries[project]
	reset := after > l.seq || (len(list) > 0 && after > 0 && after < list[0].seq-1 && len(list) == projectLogSize)
	var out []ProjectChange
	if !reset && after > 0 {
		for _, e := range list {
			if e.seq > after {
				out = append(out, e.c)
			}
		}
	}
	ch := l.wake[project]
	if ch == nil {
		ch = make(chan struct{})
		l.wake[project] = ch
	}
	return out, l.seq, reset, ch
}

// ProjectPoll is the answer of PollProject.
type ProjectPoll struct {
	Changes []ProjectChange `json:"changes"`
	// Cursor goes into the next poll.
	Cursor uint64 `json:"cursor"`
	// Reset: changes may have been missed (old cursor, server restart);
	// reload everything.
	Reset bool `json:"reset,omitempty"`
}

// PollProject waits up to wait for changes of a project after the cursor
// (the fallback for the event stream). Without a cursor it answers at once
// with the current one.
func (s *Service) PollProject(ctx context.Context, a Actor, ref string, after uint64, wait time.Duration) (*ProjectPoll, error) {
	p, err := s.project(ctx, a, ref, store.RoleVisitor)
	if err != nil {
		return nil, err
	}
	changes, cursor, reset, woke := s.projectLog.since(p.ID, after)
	if after == 0 || reset || len(changes) > 0 {
		return &ProjectPoll{Changes: nonNil(changes), Cursor: cursor, Reset: reset && after != 0}, nil
	}
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return &ProjectPoll{Changes: []ProjectChange{}, Cursor: after}, nil
	case <-t.C:
		return &ProjectPoll{Changes: []ProjectChange{}, Cursor: after}, nil
	case <-woke:
	}
	// Changes come in bursts (a page and its links): wait a moment to send them together.
	select {
	case <-ctx.Done():
	case <-time.After(300 * time.Millisecond):
	}
	changes, cursor, reset, _ = s.projectLog.since(p.ID, after)
	return &ProjectPoll{Changes: nonNil(changes), Cursor: cursor, Reset: reset}, nil
}
