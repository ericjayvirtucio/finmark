# Tenant isolation foundation

## Branch

`feat/tenant-isolation-foundation`

## Goal

Establish tenant identity, membership, transaction context, PostgreSQL
row-level security, and automated isolation evidence before implementing
tenant-owned business workflows.

## Commit history

| Commit | Purpose |
| --- | --- |
| `feat(backend): add tenant identity schema` | Add tenants, users, memberships, roles, statuses, constraints, and indexes |
| `feat(backend): add tenant transaction context` | Run tenant-scoped database work in a transaction with transaction-local context |
| `test(backend): verify tenant transaction context` | Verify commit, rollback, validation, cleanup, and failed-rollback behavior |
| `feat(backend): enforce tenant row isolation` | Enable and force PostgreSQL row-level security for tenant-owned tables |
| `test(backend): verify PostgreSQL tenant isolation` | Prove isolation through live PostgreSQL integration tests |
| `ci: validate PostgreSQL tenant isolation` | Run migrations and isolation tests against PostgreSQL in GitHub Actions |
| `docs: explain tenant isolation foundation` | Document the implementation, evidence, limitations, and lessons learned |

Commit subjects are used instead of hashes because hashes may change when
commits are amended or rebased.

## Resulting structure

```text
finmark/
├── .github/
│   └── workflows/
│       └── validate.yml
├── backend/
│   ├── migrations/
│   │   ├── 1785124985957_add-tenant-identity-schema.sql
│   │   └── 1785137260668_add-tenant-row-level-security.sql
│   ├── src/
│   │   └── database/
│   │       └── tenant-context.ts
│   ├── tests/
│   │   ├── tenant-context.test.ts
│   │   └── tenant-isolation.integration.ts
│   ├── .env.example
│   ├── package.json
│   └── vitest.integration.config.ts
└── package.json
```

## Isolation model

```mermaid
flowchart TD
    request["Authenticated request<br/>(future milestone)"] --> membership["Resolve verified tenant membership"]
    membership --> transaction["Begin PostgreSQL transaction"]
    transaction --> context["Set transaction-local<br/>app.current_tenant_id"]
    context --> query["Execute repository queries"]
    query --> rls["PostgreSQL row-level security"]
    rls --> allowed["Matching tenant rows"]
    rls -. deny or hide .-> denied["Missing or different tenant rows"]
    allowed --> finish["Commit or roll back"]
    denied --> finish
    finish --> release["Release clean pooled connection"]
```

The application supplies a verified tenant identifier to a transaction
boundary. PostgreSQL then applies the same identifier to every protected query
inside that transaction.

Authentication and membership resolution are intentionally deferred. This
increment creates the database enforcement boundary they will use.

## Tenant identity schema

### Tenants

`app.tenants` represents a FinMark client organization:

```sql
CREATE TABLE app.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW()
);
```

The migration also enforces:

- Nonblank slugs and names.
- Lowercase, trimmed slugs.
- URL-friendly slug characters.
- Unique tenant slugs.

UUID keys prevent sequential identifiers from becoming an accidental
information channel and are suitable for distributed identifier creation.

### Users

`app.users` represents a global identity. A user is not duplicated for every
tenant:

```sql
CREATE TABLE app.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW()
);
```

Emails must be lowercase and trimmed. A case-insensitive unique index prevents
two identities from using case variants of the same address.

Credentials are not stored yet. Password hashing, sessions, rate limiting, and
other authentication controls belong to the authentication increment.

### Tenant memberships

`app.tenant_memberships` connects global users to tenants:

```sql
CREATE TABLE app.tenant_memberships (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role app.tenant_membership_role NOT NULL DEFAULT 'member',
  status app.tenant_membership_status NOT NULL DEFAULT 'invited',
  created_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, user_id)
);
```

Roles are:

```text
owner
admin
member
viewer
```

Membership statuses are:

```text
invited
active
suspended
```

Keeping role and status separate allows, for example, an administrator to be
invited, active, or suspended without changing their assigned authorization
role.

Foreign keys cascade tenant or user deletion to memberships. Indexes support
looking up a user's memberships and active memberships within a tenant.

## Tenant transaction context

Tenant-scoped operations use:

```ts
withTenantTransaction(tenantId, operation)
```

The helper:

1. Validates that the tenant identifier is a UUID.
2. Reserves one client from the PostgreSQL pool.
3. Begins a transaction.
4. Sets `app.current_tenant_id` with a parameterized query.
5. Executes the supplied operation on the same client.
6. Commits success or rolls back failure.
7. Releases the connection.

The tenant value is established with:

```sql
SELECT set_config('app.current_tenant_id', $1, true);
```

The third argument makes the setting transaction-local. Commit or rollback
therefore clears the value before the pooled connection is reused.

If rollback itself fails, the helper releases the client with an error so the
pool discards that connection instead of returning uncertain session state to
future requests.

## Row-level security

The database exposes the transaction context through:

```sql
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
```

A missing setting becomes `NULL`, which cannot match a tenant identifier.

RLS is enabled and forced on `app.tenants` and
`app.tenant_memberships`:

```sql
ALTER TABLE app.tenants
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE app.tenants
  FORCE ROW LEVEL SECURITY;
```

Each table has one policy for all operations:

```sql
CREATE POLICY tenants_tenant_isolation
  ON app.tenants
  FOR ALL
  USING (
    id = app.current_tenant_id()
  )
  WITH CHECK (
    id = app.current_tenant_id()
  );
```

