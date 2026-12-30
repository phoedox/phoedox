package server

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/phoedox/phoedox/internal/core"
)

func (a *api) myProjectDefaults(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.MyProjectDefaults(r.Context(), actorOf(r))
	respond(w, v, err)
}

func (a *api) setMyProjectDefaults(w http.ResponseWriter, r *http.Request) {
	var in core.ProjectDefaults
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.SetMyProjectDefaults(r.Context(), actorOf(r), in)
	respond(w, v, err)
}

func (a *api) orgProjectDefaults(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.OrgProjectDefaults(r.Context(), actorOf(r), chi.URLParam(r, "o"))
	respond(w, v, err)
}

func (a *api) setOrgProjectDefaults(w http.ResponseWriter, r *http.Request) {
	var in core.ProjectDefaults
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.SetOrgProjectDefaults(r.Context(), actorOf(r), chi.URLParam(r, "o"), in)
	respond(w, v, err)
}
