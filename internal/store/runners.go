package store

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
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

// Run is one run of a coding agent: Phoedox's own for a hand-off (source
// phoedox) or an external tool's on a card or entry (source external,
// ADR-0104).
type Run struct {
	ID           string `json:"id"`
	ProjectID    string `json:"projectId"`
	HandoffID    string `json:"handoffId,omitempty"`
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
	Source       string `json:"source"` // phoedox | external
	TaskID       string `json:"taskId,omitempty"`
	EntityID     string `json:"entityId,omitempty"`
	Title        string `json:"title,omitempty"`
	Tool         string `json:"tool,omitempty"`
	// Results are links to what the run produced (RunResult list).
	Results         JSON  `json:"results"`
	StopRequestedAt Time  `json:"stopRequestedAt"`
	TranscriptBytes int64 `json:"transcriptBytes"`
	UpdatedAt       Time  `json:"updatedAt"`
}

// RunEvent is one entry of a run's transcript.
type RunEvent struct {
	ID   int64  `json:"id"`
	Kind string `json:"kind"` // message | tool_call | tool_result | diff | log | error | status
	Role string `json:"role,omitempty"`
	Name string `json:"name,omitempty"`
	Text string `json:"text,omitempty"`
	Data JSON   `json:"data,omitempty"`
	At   Time   `json:"at"`
	Size int    `json:"-"`
}

