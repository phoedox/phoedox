package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// HandoffSettings say how a project hands work to Git (ADR-0094).
type HandoffSettings struct {
	ProjectID string `json:"-"`
	// Mode is ci (an issue for the customer's CI), phoedox (Phoedox runs
	// the coding agent) or both.
	Mode      string   `json:"mode"`
	RepoID    string   `json:"repoId,omitempty"`
	Base      string   `json:"base,omitempty"`
	Labels    []string `json:"labels"`
	Assignees []string `json:"assignees"`
	// Mention is written at the end of the issue, e.g. "@claude".
	Mention string `json:"mention,omitempty"`
	BoardID string `json:"boardId,omitempty"`
	Column  string `json:"column,omitempty"`
	// RunBudgetCents and RunMaxSteps limit each run of the coding agent
	// through Phoedox (the project's background AI budget applies too).
	RunBudgetCents int `json:"runBudgetCents"` // 0: the organization's or instance's default
	// AIStart says whether AI clients may start hand-offs: off, suggest, direct, auto.
	AIStart     string `json:"aiStart"`
	RunMaxSteps int    `json:"runMaxSteps"`
	UpdatedAt   Time   `json:"updatedAt"`
}

// Handoff is one hand-off of an entry (a process) to a repository.
type Handoff struct {
	ID          string `json:"id"`
	ProjectID   string `json:"projectId"`
	EntityID    string `json:"entityId,omitempty"`
	EntityName  string `json:"entityName"`
	RepoID      string `json:"repoId"`
	Repo        string `json:"repo,omitempty"` // owner/name
	Mode        string `json:"mode"`
	Title       string `json:"title"`
	Branch      string `json:"branch"`
	Base        string `json:"base"`
	IssueNumber int    `json:"issueNumber,omitempty"`
	IssueURL    string `json:"issueUrl,omitempty"`
	TaskID      string `json:"taskId,omitempty"`
	PRNumber    int    `json:"prNumber,omitempty"`
	PRURL       string `json:"prUrl,omitempty"`
	Status      string `json:"status"` // open | pr | merged | closed | failed
	PackageHash string `json:"packageHash,omitempty"`
	Error       string `json:"error,omitempty"`
	CreatedBy   string `json:"createdBy"`
	CreatedAt   Time   `json:"createdAt"`
	UpdatedAt   Time   `json:"updatedAt"`
}

func trimmedList(s string) []string {
	out := []string{}
	for _, v := range strings.Split(s, ",") {
		if v = strings.TrimSpace(v); v != "" {
			out = append(out, v)
		}
	}
	return out
}

// GetHandoffSettings returns a project's settings (defaults if none).
func (d *DB) GetHandoffSettings(ctx context.Context, projectID string) (HandoffSettings, error) {
	x := HandoffSettings{ProjectID: projectID, Mode: "ci", Labels: []string{}, Assignees: []string{}, RunMaxSteps: 60, AIStart: "off"}
	var repo, board sql.NullString
	var labels, assignees string
	err := d.QueryRow(ctx, `SELECT mode, repo_id, base, labels, assignees, mention, board_id, column_id, run_budget_cents, run_max_steps, ai_start, updated_at FROM handoff_settings WHERE project_id = ?`, projectID).
		Scan(&x.Mode, &repo, &x.Base, &labels, &assignees, &x.Mention, &board, &x.Column, &x.RunBudgetCents, &x.RunMaxSteps, &x.AIStart, &x.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return x, nil
	}
	x.RepoID, x.BoardID = repo.String, board.String
	x.Labels, x.Assignees = trimmedList(labels), trimmedList(assignees)
	return x, err
}

// SaveHandoffSettings stores a project's settings.
func (d *DB) SaveHandoffSettings(ctx context.Context, x HandoffSettings) error {
	_, err := d.Exec(ctx, `INSERT INTO handoff_settings (project_id, tenant_id, mode, repo_id, base, labels, assignees, mention, board_id, column_id, run_budget_cents, run_max_steps, ai_start, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (project_id) DO UPDATE SET mode = excluded.mode, repo_id = excluded.repo_id, base = excluded.base, labels = excluded.labels,
		assignees = excluded.assignees, mention = excluded.mention, board_id = excluded.board_id, column_id = excluded.column_id,
		run_budget_cents = excluded.run_budget_cents, run_max_steps = excluded.run_max_steps, ai_start = excluded.ai_start, updated_at = excluded.updated_at`,
		x.ProjectID, TenantOf(ctx), x.Mode, nullable(x.RepoID), x.Base, strings.Join(x.Labels, ","), strings.Join(x.Assignees, ","), x.Mention, nullable(x.BoardID), x.Column,
		x.RunBudgetCents, x.RunMaxSteps, x.AIStart, Now())
	return err
}

