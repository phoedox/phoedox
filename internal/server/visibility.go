package server

import (
	"net/http"

	"github.com/go-chi/chi/v5"
)

// Public projects (ADR-0100).

type visibilityIn struct {
	Visibility string `json:"visibility"`
}

func (a *api) getVisibility(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.ProjectVisibility(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, v, err)
}

func (a *api) setVisibility(w http.ResponseWriter, r *http.Request) {
	var in visibilityIn
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.SetProjectVisibility(r.Context(), actorOf(r), chi.URLParam(r, "p"), in.Visibility)
	respond(w, v, err)
}

func (a *api) publicView(w http.ResponseWriter, r *http.Request) {
	if a.sharedAppLimited(w, r) {
		return
	}
	sharedHeaders(w)
	v, err := a.core.Public(r.Context(), chi.URLParam(r, "p"))
	respond(w, v, err)
}

func (a *api) publicDocument(w http.ResponseWriter, r *http.Request) {
	if a.sharedAppLimited(w, r) {
		return
	}
	sharedHeaders(w)
	d, err := a.core.PublicDocument(r.Context(), chi.URLParam(r, "p"), chi.URLParam(r, "d"))
	respond(w, d, err)
}

func (a *api) publicFile(w http.ResponseWriter, r *http.Request) {
	if a.sharedAppLimited(w, r) {
		return
	}
	sharedHeaders(w)
	fc, err := a.core.PublicFile(r.Context(), chi.URLParam(r, "p"), chi.URLParam(r, "id"), r.URL.Query().Get("preview") != "")
	if err != nil {
		writeErr(w, err)
		return
	}
	a.writeFile(w, r, fc, 0)
}
