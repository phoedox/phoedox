-- +goose Up
-- Phoedox runner (ADR-0094, hand-off through Phoedox): a runner the customer
-- starts connects outbound and executes the file and command tools of a
-- coding agent whose loop runs in Phoedox with the project's AI. Runs keep
-- their steps, cost and result; settings limit budget and steps per run.
CREATE TABLE runners (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  commands    BOOLEAN NOT NULL DEFAULT FALSE,
  version     TEXT NOT NULL DEFAULT '',
  hostname    TEXT NOT NULL DEFAULT '',
  last_seen   TIMESTAMPTZ,
  created_by  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX runners_project ON runners (project_id);

CREATE TABLE runs (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL REFERENCES tenants(id),
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  handoff_id    TEXT NOT NULL REFERENCES handoffs(id) ON DELETE CASCADE,
  runner_id     TEXT REFERENCES runners(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  model         TEXT NOT NULL DEFAULT '',
  steps         INTEGER NOT NULL DEFAULT 0,
  max_steps     INTEGER NOT NULL DEFAULT 0,
  budget_micros BIGINT NOT NULL DEFAULT 0,
  cost_micros   BIGINT NOT NULL DEFAULT 0,
  summary       TEXT NOT NULL DEFAULT '',
  log           TEXT NOT NULL DEFAULT '[]',
  error         TEXT NOT NULL DEFAULT '',
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL,
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ
);
CREATE INDEX runs_handoff ON runs (handoff_id);
CREATE INDEX runs_project ON runs (project_id, created_at);

ALTER TABLE handoff_settings ADD COLUMN run_budget_cents INTEGER NOT NULL DEFAULT 500;
ALTER TABLE handoff_settings ADD COLUMN run_max_steps INTEGER NOT NULL DEFAULT 60;

ALTER TABLE runners ENABLE ROW LEVEL SECURITY;
ALTER TABLE runners FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON runners USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

ALTER TABLE runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON runs USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

-- +goose Down
ALTER TABLE handoff_settings DROP COLUMN run_max_steps;
ALTER TABLE handoff_settings DROP COLUMN run_budget_cents;
DROP TABLE runs;
DROP TABLE runners;