const handoffCols = `h.id, h.project_id, h.entity_id, h.entity_name, h.repo_id, r.owner || '/' || r.name, h.mode, h.title, h.branch, h.base,
	h.issue_number, h.issue_url, h.task_id, h.pr_number, h.pr_url, h.status, h.package_hash, h.error, h.created_by, h.created_at, h.updated_at`

func scanHandoff(r interface{ Scan(...any) error }) (Handoff, error) {
	var x Handoff
	var ent, task sql.NullString
	err := r.Scan(&x.ID, &x.ProjectID, &ent, &x.EntityName, &x.RepoID, &x.Repo, &x.Mode, &x.Title, &x.Branch, &x.Base,
		&x.IssueNumber, &x.IssueURL, &task, &x.PRNumber, &x.PRURL, &x.Status, &x.PackageHash, &x.Error, &x.CreatedBy, &x.CreatedAt, &x.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return x, ErrNotFound
	}
	x.EntityID, x.TaskID = ent.String, task.String
	return x, err
}

func (d *DB) handoffs(ctx context.Context, where string, args ...any) ([]Handoff, error) {
	rows, err := d.Query(ctx, `SELECT `+handoffCols+` FROM handoffs h JOIN code_repos r ON r.id = h.repo_id WHERE `+where+` ORDER BY h.created_at DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Handoff{}
	for rows.Next() {
		x, err := scanHandoff(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// Handoffs lists a project's hand-offs, or those of one entry.
func (d *DB) Handoffs(ctx context.Context, projectID, entityID string) ([]Handoff, error) {
	if entityID != "" {
		return d.handoffs(ctx, `h.project_id = ? AND h.entity_id = ?`, projectID, entityID)
	}
	return d.handoffs(ctx, `h.project_id = ?`, projectID)
}

// OpenHandoffs lists the hand-offs of a repository whose pull request is
// not merged or closed yet.
func (d *DB) OpenHandoffs(ctx context.Context, repoID string) ([]Handoff, error) {
	return d.handoffs(ctx, `h.repo_id = ? AND h.status IN ('open', 'pr')`, repoID)
}

// GetHandoff returns one hand-off of a project.
func (d *DB) GetHandoff(ctx context.Context, projectID, id string) (Handoff, error) {
	return scanHandoff(d.QueryRow(ctx, `SELECT `+handoffCols+` FROM handoffs h JOIN code_repos r ON r.id = h.repo_id WHERE h.id = ? AND h.project_id = ?`, id, projectID))
}

// SaveHandoff creates or updates a hand-off.
func (d *DB) SaveHandoff(ctx context.Context, x Handoff) error {
	now := Now()
	_, err := d.Exec(ctx, `INSERT INTO handoffs (id, tenant_id, project_id, entity_id, entity_name, repo_id, mode, title, branch, base, issue_number, issue_url,
		task_id, pr_number, pr_url, status, package_hash, error, created_by, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET title = excluded.title, branch = excluded.branch, base = excluded.base, issue_number = excluded.issue_number,
		issue_url = excluded.issue_url, task_id = excluded.task_id, pr_number = excluded.pr_number, pr_url = excluded.pr_url, status = excluded.status,
		package_hash = excluded.package_hash, error = excluded.error, updated_at = excluded.updated_at`,
		x.ID, TenantOf(ctx), x.ProjectID, nullable(x.EntityID), x.EntityName, x.RepoID, x.Mode, x.Title, x.Branch, x.Base, x.IssueNumber, x.IssueURL,
		nullable(x.TaskID), x.PRNumber, x.PRURL, x.Status, x.PackageHash, x.Error, x.CreatedBy, now, now)
	return err
}
