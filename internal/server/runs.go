package server

import (
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/phoedox/phoedox/internal/core"
)

// Runs of coding agents (ADR-0104): Phoedox's own and those of external
// tools, with a transcript that streams live.

func (a *api) listRuns(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	v, err := a.core.ListRuns(r.Context(), actorOf(r), chi.URLParam(r, "p"), core.RunFilterInput{
		Task: q.Get("task"), Entity: q.Get("entity"), Handoff: q.Get("handoff"), Status: q.Get("status"), Source: q.Get("source"), Limit: limit})
	respond(w, v, err)
}

func (a *api) startRun(w http.ResponseWriter, r *http.Request) {
	var in core.RunInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.StartRun(r.Context(), actorOf(r), chi.URLParam(r, "p"), in)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, v)
}

func (a *api) getRun(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.GetRun(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"))
	respond(w, v, err)
}

func (a *api) updateRun(w http.ResponseWriter, r *http.Request) {
	var in core.RunPatch
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.UpdateRun(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"), in)
	respond(w, v, err)
}

func (a *api) appendRunEvents(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Events []core.RunEventInput `json:"events"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.AppendRunEvents(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"), in.Events)
	respond(w, v, err)
}

func (a *api) runEvents(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	after, _ := strconv.ParseInt(q.Get("after"), 10, 64)
	limit, _ := strconv.Atoi(q.Get("limit"))
	v, err := a.core.RunTranscript(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"), after, limit)
	respond(w, v, err)
}

// runLive streams a run: new transcript entries (type event), changes of
// the run (type run) and stop requests (type stop). After a reconnect,
// clients fetch what they missed with /events?after=.
func (a *api) runLive(w http.ResponseWriter, r *http.Request) {
	ch, stop, err := a.core.WatchRun(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, err)
		return
	}
	defer stop()
	streamEvents(w, r, ch)
}
