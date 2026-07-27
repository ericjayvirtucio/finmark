-- Up Migration

CREATE TABLE app.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),

  CONSTRAINT tenants_slug_not_blank
    CHECK (length(btrim(slug)) > 0),

  CONSTRAINT tenants_slug_normalized
    CHECK (slug = lower(btrim(slug))),

  CONSTRAINT tenants_slug_format
    CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),

  CONSTRAINT tenants_name_not_blank
    CHECK (length(btrim(name)) > 0),

  CONSTRAINT tenants_slug_unique
    UNIQUE (slug)
);

CREATE TABLE app.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),

  CONSTRAINT users_email_not_blank
    CHECK (length(btrim(email)) > 0),

  CONSTRAINT users_email_normalized
    CHECK (email = lower(btrim(email))),

  CONSTRAINT users_display_name_not_blank
    CHECK (length(btrim(display_name)) > 0)
);

CREATE UNIQUE INDEX users_email_unique
  ON app.users (lower(email));

CREATE TYPE app.tenant_membership_role AS ENUM (
  'owner',
  'admin',
  'member',
  'viewer'
);

CREATE TYPE app.tenant_membership_status AS ENUM (
  'invited',
  'active',
  'suspended'
);

CREATE TABLE app.tenant_memberships (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role app.tenant_membership_role NOT NULL DEFAULT 'member',
  status app.tenant_membership_status NOT NULL DEFAULT 'invited',
  created_at timestamptz NOT NULL DEFAULT NOW(),

  CONSTRAINT tenant_memberships_primary_key
    PRIMARY KEY (tenant_id, user_id),

  CONSTRAINT tenant_memberships_tenant_foreign_key
    FOREIGN KEY (tenant_id)
    REFERENCES app.tenants (id)
    ON DELETE CASCADE,

  CONSTRAINT tenant_memberships_user_foreign_key
    FOREIGN KEY (user_id)
    REFERENCES app.users (id)
    ON DELETE CASCADE
);

CREATE INDEX tenant_memberships_user_id_index
  ON app.tenant_memberships (user_id);

CREATE INDEX tenant_memberships_active_tenant_index
  ON app.tenant_memberships (tenant_id)
  WHERE status = 'active';

-- Down Migration

DROP TABLE IF EXISTS app.tenant_memberships;
DROP TYPE IF EXISTS app.tenant_membership_status;
DROP TYPE IF EXISTS app.tenant_membership_role;
DROP TABLE IF EXISTS app.users;
DROP TABLE IF EXISTS app.tenants;
