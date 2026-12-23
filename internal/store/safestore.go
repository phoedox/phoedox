package store

import (
	"context"
	"database/sql"
	"errors"
)

// Safe storage (ADR-0121): secret files of a project or an organization.
// Data is sealed by the caller (core) with the master key; this package
// never sees the plain content.

// SafeFile is a stored secret file. Data (sealed) never leaves the server
// in JSON.
type SafeFile struct {
	ID          string `json:"id"`
	ProjectID   string `json:"projectId,omitempty"`
	OrgID       string `json:"orgId,omitempty"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Mime        string `json:"mime,omitempty"`
	Size        int    `json:"size"`
	SHA256      string `json:"sha256"`
	// KeyKind is the kind of private key found in the file (ed25519, ecdsa,
	// rsa; "" = not a key Phoedox can use).
	KeyKind string `json:"keyKind,omitempty"`
	// PublicKey is the public half of a key (PEM), safe to show.
	PublicKey string `json:"publicKey,omitempty"`
	Data      string `json:"-"`
	CreatedBy string `json:"createdBy"`
	CreatedAt Time   `json:"createdAt"`
	UpdatedAt Time   `json:"updatedAt"`
}

// Owner is the project or organization the file belongs to.
func (f SafeFile) Owner() string {
	if f.ProjectID != "" {
		return f.ProjectID
	}
	return f.OrgID
}

const safeFileCols = `id, COALESCE(project_id, ''), COALESCE(org_id, ''), name, description, mime, size, sha256, key_kind, public_key, data, created_by, created_at, updated_at`

func scanSafeFile(r interface{ Scan(...any) error }) (SafeFile, error) {
	var f SafeFile
	err := r.Scan(&f.ID, &f.ProjectID, &f.OrgID, &f.Name, &f.Description, &f.Mime, &f.Size, &f.SHA256, &f.KeyKind, &f.PublicKey, &f.Data, &f.CreatedBy, &f.CreatedAt, &f.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return f, ErrNotFound
	}
	return f, err
}

// SaveSafeFile inserts a file or replaces the one with the same name of
// the same owner (keeping its id). It returns the stored file.
func (d *DB) SaveSafeFile(ctx context.Context, f SafeFile) (SafeFile, error) {
	if old, err := d.SafeFileByName(ctx, f.Owner(), f.Name); err == nil {
		f.ID, f.CreatedBy, f.CreatedAt = old.ID, old.CreatedBy, old.CreatedAt
		_, err := d.Exec(ctx, `UPDATE safe_files SET description = ?, mime = ?, size = ?, sha256 = ?, key_kind = ?, public_key = ?, data = ?, updated_at = ? WHERE id = ?`,
			f.Description, f.Mime, f.Size, f.SHA256, f.KeyKind, f.PublicKey, f.Data, f.UpdatedAt, f.ID)
		return f, err
	} else if !errors.Is(err, ErrNotFound) {
		return f, err
	}
	_, err := d.Exec(ctx, `INSERT INTO safe_files (id, tenant_id, project_id, org_id, owner, name, description, mime, size, sha256, key_kind, public_key, data, created_by, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		f.ID, TenantOf(ctx), nullable(f.ProjectID), nullable(f.OrgID), f.Owner(), f.Name, f.Description, f.Mime, f.Size, f.SHA256, f.KeyKind, f.PublicKey, f.Data, f.CreatedBy, f.CreatedAt, f.UpdatedAt)
	return f, err
}

// SafeFile reads a file by id.
func (d *DB) SafeFile(ctx context.Context, id string) (SafeFile, error) {
	return scanSafeFile(d.QueryRow(ctx, `SELECT `+safeFileCols+` FROM safe_files WHERE id = ?`, id))
}

// SafeFileByName reads a file of an owner by name.
func (d *DB) SafeFileByName(ctx context.Context, owner, name string) (SafeFile, error) {
	return scanSafeFile(d.QueryRow(ctx, `SELECT `+safeFileCols+` FROM safe_files WHERE tenant_id = ? AND owner = ? AND name = ?`, TenantOf(ctx), owner, name))
}

