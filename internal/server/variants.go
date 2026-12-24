package server

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/phoedox/phoedox/internal/core"
)

// Variants of apps and whiteboards (ADR-0122).

func (a *api) variants(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.Variants(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "d"))
	respond(w, v, err)
}

func (a *api) addVariant(w http.ResponseWriter, r *http.Request) {
	var in core.AddVariantInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.AddVariant(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "d"), in)
	respondStatus(w, http.StatusCreated, v, err)
}

func (a *api) chooseVariant(w http.ResponseWriter, r *http.Request) {
	var in core.VariantChoice
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.ChooseVariant(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "d"), in)
	respond(w, v, err)
}

func (a *api) mixVariants(w http.ResponseWriter, r *http.Request) {
	var in core.MixInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.MixVariants(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "d"), in)
	respond(w, v, err)
}

func (a *api) cancelMix(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.CancelMix(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "d"))
	respond(w, v, err)
}

func (a *api) restoreVariant(w http.ResponseWriter, r *http.Request) {
	d, err := a.core.RestoreVariant(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "d"), chi.URLParam(r, "v"))
	respond(w, d, err)
}
