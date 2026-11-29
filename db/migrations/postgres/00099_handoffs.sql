-- +goose Up
-- Hand-off to Git (ADR-0094): Phoedox writes an implementation package to a
-- branch of a connected repository and opens an issue for the coding agent
-- of the customer's CI; the pull request that follows is linked back.
CREATE TABLE handoff_settings (
  project_id  TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  mode        TEXT NOT NULL DEFAULT 'ci' CHECK (mode IN ('ci', 'phoedox', 'both')),
  repo_id     TEXT REFERENCES code_repos(id) ON DELETE SET NULL,
  base        TEXT NOT NULL DEFAULT '',
  labels      TEXT NOT NULL DEFAULT '',
  assignees   TEXT NOT NULL DEFAULT '',
  mention     TEXT NOT NULL DEFAULT '',
  board_id    TEXT REFERENCES documents(id) ON DELETE SET NULL,
  column_id   TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE handoffs (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  entity_id     TEXT REFERENCES entities(id) ON DELETE SET NULL,
  entity_name   TEXT NOT NULL DEFAULT '',
  repo_id       TEXT NOT NULL REFERENCES code_repos(id) ON DELETE CASCADE,
  mode          TEXT NOT NULL DEFAULT 'ci',
  title         TEXT NOT NULL DEFAULT '',
  branch        TEXT NOT NULL DEFAULT '',
  base          TEXT NOT NULL DEFAULT '',
  issue_number  INTEGER NOT NULL DEFAULT 0,
  issue_url     TEXT NOT NULL DEFAULT '',
  task_id       TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  pr_number     INTEGER NOT NULL DEFAULT 0,
  pr_url        TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pr', 'merged', 'closed', 'failed')),
  package_hash  TEXT NOT NULL DEFAULT '',
  error         TEXT NOT NULL DEFAULT '',
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX handoffs_project ON handoffs (project_id, entity_id);
CREATE INDEX handoffs_repo ON handoffs (repo_id, status);

ALTER TABLE handoff_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE handoff_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON handoff_settings USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

ALTER TABLE handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE handoffs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON handoffs USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

-- +goose Down
DROP TABLE handoffs;
DROP TABLE handoff_settings;
