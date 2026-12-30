-- +goose Up
-- Defaults for new projects (ADR-0132): JSON set by a person for their
-- personal projects and by an organization's admins for its projects;
-- '' = not set (the built-in defaults apply).
ALTER TABLE user_prefs ADD COLUMN project_defaults TEXT NOT NULL DEFAULT '';
ALTER TABLE organizations ADD COLUMN project_defaults TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE organizations DROP COLUMN project_defaults;
ALTER TABLE user_prefs DROP COLUMN project_defaults;
