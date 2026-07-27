-- Up Migration

CREATE TYPE app.user_account_status AS ENUM (
  'active',
  'suspended'
);

CREATE TABLE app.user_authentication (
  user_id uuid PRIMARY KEY,
  password_hash text NOT NULL,
  status app.user_account_status NOT NULL DEFAULT 'active',
  failed_login_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  password_changed_at timestamptz NOT NULL DEFAULT NOW(),
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW(),

  CONSTRAINT user_authentication_user_foreign_key
    FOREIGN KEY (user_id)
    REFERENCES app.users (id)
    ON DELETE CASCADE,

  CONSTRAINT user_authentication_password_hash_not_blank
    CHECK (length(btrim(password_hash)) > 0),

  CONSTRAINT user_authentication_failed_login_attempts_valid
    CHECK (failed_login_attempts >= 0),

  CONSTRAINT user_authentication_lock_consistent
    CHECK (
      locked_until IS NULL
      OR locked_until >= updated_at
    )
);

CREATE TABLE app.user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT NOW(),
  created_at timestamptz NOT NULL DEFAULT NOW(),

  CONSTRAINT user_sessions_authentication_foreign_key
    FOREIGN KEY (user_id)
    REFERENCES app.user_authentication (user_id)
    ON DELETE CASCADE,

  CONSTRAINT user_sessions_token_hash_format
    CHECK (token_hash ~ '^[0-9a-f]{64}$'),

  CONSTRAINT user_sessions_token_hash_unique
    UNIQUE (token_hash),

  CONSTRAINT user_sessions_expiry_valid
    CHECK (expires_at > created_at),

  CONSTRAINT user_sessions_revocation_valid
    CHECK (
      revoked_at IS NULL
      OR revoked_at >= created_at
    ),

  CONSTRAINT user_sessions_last_seen_valid
    CHECK (last_seen_at >= created_at)
);

CREATE INDEX user_sessions_active_user_index
  ON app.user_sessions (user_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE INDEX user_sessions_expiry_index
  ON app.user_sessions (expires_at);

-- Down Migration

DROP TABLE IF EXISTS app.user_sessions;
DROP TABLE IF EXISTS app.user_authentication;
DROP TYPE IF EXISTS app.user_account_status;
