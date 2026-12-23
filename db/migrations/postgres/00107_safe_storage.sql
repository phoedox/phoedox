-- +goose Up
-- Safe storage (ADR-0121): secret files of a project or an organization,
-- sealed with the master key. AI clients use them only with an approval
-- that holds for one file, one AI session and a time window.
CREATE TABLE safe_files (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  project_id  TEXT REFERENCES projects(id) ON DELETE CASCADE,
  org_id      TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  owner       TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  mime        TEXT NOT NULL DEFAULT '',
  size        INTEGER NOT NULL DEFAULT 0,
  sha256      TEXT NOT NULL DEFAULT '',
  key_kind    TEXT NOT NULL DEFAULT '',
  public_key  TEXT NOT NULL DEFAULT '',
  data        TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX safe_files_name ON safe_files(tenant_id, owner, name);

CREATE TABLE safe_grants (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  file_id     TEXT NOT NULL REFERENCES safe_files(id) ON DELETE CASCADE,
  owner       TEXT NOT NULL,
  project_id  TEXT NOT NULL DEFAULT '',
  session     TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  scope       TEXT NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending',
  decided_by  TEXT NOT NULL DEFAULT '',
  decided_at  TIMESTAMPTZ,
  expires_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX safe_grants_owner ON safe_grants(tenant_id, owner, status);
CREATE INDEX safe_grants_file ON safe_grants(file_id, session);
ALTER TABLE safe_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE safe_files FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON safe_files USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');
ALTER TABLE safe_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE safe_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON safe_grants USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

-- +goose Down
DROP TABLE safe_grants;
DROP TABLE safe_files;
