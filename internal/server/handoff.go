package server

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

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

// Prototypes per process step (ADR-0094, stage 5).

func (a *api) processBrief(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.ProcessBriefFor(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "e"))
	respond(w, v, err)
}

func (a *api) requestPrototypeApproval(w http.ResponseWriter, r *http.Request) {
	var in core.PrototypeApprovalInput
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	in.Document = chi.URLParam(r, "d")
	v, err := a.core.RequestPrototypeApproval(r.Context(), actorOf(r), chi.URLParam(r, "p"), in)
	respond(w, v, err)
}

// Runner of the coding agent (ADR-0094, stage 6). The runner's own routes
// authenticate with its token (Bearer).

func (a *api) runnerPoll(w http.ResponseWriter, r *http.Request) {
	var hello core.RunnerHello
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&hello)
	wait, _ := strconv.Atoi(r.URL.Query().Get("wait"))
	ops, err := a.core.RunnerPoll(r.Context(), bearer(r), hello, time.Duration(wait)*time.Second)
	respond(w, map[string]any{"ops": ops}, err)
}

func (a *api) runnerReply(w http.ResponseWriter, r *http.Request) {
	var in core.RunnerResult
	// Changed files come back here (base64 in JSON): up to the change limit plus room.
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20)).Decode(&in); err != nil {
		writeErr(w, &core.InvalidError{Key: "validation.json", Msg: "invalid JSON: " + err.Error()})
		return
	}
	err := a.core.RunnerReply(r.Context(), bearer(r), chi.URLParam(r, "id"), in)
	respond(w, map[string]bool{"ok": true}, err)
}

func (a *api) runnerSource(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/gzip")
	if err := a.core.RunSource(r.Context(), bearer(r), chi.URLParam(r, "run"), w); err != nil {
		writeErr(w, err)
	}
}

func (a *api) listRunners(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.Runners(r.Context(), actorOf(r), chi.URLParam(r, "p"))
	respond(w, v, err)
}

func (a *api) addRunner(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.AddRunner(r.Context(), actorOf(r), chi.URLParam(r, "p"), in.Name)
	respondStatus(w, http.StatusCreated, v, err)
}

func (a *api) deleteRunner(w http.ResponseWriter, r *http.Request) {
	err := a.core.DeleteRunner(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"))
	respond(w, map[string]bool{"ok": true}, err)
}

func (a *api) handoffRuns(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.Runs(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "h"))
	respond(w, v, err)
}

func (a *api) cancelRun(w http.ResponseWriter, r *http.Request) {
	err := a.core.CancelRun(r.Context(), actorOf(r), chi.URLParam(r, "p"), chi.URLParam(r, "id"))
	respond(w, map[string]bool{"ok": true}, err)
}

// Organization defaults (ADR-0094): own binding text and run budget.

func (a *api) orgInstructions(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.OrgAIInstructions(r.Context(), actorOf(r), chi.URLParam(r, "o"))
	respond(w, v, err)
}

func (a *api) setOrgInstructions(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Text string `json:"text"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.SetOrgAIInstructions(r.Context(), actorOf(r), chi.URLParam(r, "o"), in.Text)
	respond(w, v, err)
}

func (a *api) orgRunDefaults(w http.ResponseWriter, r *http.Request) {
	v, err := a.core.OrgRunDefaults(r.Context(), actorOf(r), chi.URLParam(r, "o"))
	respond(w, v, err)
}

func (a *api) setOrgRunDefaults(w http.ResponseWriter, r *http.Request) {
	var in struct {
		BudgetCents int `json:"budgetCents"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, err)
		return
	}
	v, err := a.core.SetOrgRunDefaults(r.Context(), actorOf(r), chi.URLParam(r, "o"), in.BudgetCents)
	respond(w, v, err)
}
