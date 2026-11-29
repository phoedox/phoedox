package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// Custom roles (ADR-0093): named sets of permissions of an organization.

// Role is a custom role.
type Role struct {
	ID          string   `json:"id"`
	OrgID       string   `json:"-"`
	Name        string   `json:"name"`
	Permissions []string `json:"permissions"`
	CreatedAt   Time     `json:"createdAt"`
}

func scanRole(r interface{ Scan(...any) error }) (Role, error) {
	var x Role
	var perms string
	err := r.Scan(&x.ID, &x.OrgID, &x.Name, &perms, &x.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return x, ErrNotFound
	}
	x.Permissions = splitList(perms)
	if x.Permissions == nil {
		x.Permissions = []string{}
	}
	return x, err
}

// Roles lists an organization's custom roles.
func (d *DB) Roles(ctx context.Context, orgID string) ([]Role, error) {
	rows, err := d.Query(ctx, `SELECT id, org_id, name, permissions, created_at FROM roles WHERE org_id = ? ORDER BY name`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Role{}
	for rows.Next() {
		r, err := scanRole(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// GetRole returns a custom role.
func (d *DB) GetRole(ctx context.Context, id string) (Role, error) {
	return scanRole(d.QueryRow(ctx, `SELECT id, org_id, name, permissions, created_at FROM roles WHERE id = ?`, id))
}

// SaveRole creates or changes a custom role.
func (d *DB) SaveRole(ctx context.Context, r Role) error {
	_, err := d.Exec(ctx, `INSERT INTO roles (id, tenant_id, org_id, name, permissions, created_at) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET name = excluded.name, permissions = excluded.permissions`,
		r.ID, TenantOf(ctx), r.OrgID, r.Name, strings.Join(r.Permissions, ","), r.CreatedAt)
	return err
}

// SyncRoleBase sets the built-in role of everyone holding a custom role
// (after its permissions changed).
func (d *DB) SyncRoleBase(ctx context.Context, roleID, base string) error {
	if _, err := d.Exec(ctx, `UPDATE project_members SET role = ? WHERE custom_role = ?`, base, roleID); err != nil {
		return err
	}
	_, err := d.Exec(ctx, `UPDATE project_groups SET role = ? WHERE custom_role = ?`, base, roleID)
	return err
}

// DeleteRole removes a custom role; holders keep its built-in role.
func (d *DB) DeleteRole(ctx context.Context, orgID, id string) error {
	return d.InTx(ctx, func(tx *Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE project_members SET custom_role = NULL WHERE custom_role = ?`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE project_groups SET custom_role = NULL WHERE custom_role = ?`, id); err != nil {
			return err
		}
		res, err := tx.Exec(ctx, `DELETE FROM roles WHERE id = ? AND org_id = ?`, id, orgID)
		return affected(res, err)
	})
}

// SetMemberCustomRole sets (or clears with "") a member's custom role.
func (d *DB) SetMemberCustomRole(ctx context.Context, projectID, userID, roleID string) error {
	_, err := d.Exec(ctx, `UPDATE project_members SET custom_role = ? WHERE project_id = ? AND user_id = ?`, nullable(roleID), projectID, userID)
	return err
}

// SetGroupCustomRole sets (or clears) a project group's custom role.
func (d *DB) SetGroupCustomRole(ctx context.Context, projectID, groupID, roleID string) error {
	_, err := d.Exec(ctx, `UPDATE project_groups SET custom_role = ? WHERE project_id = ? AND group_id = ?`, nullable(roleID), projectID, groupID)
	return err
}

// UserCustomRoles returns the permission lists of the custom roles a user
// holds in a project (directly and through groups), and whether one of
// their assignments has no custom role (a plain built-in role).
func (d *DB) UserCustomRoles(ctx context.Context, projectID, userID string) (perms [][]string, plain []string, err error) {
	rows, err := d.Query(ctx, `SELECT m.role, COALESCE(r.permissions, ''), m.custom_role IS NOT NULL FROM project_members m LEFT JOIN roles r ON r.id = m.custom_role
		WHERE m.project_id = ? AND m.user_id = ? AND (m.expires_at IS NULL OR m.expires_at > ?)
		UNION ALL
		SELECT pg.role, COALESCE(r.permissions, ''), pg.custom_role IS NOT NULL FROM project_groups pg JOIN group_members gm ON gm.group_id = pg.group_id LEFT JOIN roles r ON r.id = pg.custom_role
		WHERE pg.project_id = ? AND gm.user_id = ?`, projectID, userID, Now(), projectID, userID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var role, p string
		var custom bool
		if err := rows.Scan(&role, &p, &custom); err != nil {
			return nil, nil, err
		}
		if custom {
			perms = append(perms, splitList(p))
		} else {
			plain = append(plain, role)
		}
	}
	return perms, plain, rows.Err()
}
