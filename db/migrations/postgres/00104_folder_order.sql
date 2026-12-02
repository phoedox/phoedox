-- +goose Up
-- Position of folders among the pages of their parent folder, so the
-- sidebar can mix folders and pages in one order: folder path -> position.
ALTER TABLE projects ADD COLUMN folder_order TEXT NOT NULL DEFAULT '{}';

-- +goose Down
ALTER TABLE projects DROP COLUMN folder_order;
