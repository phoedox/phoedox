-- +goose Up
-- Folder permissions (ADR-0093): rules on a category or folder, inherited
-- by its documents. A rule names a user, a group or nobody (everyone in the
-- project); the role "none" closes the folder for them.
CREATE TABLE folder_grants (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  folder      TEXT NOT NULL,
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  group_id    TEXT REFERENCES groups(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('none', 'reader', 'editor')),
  created_at  TIMESTAMPTZ NOT NULL,
  CHECK (user_id IS NULL OR group_id IS NULL)
);
CREATE INDEX folder_grants_project ON folder_grants (project_id, folder);
CREATE INDEX folder_grants_user ON folder_grants (user_id);

ALTER TABLE folder_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE folder_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON folder_grants USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

-- +goose Down
DROP TABLE folder_grants;