`USING` determines which existing rows can be selected, updated, or deleted.
`WITH CHECK` determines which inserted or changed rows are permitted.

The membership policy applies the same rule to its `tenant_id`.

RLS is defense in depth. It protects against a missing tenant predicate in an
application query, but it does not decide whether a caller is entitled to
select a tenant context. Authentication and verified membership resolution
must make that decision.

## Transaction-context unit tests

Five unit tests use controlled pool and client doubles to verify:

- A successful operation sets context, commits, returns its value, and releases
  the connection.
- An invalid UUID is rejected before a connection is acquired.
- An operation failure rolls back and preserves the original error.
- A failed `BEGIN` does not attempt an invalid rollback.
- A rollback failure causes the connection to be discarded.

These tests are fast and require no live database. They verify application
control flow rather than PostgreSQL policy behavior.

## PostgreSQL integration tests

The integration suite uses a separate `finmark_test` database and a dedicated
Vitest configuration:

```text
backend/vitest.integration.config.ts
backend/tests/tenant-isolation.integration.ts
```

The pool has a maximum size of one so the connection-reuse test deterministically
receives the same physical connection.

Five integration tests prove that PostgreSQL:

1. Hides tenant-owned rows when context is absent.
2. Returns only the active tenant's rows.
3. Rejects an insert whose tenant differs from the active context.
4. Hides another tenant's row from an update.
5. Clears tenant context before the pooled connection is reused.

Random UUIDs and unique slugs isolate repeated runs. Test cleanup removes both
tenants and their global user identities.

## Restricted integration-test role

The PostgreSQL Docker image creates its configured initial user as a
superuser. PostgreSQL superusers always bypass RLS, including forced RLS.

The first integration-test attempt therefore returned every tenant row and
allowed cross-tenant writes. That failure correctly revealed that an isolation
test executed as a superuser cannot provide meaningful evidence.

The corrected suite creates and assumes:

```text
finmark_test_runtime
```

The role is:

- Unable to log in directly.
- Not a superuser.
- Unable to create databases or roles.
- Unable to bypass RLS.
- Limited to required schema and table operations in the isolated test
  database.

The test administrator performs setup and grants. Application queries execute
after `SET ROLE finmark_test_runtime`, so PostgreSQL evaluates the RLS policies
as a restricted runtime identity.

Production application connections must follow the same principle and must
never use a database superuser.

## Validation commands

### Fast backend validation

```bash
npm run validate:backend
```

This performs type checking, linting, 21 unit tests, and the production build.
It does not require Docker.

### Integration validation

```bash
npm run validate:backend:integration
```

This applies pending migrations to `finmark_test` and runs the five live
PostgreSQL isolation tests.

### Complete backend validation

```bash
npm run validate:backend:full
```

This combines fast backend validation with migration and integration
validation.

Keeping fast and infrastructure-dependent commands separate preserves quick
feedback while providing one explicit command for complete evidence.

## Continuous integration

The backend GitHub Actions job now starts PostgreSQL 18.4 as a service
container. Its database and credentials are temporary and exist only for the
job.

The job:

1. Waits for PostgreSQL's health check.
2. Installs locked npm dependencies.
3. Applies migrations to `finmark_test`.
4. Runs normal backend validation.
5. Runs the live tenant-isolation suite.

Migration, application validation, and tenant isolation remain separate
workflow steps so a failure is immediately attributable.

The pull request must show successful `Frontend` and `Backend` hosted checks
before this branch can be merged.

## Local verification results

- Both schema migrations applied successfully.
- Both migrations rolled back and reapplied successfully.
- PostgreSQL reported forced row security on both protected tables.
- All 21 backend unit tests passed.
- All 5 PostgreSQL tenant-isolation integration tests passed.
- Backend type checking passed.
- Backend linting passed.
- The backend production build passed.
- `npm run validate:backend:full` passed.
- No whitespace errors were found.

## Security boundaries and limitations

- Authentication is not implemented yet.
- Tenant membership is not yet resolved from an authenticated request.
- No HTTP route accepts a tenant identifier.
- Global users are not directly protected by tenant RLS; access to user
  information must be mediated through verified membership and repository
  rules.
- The test runtime role is test infrastructure, not a production credential.
- Production database roles and grants still require deployment-specific
  provisioning.
- RLS policies must be added to every future tenant-owned table.
- Privileged support or administrative bypass behavior is intentionally absent.

## Possible refinements

- Provision separate migration-owner and application-runtime roles for local
  and production environments.
- Add default privileges so future tenant tables receive only intended runtime
  grants.
- Add repository interfaces that require tenant transactions.
- Resolve tenant context from authenticated active membership.
- Add authorization tests for owner, admin, member, and viewer roles.
- Add delete-specific cross-tenant tests.
- Add tenant isolation for catalog, inventory, orders, reports, and audit
  records as those modules are introduced.
- Add automated checks that detect tenant-owned tables without RLS.
- Define an explicit privileged operational path with audit records if one is
  later required.

## Lessons learned

- Tenant isolation must be verified at both application and database layers.
- A connection pool requires transaction-local context to prevent leakage.
- Parameterization is required even for session or transaction settings.
- `USING` and `WITH CHECK` protect different parts of an RLS policy.
- Forced RLS does not constrain PostgreSQL superusers.
- Tests executed with excessive privilege can produce false security evidence.
- A restricted runtime role makes RLS integration tests meaningful.
- Unit tests and live database tests answer different questions.
- Fast and infrastructure-dependent validation should have distinct commands.
- Hosted service containers make database guarantees reproducible during PR
  review.
