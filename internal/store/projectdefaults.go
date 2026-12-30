package store

import (
	"context"
	"database/sql"
	"errors"
)

// UserProjectDefaults returns the defaults a person set for their new
// personal projects as JSON ("" = none, ADR-0132).
func (d *DB) UserProjectDefaults(ctx context.Context, userID string) (string, error) {
	var s string
	err := d.QueryRow(ctx, `SELECT project_defaults FROM user_prefs WHERE user_id = ?`, userID).Scan(&s)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return s, err
}

// SaveUserProjectDefaults stores a person's defaults for new projects ("" removes them).
func (d *DB) SaveUserProjectDefaults(ctx context.Context, userID, defaults string) error {
	_, err := d.Exec(ctx, `INSERT INTO user_prefs (user_id, tenant_id, project_defaults, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (user_id) DO UPDATE SET project_defaults = excluded.project_defaults, updated_at = excluded.updated_at`,
		userID, TenantOf(ctx), defaults, Now())
	return err
}

// OrgProjectDefaults returns an organization's defaults for its new projects as JSON ("" = none).
func (d *DB) OrgProjectDefaults(ctx context.Context, orgID string) (string, error) {
	var s string
	err := d.QueryRow(ctx, `SELECT project_defaults FROM organizations WHERE tenant_id = ? AND id = ?`, TenantOf(ctx), orgID).Scan(&s)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return s, err
}

// SaveOrgProjectDefaults stores an organization's defaults for new projects ("" removes them).
func (d *DB) SaveOrgProjectDefaults(ctx context.Context, orgID, defaults string) error {
	res, err := d.Exec(ctx, `UPDATE organizations SET project_defaults = ? WHERE tenant_id = ? AND id = ?`, defaults, TenantOf(ctx), orgID)
	return affected(res, err)
}