// RunFilter selects runs of a project.
type RunFilter struct {
	HandoffID, TaskID, EntityID, Status, Source string
	Limit                                       int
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

const runCols = `id, project_id, handoff_id, runner_id, status, model, steps, max_steps, budget_micros, cost_micros, summary, log, error, created_by, created_at, started_at, finished_at,
	source, task_id, entity_id, title, tool, results, stop_requested_at, transcript_bytes, updated_at`

func scanRun(r interface{ Scan(...any) error }) (Run, error) {
	var x Run
	var runner, handoff, task, entity sql.NullString
	var log, results string
	err := r.Scan(&x.ID, &x.ProjectID, &handoff, &runner, &x.Status, &x.Model, &x.Steps, &x.MaxSteps, &x.BudgetMicros, &x.CostMicros, &x.Summary, &log, &x.Error,
		&x.CreatedBy, &x.CreatedAt, &x.StartedAt, &x.FinishedAt,
		&x.Source, &task, &entity, &x.Title, &x.Tool, &results, &x.StopRequestedAt, &x.TranscriptBytes, &x.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return x, ErrNotFound
	}
	x.RunnerID, x.HandoffID, x.TaskID, x.EntityID, x.Log, x.Results = runner.String, handoff.String, task.String, entity.String, JSON(log), JSON(results)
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
	if len(x.Results) == 0 {
		x.Results = JSON("[]")
	}
	if x.Source == "" {
		x.Source = "phoedox"
	}
	// stop_requested_at and transcript_bytes have their own writers.
	_, err := d.Exec(ctx, `INSERT INTO runs (id, project_id, handoff_id, runner_id, status, model, steps, max_steps, budget_micros, cost_micros, summary, log, error,
		created_by, created_at, started_at, finished_at, source, task_id, entity_id, title, tool, results, updated_at, tenant_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET runner_id = excluded.runner_id, status = excluded.status, model = excluded.model, steps = excluded.steps,
		cost_micros = excluded.cost_micros, summary = excluded.summary, log = excluded.log, error = excluded.error,
		started_at = excluded.started_at, finished_at = excluded.finished_at, title = excluded.title, tool = excluded.tool,
		results = excluded.results, task_id = excluded.task_id, entity_id = excluded.entity_id, updated_at = excluded.updated_at`,
		x.ID, x.ProjectID, nullable(x.HandoffID), nullable(x.RunnerID), x.Status, x.Model, x.Steps, x.MaxSteps, x.BudgetMicros, x.CostMicros, x.Summary, string(x.Log), x.Error,
		x.CreatedBy, timeOrNil(x.CreatedAt), timeOrNil(x.StartedAt), timeOrNil(x.FinishedAt), x.Source, nullable(x.TaskID), nullable(x.EntityID), x.Title, x.Tool,
		string(x.Results), Now(), TenantOf(ctx))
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

// Runs lists runs of a project, newest first.
func (d *DB) Runs(ctx context.Context, projectID string, f RunFilter) ([]Run, error) {
	q := `SELECT ` + runCols + ` FROM runs WHERE project_id = ?`
	args := []any{projectID}
	for _, c := range []struct{ col, v string }{{"handoff_id", f.HandoffID}, {"task_id", f.TaskID}, {"entity_id", f.EntityID}, {"status", f.Status}, {"source", f.Source}} {
		if c.v != "" {
			q += ` AND ` + c.col + ` = ?`
			args = append(args, c.v)
		}
	}
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 50
	}
	rows, err := d.Query(ctx, q+` ORDER BY created_at DESC LIMIT `+strconv.Itoa(f.Limit), args...)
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

// RequestRunStop records that someone asked the run's tool to stop.
func (d *DB) RequestRunStop(ctx context.Context, projectID, id string) error {
	_, err := d.Exec(ctx, `UPDATE runs SET stop_requested_at = ?, updated_at = ? WHERE id = ? AND project_id = ?`, Now(), Now(), id, projectID)
	return err
}

// AddRunEvents appends transcript entries and counts their size on the run.
func (d *DB) AddRunEvents(ctx context.Context, projectID, runID string, evs []RunEvent) ([]RunEvent, error) {
	err := d.InTx(ctx, func(tx *Tx) error {
		var total int64
		now := Now()
		for i := range evs {
			e := &evs[i]
			if e.At.IsZero() {
				e.At = now
			}
			data := string(e.Data)
			e.Size = len(e.Kind) + len(e.Role) + len(e.Name) + len(e.Text) + len(data)
			total += int64(e.Size)
			if err := tx.QueryRow(ctx, `INSERT INTO run_events (tenant_id, project_id, run_id, kind, role, name, text, data, size, at, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, TenantOf(ctx), projectID, runID, e.Kind, e.Role, e.Name, e.Text, data, e.Size, e.At, now).Scan(&e.ID); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE runs SET transcript_bytes = transcript_bytes + ?, updated_at = ? WHERE id = ? AND project_id = ?`, total, now, runID, projectID)
		return err
	})
	return evs, err
}

// RunEvents returns transcript entries after an id, oldest first.
func (d *DB) RunEvents(ctx context.Context, runID string, after int64, limit int) ([]RunEvent, error) {
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	rows, err := d.Query(ctx, `SELECT id, kind, role, name, text, data, size, at FROM run_events WHERE run_id = ? AND id > ? ORDER BY id LIMIT `+strconv.Itoa(limit), runID, after)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RunEvent{}
	for rows.Next() {
		var e RunEvent
		var data string
		if err := rows.Scan(&e.ID, &e.Kind, &e.Role, &e.Name, &e.Text, &data, &e.Size, &e.At); err != nil {
			return nil, err
		}
		if data != "" {
			e.Data = JSON(data)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ProjectRunStorage sums the transcripts of a project's runs (bytes).
func (d *DB) ProjectRunStorage(ctx context.Context, projectID string) (int64, error) {
	var n sql.NullInt64
	err := d.QueryRow(ctx, `SELECT SUM(transcript_bytes) FROM runs WHERE project_id = ?`, projectID).Scan(&n)
	return n.Int64, err
}

// PruneRunEvents deletes transcript entries of runs that finished before
// the given time (all tenants) and resets their size; the runs stay.
func (d *DB) PruneRunEvents(ctx context.Context, before Time) (int64, error) {
	ctx = System(ctx)
	res, err := d.Exec(ctx, `DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE finished_at IS NOT NULL AND finished_at < ?)`, before)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	_, err = d.Exec(ctx, `UPDATE runs SET transcript_bytes = 0 WHERE finished_at IS NOT NULL AND finished_at < ? AND transcript_bytes > 0`, before)
	return n, err
}

// FailUnfinishedRuns marks runs that a restart interrupted (all tenants).
func (d *DB) FailUnfinishedRuns(ctx context.Context, msg string) error {
	_, err := d.Exec(System(ctx), `UPDATE runs SET status = 'failed', error = ?, finished_at = ? WHERE status IN ('queued', 'running')`, msg, Now())
	return err
}
