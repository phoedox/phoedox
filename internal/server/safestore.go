package server

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/phoedox/phoedox/internal/auth"
	"github.com/phoedox/phoedox/internal/core"
)

// Safe storage (ADR-0121). Reading a file, deleting it and approving AI
// requests need a confirmed identity (or password/code sent along).

// safeConfirm is the body of the actions that need a confirmed identity.
type safeConfirm struct {
	Password string `json:"password,omitempty"`
	Code     string `json:"code,omitempty"`
	Minutes  int    `json:"minutes,omitempty"`
}

func (a *api) safeConfirmed(w http.ResponseWriter, r *http.Request) (safeConfirm, bool) {
	var in safeConfirm
	if r.ContentLength != 0 {
		if err := decode(r, &in); err != nil {
			writeErr(w, err)
			return in, false
		}
	}
	if err := a.auth.ConfirmIdentity(r.Context(), actorOf(r), auth.SessionID(r), in.Password, in.Code); err != nil {
		writeErr(w, err)
		return in, false
	}
	return in, true
}

func (a *api) safeList(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.SafeList(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, v, err)
}

func (a *api) orgSafeList(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.OrgSafeList(r.Context(), actorOf(r), chi.URLParam(r, "o"))
	respond(w, v, err)
}

func (a *api) safePutTo(w http.ResponseWriter, r *http.Request, scope, ref string) {
	var in core.SafePutInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.SafePut(r.Context(), actorOf(r), scope, ref, in)
	respondStatus(w, http.StatusCreated, v, err)
}

func (a *api) safePut(w http.ResponseWriter, r *http.Request) {
	a.safePutTo(w, r, "project", chi.URLParam(r, "p"))
}

func (a *api) orgSafePut(w http.ResponseWriter, r *http.Request) {
	a.safePutTo(w, r, "org", chi.URLParam(r, "o"))
}

// SafeSettingsInput changes the safe storage settings of a project.
type SafeSettingsInput struct {
	EditorsApprove bool `json:"editorsApprove"`
}

func (a *api) safeSettings(w http.ResponseWriter, r *http.Request) {
	var in SafeSettingsInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	respond(w, in, a.core.SetSafeEditorsApprove(r.Context(), actorOf(r), chi.URLParam(r, "p"), in.EditorsApprove))
}

// SafeContent is a file's content for a person who confirmed their identity.
type SafeContent struct {
	Name    string `json:"name"`
	Mime    string `json:"mime"`
	Content []byte `json:"content"` // base64
}

func (a *api) safeContent(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.safeConfirmed(w, r); !ok {
		return
	}
	f, data, err := a.core.SafeContent(r.Context(), actorOf(r), chi.URLParam(r, "id"))
	w.Header().Set("Cache-Control", "no-store")
	respond(w, SafeContent{Name: f.Name, Mime: f.Mime, Content: data}, err)
}

func (a *api) safeDelete(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.safeConfirmed(w, r); !ok {
		return
	}
	if err := a.core.SafeDelete(r.Context(), actorOf(r), chi.URLParam(r, "id")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) safeApprove(w http.ResponseWriter, r *http.Request) {
	in, ok := a.safeConfirmed(w, r)
	if !ok {
		return
	}
	v, err := a.core.SafeDecide(r.Context(), actorOf(r), chi.URLParam(r, "id"), true, in.Minutes)
	respond(w, v, err)
}

func (a *api) safeDeny(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.SafeDecide(r.Context(), actorOf(r), chi.URLParam(r, "id"), false, 0)
	respond(w, v, err)
}

func (a *api) safeRevoke(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.SafeRevoke(r.Context(), actorOf(r), chi.URLParam(r, "id"))
	respond(w, v, err)
}
