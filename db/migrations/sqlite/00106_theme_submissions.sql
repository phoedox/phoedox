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
  decided_at TEXT,
  copy_id    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX theme_submissions_status ON theme_submissions(tenant_id, status);
CREATE INDEX theme_submissions_theme ON theme_submissions(theme_id);

-- +goose Down
DROP TABLE theme_submissions;