// SafeFiles lists the files of one or more owners, by name.
func (d *DB) SafeFiles(ctx context.Context, owners ...string) ([]SafeFile, error) {
	out := []SafeFile{}
	for _, o := range owners {
		if o == "" {
			continue
		}
		rows, err := d.Query(ctx, `SELECT `+safeFileCols+` FROM safe_files WHERE tenant_id = ? AND owner = ? ORDER BY name`, TenantOf(ctx), o)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			f, err := scanSafeFile(rows)
			if err != nil {
				rows.Close()
				return nil, err
			}
			out = append(out, f)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

// DeleteSafeFile removes a file (its grants go with it).
func (d *DB) DeleteSafeFile(ctx context.Context, id string) error {
	return affected(d.Exec(ctx, `DELETE FROM safe_files WHERE id = ?`, id))
}

// SafeGrant is an AI session's request to use or read a file, and the
// approval once given.
type SafeGrant struct {
	ID        string `json:"id"`
	FileID    string `json:"fileId"`
	Owner     string `json:"-"`
	ProjectID string `json:"projectId,omitempty"` // the project the AI worked in
	Session   string `json:"session"`
	UserID    string `json:"userId"`
	Scope     string `json:"scope"` // use | read
	Reason    string `json:"reason,omitempty"`
	Status    string `json:"status"` // pending | approved | denied | revoked
	DecidedBy string `json:"decidedBy,omitempty"`
	DecidedAt *Time  `json:"decidedAt,omitempty"`
	ExpiresAt *Time  `json:"expiresAt,omitempty"`
	CreatedAt Time   `json:"createdAt"`
}

const safeGrantCols = `id, file_id, owner, project_id, session, user_id, scope, reason, status, decided_by, decided_at, expires_at, created_at`

func scanSafeGrant(r interface{ Scan(...any) error }) (SafeGrant, error) {
	var g SafeGrant
	var decided, expires sql.Null[Time]
	err := r.Scan(&g.ID, &g.FileID, &g.Owner, &g.ProjectID, &g.Session, &g.UserID, &g.Scope, &g.Reason, &g.Status, &g.DecidedBy, &decided, &expires, &g.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return g, ErrNotFound
	}
	if decided.Valid {
		g.DecidedAt = &decided.V
	}
	if expires.Valid {
		g.ExpiresAt = &expires.V
	}
	return g, err
}

// SaveSafeGrant inserts or updates a grant.
func (d *DB) SaveSafeGrant(ctx context.Context, g SafeGrant) error {
	var decided, expires any
	if g.DecidedAt != nil {
		decided = *g.DecidedAt
	}
	if g.ExpiresAt != nil {
		expires = *g.ExpiresAt
	}
	_, err := d.Exec(ctx, `INSERT INTO safe_grants (id, tenant_id, file_id, owner, project_id, session, user_id, scope, reason, status, decided_by, decided_at, expires_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET reason = excluded.reason, status = excluded.status, decided_by = excluded.decided_by, decided_at = excluded.decided_at, expires_at = excluded.expires_at`,
		g.ID, TenantOf(ctx), g.FileID, g.Owner, g.ProjectID, g.Session, g.UserID, g.Scope, g.Reason, g.Status, g.DecidedBy, decided, expires, g.CreatedAt)
	return err
}

// SafeGrant reads a grant.
func (d *DB) SafeGrant(ctx context.Context, id string) (SafeGrant, error) {
	return scanSafeGrant(d.QueryRow(ctx, `SELECT `+safeGrantCols+` FROM safe_grants WHERE id = ?`, id))
}

// SafeGrantsOf lists the grants of a file for one AI session, newest first.
func (d *DB) SafeGrantsOf(ctx context.Context, fileID, session string) ([]SafeGrant, error) {
	return d.safeGrants(ctx, `SELECT `+safeGrantCols+` FROM safe_grants WHERE file_id = ? AND session = ? ORDER BY created_at DESC`, fileID, session)
}

// SafeGrantsFor lists the open (pending or approved) grants of owners,
// newest first.
func (d *DB) SafeGrantsFor(ctx context.Context, owners ...string) ([]SafeGrant, error) {
	out := []SafeGrant{}
	for _, o := range owners {
		if o == "" {
			continue
		}
		gs, err := d.safeGrants(ctx, `SELECT `+safeGrantCols+` FROM safe_grants WHERE tenant_id = ? AND owner = ? AND status IN ('pending', 'approved') ORDER BY created_at DESC`, TenantOf(ctx), o)
		if err != nil {
			return nil, err
		}
		out = append(out, gs...)
	}
	return out, nil
}

func (d *DB) safeGrants(ctx context.Context, q string, args ...any) ([]SafeGrant, error) {
	rows, err := d.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SafeGrant{}
	for rows.Next() {
		g, err := scanSafeGrant(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}
