-- +goose Up
-- Custom roles (ADR-0093): a named set of permissions of an organization.
-- Members and groups keep a built-in role (reader/editor/owner, derived
-- from the permissions) so every rank check still works; custom_role adds
-- or removes single permissions on top.
CREATE TABLE roles (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  permissions TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX roles_org ON roles (org_id);
ALTER TABLE project_members ADD COLUMN custom_role TEXT REFERENCES roles(id) ON DELETE SET NULL;
ALTER TABLE project_groups ADD COLUMN custom_role TEXT REFERENCES roles(id) ON DELETE SET NULL;

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON roles USING (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*') WITH CHECK (tenant_id = current_setting('phoedox.tenant', true) OR current_setting('phoedox.tenant', true) = '*');

-- +goose Down
ALTER TABLE project_groups DROP COLUMN custom_role;
ALTER TABLE project_members DROP COLUMN custom_role;
DROP TABLE roles;
