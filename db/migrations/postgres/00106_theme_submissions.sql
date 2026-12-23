-- +goose Up
-- Suggested platform themes: people offer a personal theme to the system
-- admins, who accept it (a copy becomes an instance theme) or decline it.
CREATE TABLE theme_submissions (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  theme_id   TEXT NOT NULL REFERENCES themes(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT NOT NULL DEFAULT '',
  decided_at TIMESTAMPTZ,
  copy_id    TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX theme_submissions_status ON theme_submissions(tenant_id, status);
CREATE INDEX theme_submissions_theme ON theme_submissions(theme_id);
ALTER TABLE theme_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE theme_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON theme_submissions USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

-- +goose Down
DROP TABLE theme_submissions;
