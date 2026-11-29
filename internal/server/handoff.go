package server

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/phoedox/phoedox/internal/core"
)

// Hand-off to Git (ADR-0094).

func (a *api) handoffSettings(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.HandoffSettings(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, v, err)
}

func (a *api) saveHandoffSettings(w http.ResponseWriter, r *http.Request) {
	var in core.HandoffSettingsInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.SaveHandoffSettings(r.Context(), actorOf(r), chi.URLParam(r, "p"), in)
	respond(w, v, err)
}

func (a *api) listHandoffs(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.Handoffs(r.Context(), actorOf(r), chi.URLParam(r, "p"), r.URL.Query().Get("entity"))
	respond(w, v, err)
}

func (a *api) createHandoff(w http.ResponseWriter, r *http.Request) {
	var in core.HandoffInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.CreateHandoff(r.Context(), actorOf(r), chi.URLParam(r, "p"), in)
	respond(w, v, err)
}
