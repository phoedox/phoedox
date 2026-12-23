package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// UI themes (ui-themes-concept).

// Theme is a token set with fonts, shape and optional own CSS.
type Theme struct {
	ID          string          `json:"id"`
	Scope       string          `json:"scope"` // user | project | org | instance
	OwnerID     string          `json:"ownerId"`
	Name        string          `json:"name"`
	Data        json.RawMessage `json:"data"`
	CSS         string          `json:"css"`
	CSSReleased string          `json:"cssReleased"` // comma-separated Phoedox versions the CSS is released for
	// OriginID and OriginVersion: the store item a theme was installed from.
	OriginID      string `json:"originId,omitempty"`
	OriginVersion string `json:"originVersion,omitempty"`
	CreatedBy     string `json:"createdBy"`
	CreatedAt     Time   `json:"createdAt"`
	UpdatedAt     Time   `json:"updatedAt"`
}

const themeCols = `id, scope, owner_id, name, data, css, css_released, origin_id, origin_version, created_by, created_at, updated_at`

func scanTheme(r interface{ Scan(...any) error }) (Theme, error) {
	var t Theme
	var data string
	err := r.Scan(&t.ID, &t.Scope, &t.OwnerID, &t.Name, &data, &t.CSS, &t.CSSReleased, &t.OriginID, &t.OriginVersion, &t.CreatedBy, &t.CreatedAt, &t.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return t, ErrNotFound
	}
	t.Data = json.RawMessage(data)
	return t, err
}

// SaveTheme inserts or updates a theme.
func (d *DB) SaveTheme(ctx context.Context, t Theme) error {
	_, err := d.Exec(ctx, `INSERT INTO themes (id, tenant_id, scope, owner_id, name, data, css, css_released, origin_id, origin_version, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET name = excluded.name, data = excluded.data, css = excluded.css, css_released = excluded.css_released, origin_id = excluded.origin_id, origin_version = excluded.origin_version, updated_at = excluded.updated_at`,
		t.ID, TenantOf(ctx), t.Scope, t.OwnerID, t.Name, string(t.Data), t.CSS, t.CSSReleased, t.OriginID, t.OriginVersion, t.CreatedBy, t.CreatedAt, t.UpdatedAt)
	return err
}

// GetTheme reads a theme.
func (d *DB) GetTheme(ctx context.Context, id string) (Theme, error) {
	return scanTheme(d.QueryRow(ctx, `SELECT `+themeCols+` FROM themes WHERE id = ?`, id))
}

