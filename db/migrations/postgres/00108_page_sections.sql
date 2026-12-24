-- +goose Up
-- Comments and attachments can be switched off (ADR-0126): per project as
-- the default for its pages, and per page ('' follows the project, 'on', 'off').
ALTER TABLE projects ADD COLUMN comments_off BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE projects ADD COLUMN attachments_off BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE page_rules ADD COLUMN comments TEXT NOT NULL DEFAULT '';
ALTER TABLE page_rules ADD COLUMN attachments TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE page_rules DROP COLUMN attachments;
ALTER TABLE page_rules DROP COLUMN comments;
ALTER TABLE projects DROP COLUMN attachments_off;
ALTER TABLE projects DROP COLUMN comments_off;
