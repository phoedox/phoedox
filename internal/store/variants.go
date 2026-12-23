package store

import "context"

// SetDocumentParent moves a document under a page (parentID, "" = none) and
// into a folder without a new version: variants of an app or whiteboard live
// under their group, a chosen variant becomes a page of its own (ADR-0122).
func (d *DB) SetDocumentParent(ctx context.Context, id, parentID, category string, position int) error {
	res, err := d.Exec(ctx, `UPDATE documents SET parent_id = ?, category = ?, position = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
		nullable(parentID), category, position, Now(), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}
