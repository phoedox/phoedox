package store

import (
	"context"
	"strings"
)

// Folder permissions (ADR-0093): grants on a category or folder, inherited
// by its documents. A grant names a user, a group or nobody (everyone in
// the project); the role "none" closes the folder.

// FolderGrant is a rule on a folder.
type FolderGrant struct {
	ID        string `json:"id"`
	ProjectID string `json:"-"`
	Folder    string `json:"folder"`
	UserID    string `json:"userId,omitempty"`
	GroupID   string `json:"groupId,omitempty"`
	// Name is the user's or group's name ("" for everyone).
	Name      string `json:"name,omitempty"`
	Email     string `json:"email,omitempty"`
	Role      string `json:"role"` // none, reader, editor
	CreatedAt Time   `json:"createdAt"`
}

// FolderGrants lists the folder rules of a project (folder "" = all).
func (d *DB) FolderGrants(ctx context.Context, projectID, folder string) ([]FolderGrant, error) {
	q := `SELECT fg.id, fg.project_id, fg.folder, COALESCE(fg.user_id, ''), COALESCE(fg.group_id, ''), COALESCE(u.name, g.name, ''), COALESCE(u.email, ''), fg.role, fg.created_at
		FROM folder_grants fg LEFT JOIN users u ON u.id = fg.user_id LEFT JOIN groups g ON g.id = fg.group_id WHERE fg.project_id = ?`
	args := []any{projectID}
	if folder != "" {
		q += ` AND fg.folder = ?`
		args = append(args, folder)
	}
	rows, err := d.Query(ctx, q+` ORDER BY fg.folder, 6`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FolderGrant{}
	for rows.Next() {
		var g FolderGrant
		if err := rows.Scan(&g.ID, &g.ProjectID, &g.Folder, &g.UserID, &g.GroupID, &g.Name, &g.Email, &g.Role, &g.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// SetFolderGrant sets the rule of a principal on a folder (replacing an
// earlier one); userID and groupID both empty mean everyone.
func (d *DB) SetFolderGrant(ctx context.Context, g FolderGrant) error {
	return d.InTx(ctx, func(tx *Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM folder_grants WHERE project_id = ? AND folder = ? AND COALESCE(user_id, '') = ? AND COALESCE(group_id, '') = ?`,
			g.ProjectID, g.Folder, g.UserID, g.GroupID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO folder_grants (id, tenant_id, project_id, folder, user_id, group_id, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			g.ID, TenantOf(ctx), g.ProjectID, g.Folder, nullable(g.UserID), nullable(g.GroupID), g.Role, g.CreatedAt)
		return err
	})
}

// DeleteFolderGrant removes a rule.
func (d *DB) DeleteFolderGrant(ctx context.Context, projectID, id string) error {
	res, err := d.Exec(ctx, `DELETE FROM folder_grants WHERE id = ? AND project_id = ?`, id, projectID)
	return affected(res, err)
}

// MoveFolderGrants follows a renamed folder (and its sub-folders).
func (d *DB) MoveFolderGrants(ctx context.Context, projectID, from, to string) error {
	rows, err := d.Query(ctx, `SELECT id, folder FROM folder_grants WHERE project_id = ? AND (folder = ? OR folder LIKE ? ESCAPE '\')`, projectID, from, likePrefix(from+"/"))
	if err != nil {
		return err
	}
	type move struct{ id, folder string }
	var moves []move
	for rows.Next() {
		var m move
		if err := rows.Scan(&m.id, &m.folder); err != nil {
			rows.Close()
			return err
		}
		moves = append(moves, m)
	}
	rows.Close()
	for _, m := range moves {
		if _, err := d.Exec(ctx, `UPDATE folder_grants SET folder = ? WHERE id = ?`, to+strings.TrimPrefix(m.folder, from), m.id); err != nil {
			return err
		}
	}
	return nil
}

// FolderRules are the folder rules of a project that apply to one user:
// folder -> role. At a folder, the user's own rule wins over the strongest
// rule of their groups, which wins over the rule for everyone (left out
// with everyone false: people outside the project are not "everyone").
func (d *DB) FolderRules(ctx context.Context, projectID, userID string, everyone bool) (map[string]string, error) {
	rows, err := d.Query(ctx, `SELECT folder, COALESCE(user_id, ''), COALESCE(group_id, ''), role FROM folder_grants
		WHERE project_id = ? AND (user_id = ? OR group_id IN (SELECT group_id FROM group_members WHERE user_id = ?) OR (user_id IS NULL AND group_id IS NULL))`,
		projectID, userID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type level struct{ user, group, everyone string }
	by := map[string]*level{}
	strength := map[string]int{"none": 0, RoleReader: 1, RoleEditor: 2}
	for rows.Next() {
		var folder, uid, gid, role string
		if err := rows.Scan(&folder, &uid, &gid, &role); err != nil {
			return nil, err
		}
		l := by[folder]
		if l == nil {
			l = &level{}
			by[folder] = l
		}
		switch {
		case uid != "":
			l.user = role
		case gid != "":
			if l.group == "" || strength[role] > strength[l.group] {
				l.group = role
			}
		default:
			if everyone {
				l.everyone = role
			}
		}
	}
	out := map[string]string{}
	for f, l := range by {
		switch {
		case l.user != "":
			out[f] = l.user
		case l.group != "":
			out[f] = l.group
		case l.everyone != "":
			out[f] = l.everyone
		}
	}
	return out, rows.Err()
}

// ClosedFolders are the folders of a project closed for everyone (folder ->
// true for "none", false for an opening rule below a closed one).
func (d *DB) ClosedFolders(ctx context.Context, projectID string) (map[string]bool, error) {
	rows, err := d.Query(ctx, `SELECT folder, role FROM folder_grants WHERE project_id = ? AND user_id IS NULL AND group_id IS NULL`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var f, role string
		if err := rows.Scan(&f, &role); err != nil {
			return nil, err
		}
		out[f] = role == "none"
	}
	return out, rows.Err()
}

// DocCategories maps the documents of a project to their folder.
func (d *DB) DocCategories(ctx context.Context, projectID string) (map[string]string, error) {
	rows, err := d.Query(ctx, `SELECT id, category FROM documents WHERE project_id = ? AND deleted_at IS NULL`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var id, c string
		if err := rows.Scan(&id, &c); err != nil {
			return nil, err
		}
		out[id] = c
	}
	return out, rows.Err()
}