// Themes lists the themes of one owner.
func (d *DB) Themes(ctx context.Context, scope, ownerID string) ([]Theme, error) {
	rows, err := d.Query(ctx, `SELECT `+themeCols+` FROM themes WHERE scope = ? AND owner_id = ? ORDER BY name`, scope, ownerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Theme{}
	for rows.Next() {
		t, err := scanTheme(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// DeleteTheme removes a theme and clears it where it was chosen.
func (d *DB) DeleteTheme(ctx context.Context, id string) error {
	return d.InTx(ctx, func(tx *Tx) error {
		for _, q := range []string{`UPDATE users SET theme_id = '' WHERE theme_id = ?`, `UPDATE projects SET theme_id = '' WHERE theme_id = ?`, `UPDATE organizations SET theme_id = '', theme_forced = FALSE WHERE theme_id = ?`} {
			if _, err := tx.Exec(ctx, q, id); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `DELETE FROM themes WHERE id = ?`, id)
		return err
	})
}

// UserTheme is a person's theme choice.
type UserTheme struct {
	ThemeID  string `json:"themeId"`
	Always   bool   `json:"always"`
	Contrast string `json:"contrast"` // "" | high | variant
}

// GetUserTheme reads a person's theme choice.
func (d *DB) GetUserTheme(ctx context.Context, userID string) (UserTheme, error) {
	var u UserTheme
	err := d.QueryRow(ctx, `SELECT theme_id, theme_always, theme_contrast FROM users WHERE id = ?`, userID).Scan(&u.ThemeID, &u.Always, &u.Contrast)
	if errors.Is(err, sql.ErrNoRows) {
		return u, ErrNotFound
	}
	return u, err
}

// SetUserTheme stores a person's theme choice.
func (d *DB) SetUserTheme(ctx context.Context, userID string, u UserTheme) error {
	_, err := d.Exec(ctx, `UPDATE users SET theme_id = ?, theme_always = ?, theme_contrast = ? WHERE id = ?`, u.ThemeID, u.Always, u.Contrast, userID)
	return err
}

// ProjectThemeID reads a project's theme.
func (d *DB) ProjectThemeID(ctx context.Context, projectID string) (string, error) {
	var id string
	err := d.QueryRow(ctx, `SELECT theme_id FROM projects WHERE id = ?`, projectID).Scan(&id)
	return id, err
}

// SetProjectTheme sets a project's theme ("" = none).
func (d *DB) SetProjectTheme(ctx context.Context, projectID, themeID string) error {
	_, err := d.Exec(ctx, `UPDATE projects SET theme_id = ? WHERE id = ?`, themeID, projectID)
	return err
}

// OrgTheme reads an organization's default theme and whether it is forced.
func (d *DB) OrgTheme(ctx context.Context, orgID string) (string, bool, error) {
	var id string
	var forced bool
	err := d.QueryRow(ctx, `SELECT theme_id, theme_forced FROM organizations WHERE id = ?`, orgID).Scan(&id, &forced)
	return id, forced, err
}

// SetOrgTheme sets an organization's default theme.
func (d *DB) SetOrgTheme(ctx context.Context, orgID, themeID string, forced bool) error {
	_, err := d.Exec(ctx, `UPDATE organizations SET theme_id = ?, theme_forced = ? WHERE id = ?`, themeID, forced, orgID)
	return err
}

// ThemeSubmission is a personal theme offered to the system admins as a
// platform theme.
type ThemeSubmission struct {
	ID        string `json:"id"`
	ThemeID   string `json:"themeId"`
	UserID    string `json:"userId"`
	Note      string `json:"note,omitempty"`
	Status    string `json:"status"` // pending | accepted | declined
	DecidedBy string `json:"decidedBy,omitempty"`
	DecidedAt *Time  `json:"decidedAt,omitempty"`
	CopyID    string `json:"copyId,omitempty"` // the instance theme made on acceptance
	CreatedAt Time   `json:"createdAt"`
}

const themeSubmissionCols = `id, theme_id, user_id, note, status, decided_by, decided_at, copy_id, created_at`

func scanThemeSubmission(r interface{ Scan(...any) error }) (ThemeSubmission, error) {
	var x ThemeSubmission
	var decided sql.Null[Time]
	err := r.Scan(&x.ID, &x.ThemeID, &x.UserID, &x.Note, &x.Status, &x.DecidedBy, &decided, &x.CopyID, &x.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return x, ErrNotFound
	}
	if decided.Valid {
		x.DecidedAt = &decided.V
	}
	return x, err
}

// SaveThemeSubmission inserts or updates a submission.
func (d *DB) SaveThemeSubmission(ctx context.Context, x ThemeSubmission) error {
	var decided any
	if x.DecidedAt != nil {
		decided = *x.DecidedAt
	}
	_, err := d.Exec(ctx, `INSERT INTO theme_submissions (id, tenant_id, theme_id, user_id, note, status, decided_by, decided_at, copy_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET note = excluded.note, status = excluded.status, decided_by = excluded.decided_by, decided_at = excluded.decided_at, copy_id = excluded.copy_id`,
		x.ID, TenantOf(ctx), x.ThemeID, x.UserID, x.Note, x.Status, x.DecidedBy, decided, x.CopyID, x.CreatedAt)
	return err
}

// GetThemeSubmission reads a submission.
func (d *DB) GetThemeSubmission(ctx context.Context, id string) (ThemeSubmission, error) {
	return scanThemeSubmission(d.QueryRow(ctx, `SELECT `+themeSubmissionCols+` FROM theme_submissions WHERE id = ?`, id))
}

// ThemeSubmissions lists submissions with a status ("" = all), newest
// first; themeID narrows them to one theme.
func (d *DB) ThemeSubmissions(ctx context.Context, status, themeID string) ([]ThemeSubmission, error) {
	q := `SELECT ` + themeSubmissionCols + ` FROM theme_submissions WHERE tenant_id = ?`
	args := []any{TenantOf(ctx)}
	if status != "" {
		q += ` AND status = ?`
		args = append(args, status)
	}
	if themeID != "" {
		q += ` AND theme_id = ?`
		args = append(args, themeID)
	}
	rows, err := d.Query(ctx, q+` ORDER BY created_at DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ThemeSubmission{}
	for rows.Next() {
		x, err := scanThemeSubmission(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}
