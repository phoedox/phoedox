-- +goose Up
-- Runs of external coding agents (ADR-0104, option A+B 1): runs come from
-- Phoedox's own agent loop or from an external tool, belong to a hand-off,
-- a card or an entry, and carry a transcript (run_events) that streams live
-- and can be replayed. SQLite cannot drop NOT NULL, so runs is rebuilt.
CREATE TABLE runs_new (
  id                TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL REFERENCES tenants(id),
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  handoff_id        TEXT REFERENCES handoffs(id) ON DELETE CASCADE,
  runner_id         TEXT REFERENCES runners(id) ON DELETE SET NULL,
  status            TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  model             TEXT NOT NULL DEFAULT '',
  steps             INTEGER NOT NULL DEFAULT 0,
  max_steps         INTEGER NOT NULL DEFAULT 0,
  budget_micros     BIGINT NOT NULL DEFAULT 0,
  cost_micros       BIGINT NOT NULL DEFAULT 0,
  summary           TEXT NOT NULL DEFAULT '',
  log               TEXT NOT NULL DEFAULT '[]',
  error             TEXT NOT NULL DEFAULT '',
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  started_at        TEXT,
  finished_at       TEXT,
  source            TEXT NOT NULL DEFAULT 'phoedox' CHECK (source IN ('phoedox', 'external')),
  task_id           TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  entity_id         TEXT REFERENCES entities(id) ON DELETE SET NULL,
  title             TEXT NOT NULL DEFAULT '',
  tool              TEXT NOT NULL DEFAULT '',
  results           TEXT NOT NULL DEFAULT '[]',
  stop_requested_at TEXT,
  transcript_bytes  BIGINT NOT NULL DEFAULT 0,
  updated_at        TEXT
);
INSERT INTO runs_new (id, tenant_id, project_id, handoff_id, runner_id, status, model, steps, max_steps, budget_micros, cost_micros,
  summary, log, error, created_by, created_at, started_at, finished_at)
  SELECT id, tenant_id, project_id, handoff_id, runner_id, status, model, steps, max_steps, budget_micros, cost_micros,
  summary, log, error, created_by, created_at, started_at, finished_at FROM runs;
DROP TABLE runs;
ALTER TABLE runs_new RENAME TO runs;
CREATE INDEX runs_handoff ON runs (handoff_id);
CREATE INDEX runs_project ON runs (project_id, created_at);
CREATE INDEX runs_task ON runs (task_id);
CREATE INDEX runs_entity ON runs (entity_id);

CREATE TABLE run_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT '',
  name       TEXT NOT NULL DEFAULT '',
  text       TEXT NOT NULL DEFAULT '',
  data       TEXT NOT NULL DEFAULT '',
  size       INTEGER NOT NULL DEFAULT 0,
  at         TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX run_events_run ON run_events (run_id, id);
CREATE INDEX run_events_project ON run_events (project_id, created_at);

-- +goose Down
DROP TABLE run_events;
DELETE FROM runs WHERE handoff_id IS NULL;
CREATE TABLE runs_old (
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
  created_at    TEXT NOT NULL,
  started_at    TEXT,
  finished_at   TEXT
);
INSERT INTO runs_old SELECT id, tenant_id, project_id, handoff_id, runner_id, status, model, steps, max_steps, budget_micros, cost_micros,
  summary, log, error, created_by, created_at, started_at, finished_at FROM runs;
DROP TABLE runs;
ALTER TABLE runs_old RENAME TO runs;
CREATE INDEX runs_handoff ON runs (handoff_id);
CREATE INDEX runs_project ON runs (project_id, created_at);
