-- +goose Up
-- Runs of external coding agents (ADR-0104, option A+B 1): runs come from
-- Phoedox's own agent loop or from an external tool, belong to a hand-off,
-- a card or an entry, and carry a transcript (run_events) that streams live
-- and can be replayed.
ALTER TABLE runs ALTER COLUMN handoff_id DROP NOT NULL;
ALTER TABLE runs ADD COLUMN source TEXT NOT NULL DEFAULT 'phoedox' CHECK (source IN ('phoedox', 'external'));
ALTER TABLE runs ADD COLUMN task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL;
ALTER TABLE runs ADD COLUMN entity_id TEXT REFERENCES entities(id) ON DELETE SET NULL;
ALTER TABLE runs ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE runs ADD COLUMN tool TEXT NOT NULL DEFAULT '';
ALTER TABLE runs ADD COLUMN results TEXT NOT NULL DEFAULT '[]';
ALTER TABLE runs ADD COLUMN stop_requested_at TIMESTAMPTZ;
ALTER TABLE runs ADD COLUMN transcript_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN updated_at TIMESTAMPTZ;
CREATE INDEX runs_task ON runs (task_id);
CREATE INDEX runs_entity ON runs (entity_id);

CREATE TABLE run_events (
  id         BIGSERIAL PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT '',
  name       TEXT NOT NULL DEFAULT '',
  text       TEXT NOT NULL DEFAULT '',
  data       TEXT NOT NULL DEFAULT '',
  size       INTEGER NOT NULL DEFAULT 0,
  at         TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX run_events_run ON run_events (run_id, id);
CREATE INDEX run_events_project ON run_events (project_id, created_at);

ALTER TABLE run_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON run_events USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

-- +goose Down
DROP TABLE run_events;
DROP INDEX runs_entity;
DROP INDEX runs_task;
ALTER TABLE runs DROP COLUMN updated_at;
ALTER TABLE runs DROP COLUMN transcript_bytes;
ALTER TABLE runs DROP COLUMN stop_requested_at;
ALTER TABLE runs DROP COLUMN results;
ALTER TABLE runs DROP COLUMN tool;
ALTER TABLE runs DROP COLUMN title;
ALTER TABLE runs DROP COLUMN entity_id;
ALTER TABLE runs DROP COLUMN task_id;
ALTER TABLE runs DROP COLUMN source;
DELETE FROM runs WHERE handoff_id IS NULL;
ALTER TABLE runs ALTER COLUMN handoff_id SET NOT NULL;
