-- Up Migration

CREATE FUNCTION app.current_tenant_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(
    current_setting('app.current_tenant_id', true),
    ''
  )::uuid;
$$;

ALTER TABLE app.tenants
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE app.tenants
  FORCE ROW LEVEL SECURITY;

CREATE POLICY tenants_tenant_isolation
  ON app.tenants
  FOR ALL
  USING (
    id = app.current_tenant_id()
  )
  WITH CHECK (
    id = app.current_tenant_id()
  );

ALTER TABLE app.tenant_memberships
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE app.tenant_memberships
  FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_memberships_tenant_isolation
  ON app.tenant_memberships
  FOR ALL
  USING (
    tenant_id = app.current_tenant_id()
  )
  WITH CHECK (
    tenant_id = app.current_tenant_id()
  );

-- Down Migration

DROP POLICY IF EXISTS tenant_memberships_tenant_isolation
  ON app.tenant_memberships;

ALTER TABLE app.tenant_memberships
  NO FORCE ROW LEVEL SECURITY;

ALTER TABLE app.tenant_memberships
  DISABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenants_tenant_isolation
  ON app.tenants;

ALTER TABLE app.tenants
  NO FORCE ROW LEVEL SECURITY;

ALTER TABLE app.tenants
  DISABLE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app.current_tenant_id();
