package store

import (
	"context"
	"database/sql"
	"errors"
)

// Runner executes the tools of coding agents that Phoedox runs (ADR-0094).
type Runner struct {
	ID        string `json:"id"`
	TenantID  string `json:"-"`
	ProjectID string `json:"projectId"`
	Name      string `json:"name"`
	TokenHash string `json:"-"`
	// Commands: the runner allows run_command (set on the runner's side).
	Commands  bool   `json:"commands"`
	Version   string `json:"version,omitempty"`
	Hostname  string `json:"hostname,omitempty"`
	LastSeen  Time   `json:"lastSeen"`
	CreatedBy string `json:"createdBy"`
	CreatedAt Time   `json:"createdAt"`
}

// Run is one run of the coding agent for a hand-off.
type Run struct {
	ID           string `json:"id"`
	ProjectID    string `json:"projectId"`
	HandoffID    string `json:"handoffId"`
	RunnerID     string `json:"runnerId,omitempty"`
	Status       string `json:"status"` // queued | running | done | failed | cancelled
	Model        string `json:"model,omitempty"`
	Steps        int    `json:"steps"`
	MaxSteps     int    `json:"maxSteps"`
	BudgetMicros int64  `json:"budgetMicros"`
	CostMicros   int64  `json:"costMicros"`
	Summary      string `json:"summary,omitempty"`
	Log          JSON   `json:"log"`
	Error        string `json:"error,omitempty"`
	CreatedBy    string `json:"createdBy"`
	CreatedAt    Time   `json:"createdAt"`
	StartedAt    Time   `json:"startedAt"`
	FinishedAt   Time   `json:"finishedAt"`
}

const runnerCols = `id, tenant_id, project_id, name, token_hash, commands, version, hostname, last_seen, created_by, created_at`

func scanRunner(r interface{ Scan(...any) error }) (Runner, error) {
	var x Runner
	err := r.Scan(&x.ID, &x.TenantID, &x.ProjectID, &x.Name, &x.TokenHash, &x.Commands, &x.Version, &x.Hostname, &x.LastSeen, &x.CreatedBy, &x.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return x, ErrNotFound
	}
	return x, err
}

// AddRunner registers a runner.
func (d *DB) AddRunner(ctx context.Context, x Runner) error {
	_, err := d.Exec(ctx, `INSERT INTO runners (id, tenant_id, project_id, name, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		x.ID, TenantOf(ctx), x.ProjectID, x.Name, x.TokenHash, x.CreatedBy, Now())
	return err
}

// Runners lists the runners of a project.
func (d *DB) Runners(ctx context.Context, projectID string) ([]Runner, error) {
	rows, err := d.Query(ctx, `SELECT `+runnerCols+` FROM runners WHERE project_id = ? ORDER BY name`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Runner{}
	for rows.Next() {
		x, err := scanRunner(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// RunnerByToken finds a runner by the hash of its token (all tenants).
func (d *DB) RunnerByToken(ctx context.Context, tokenHash string) (Runner, error) {
	return scanRunner(d.QueryRow(System(ctx), `SELECT `+runnerCols+` FROM runners WHERE token_hash = ?`, tokenHash))
}

// RunnerSeen stores when a runner last asked for work and what it allows.
func (d *DB) RunnerSeen(ctx context.Context, id, version, hostname string, commands bool) error {
	_, err := d.Exec(ctx, `UPDATE runners SET last_seen = ?, version = ?, hostname = ?, commands = ? WHERE id = ?`, Now(), version, hostname, commands, id)
	return err
}

// DeleteRunner removes a runner.
func (d *DB) DeleteRunner(ctx context.Context, projectID, id string) error {
	res, err := d.Exec(ctx, `DELETE FROM runners WHERE id = ? AND project_id = ?`, id, projectID)
	return affected(res, err)
}

const runCols = `id, project_id, handoff_id, runner_id, status, model, steps, max_steps, budget_micros, cost_micros, summary, log, error, created_by, created_at, started_at, finished_at`

func scanRun(r interface{ Scan(...any) error }) (Run, error) {
	var x Run
	var runner sql.NullString
	var log string
	err := r.Scan(&x.ID, &x.ProjectID, &x.HandoffID, &runner, &x.Status, &x.Model, &x.Steps, &x.MaxSteps, &x.BudgetMicros, &x.CostMicros, &x.Summary, &log, &x.Error,
		&x.CreatedBy, &x.CreatedAt, &x.StartedAt, &x.FinishedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return x, ErrNotFound
	}
	x.RunnerID, x.Log = runner.String, JSON(log)
	return x, err
}

func timeOrNil(t Time) any {
	if t.IsZero() {
		return nil
	}
	return t
}

// SaveRun creates or updates a run.
func (d *DB) SaveRun(ctx context.Context, x Run) error {
	if len(x.Log) == 0 {
		x.Log = JSON("[]")
	}
	_, err := d.Exec(ctx, `INSERT INTO runs (`+runCols+`, tenant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET runner_id = excluded.runner_id, status = excluded.status, model = excluded.model, steps = excluded.steps,
		cost_micros = excluded.cost_micros, summary = excluded.summary, log = excluded.log, error = excluded.error,
		started_at = excluded.started_at, finished_at = excluded.finished_at`,
		x.ID, x.ProjectID, x.HandoffID, nullable(x.RunnerID), x.Status, x.Model, x.Steps, x.MaxSteps, x.BudgetMicros, x.CostMicros, x.Summary, string(x.Log), x.Error,
		x.CreatedBy, timeOrNil(x.CreatedAt), timeOrNil(x.StartedAt), timeOrNil(x.FinishedAt), TenantOf(ctx))
	return err
}

// GetRun returns a run of a project.
func (d *DB) GetRun(ctx context.Context, projectID, id string) (Run, error) {
	return scanRun(d.QueryRow(ctx, `SELECT `+runCols+` FROM runs WHERE id = ? AND project_id = ?`, id, projectID))
}

// HandoffRuns lists the runs of a hand-off, newest first.
func (d *DB) HandoffRuns(ctx context.Context, handoffID string) ([]Run, error) {
	rows, err := d.Query(ctx, `SELECT `+runCols+` FROM runs WHERE handoff_id = ? ORDER BY created_at DESC`, handoffID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Run{}
	for rows.Next() {
		x, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// FailUnfinishedRuns marks runs that a restart interrupted (all tenants).
func (d *DB) FailUnfinishedRuns(ctx context.Context, msg string) error {
	_, err := d.Exec(System(ctx), `UPDATE runs SET status = 'failed', error = ?, finished_at = ? WHERE status IN ('queued', 'running')`, msg, Now())
	return err
}
