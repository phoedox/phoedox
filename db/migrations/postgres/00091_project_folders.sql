-- +goose Up
-- Folders people created without pages yet: a JSON array of folder paths
-- ("Architecture/Backend"). Folders with pages come from the pages'
-- categories; this list only keeps the empty ones visible.
ALTER TABLE projects ADD COLUMN folders TEXT NOT NULL DEFAULT '[]';

-- +goose Down
ALTER TABLE projects DROP COLUMN folders;
