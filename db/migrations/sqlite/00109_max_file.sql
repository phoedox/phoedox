-- +goose Up
-- Largest file per upload, set per project by its owners (ADR-0130): 0 keeps
-- the instance default (PHOEDOX_MAX_UPLOAD_MB); at most the ceiling the
-- system admin sets.
ALTER TABLE projects ADD COLUMN max_file_mb INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE projects DROP COLUMN max_file_mb;
