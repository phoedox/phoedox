-- +goose Up
-- Public projects (ADR-0100): private (members only), org (all members of
-- the project's organization read) or public (everyone reads, as visitors).
-- Organization admins can cap public to org.
ALTER TABLE projects ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
ALTER TABLE organizations ADD COLUMN max_visibility TEXT NOT NULL DEFAULT 'public';

-- +goose Down
ALTER TABLE organizations DROP COLUMN max_visibility;
ALTER TABLE projects DROP COLUMN visibility;
