# Tenant membership resolution

## Branch

`feat/tenant-membership-resolution`

## Goal

Connect authenticated user identity to tenant-scoped database work by
verifying an active membership under PostgreSQL row-level security. Membership
verification and the protected operation must share one transaction, one
database client, and one transaction-local tenant context.

This branch establishes tenant access eligibility. It deliberately does not
decide which tenant a request selects or which actions a membership role may
perform.

## Commit history

| Commit | Purpose |
| --- | --- |
| `feat(backend): add tenant membership repository` | Query one active user membership through a transaction-bound PostgreSQL client |
| `test(backend): verify tenant membership repository` | Prove membership status and cross-tenant behavior under real RLS |
| `feat(backend): add tenant membership resolution service` | Verify membership and run tenant work atomically with a safe denial error |
| `test(backend): verify tenant membership resolution` | Verify service delegation, denial, result handling, and failure propagation |
| `feat(backend): compose tenant membership resolution` | Connect the repository and service to the tenant transaction helper |
| `test(backend): verify composed tenant membership resolution` | Prove the complete RLS, membership, operation, commit, and rollback path |
| `docs: explain tenant membership resolution` | Document the design, evidence, boundaries, and lessons learned |

Commit subjects are used instead of hashes because hashes may change when
commits are amended or rebased.

## Resulting structure

```text
finmark/
├── backend/
│   ├── src/
│   │   ├── errors/
│   │   │   └── api-error.ts
│   │   └── tenants/
│   │       ├── tenant-membership-module.ts
│   │       ├── tenant-membership-repository.ts
│   │       └── tenant-membership-service.ts
│   └── tests/
│       ├── tenant-membership-module.integration.ts
│       ├── tenant-membership-repository.integration.ts
│       └── tenant-membership-service.test.ts
└── docs/
    └── implementation/
        ├── README.md
        └── 11-tenant-membership-resolution.md
```

## Security flow

```mermaid
flowchart TD
    A["Authenticated user ID"] --> C["Selected tenant ID"]
    C --> D["Begin PostgreSQL transaction"]
    D --> E["Set transaction-local tenant context"]
    E --> F["RLS restricts visible rows"]
    F --> G{"Active membership exists?"}
    G -->|No| H["403 TENANT_ACCESS_DENIED"]
    G -->|Yes| I["Pass verified membership and same client"]
    I --> J["Execute tenant-scoped operation"]
    J -->|Success| K["Commit"]
    J -->|Failure| L["Roll back"]
```

The selected tenant ID is not trusted as proof of access. It is used to
establish the RLS context, after which the authenticated user must still have
an active membership in that tenant.

## RLS-driven design decision

The existing policies hide `app.tenants` and
`app.tenant_memberships` unless `app.current_tenant_id` is set. A query that
tries to list every membership for a user without tenant context therefore
returns no rows.

Weakening RLS or adding a privileged bypass merely to list memberships would
expand the security boundary. This implementation instead verifies one
candidate tenant:

```text
user ID + candidate tenant ID
→ tenant context
→ RLS-filtered active membership query
```

This is fail-closed behavior. An absent tenant, unrelated user, invited
membership, suspended membership, missing context, or mismatched tenant
context all produce no active membership.

## Membership model

The repository returns only the information required by later tenant and role
decisions:

```ts
export type ActiveTenantMembership = {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  userId: string;
  role: "owner" | "admin" | "member" | "viewer";
};
```

The record confirms:

- Which authenticated user was verified.
- Which tenant is active.
- Safe tenant display metadata.
- The role available to later authorization logic.

Returning a role does not itself authorize an action. Authorization remains a
separate policy layer.

## Transaction-bound repository

`findActiveMembership` accepts a `PoolClient` rather than querying through the
global pool:

```ts
findActiveMembership(
  client,
  {
    tenantId,
    userId,
  },
);
```

Its parameterized SQL joins memberships to tenants and requires:

```text
matching tenant ID
matching user ID
status = active
```

Requiring a client makes the tenant transaction visible in the repository
interface. It prevents accidental lookup outside the connection that owns the
transaction-local RLS setting.

## Atomic membership service

`runWithActiveMembership` combines verification with tenant work:

```ts
service.runWithActiveMembership(
  {
    tenantId,
    userId,
  },
  async ({ client, membership }) => {
    // Perform tenant-scoped work with the same client.
  },
);
```

The service:

1. Starts the supplied tenant transaction.
2. Resolves the active membership using its client.
3. Denies access when no membership is visible.
4. Passes the verified membership and same client to the operation.
5. Returns the operation result.
6. Lets the transaction helper commit success or roll back failure.

Verification and work cannot be separated by connection release or a second
transaction. This avoids a time-of-check/time-of-use gap and ensures RLS
remains active for the complete protected operation.

## Safe tenant denial

The API error catalog now contains:

```text
TENANT_ACCESS_DENIED
```

The error uses:

```text
403 Forbidden
Tenant access is not permitted.
```

The same response covers an unknown tenant, missing membership, inactive
membership, and cross-tenant attempt. The contract does not reveal whether a
tenant exists or which membership state caused the denial.

Operational failures are not converted into access denials. PostgreSQL,
transaction, repository, and protected-operation failures propagate to the
existing centralized error handling path.

## Production composition

`createTenantMembershipModule` connects:

```text
tenant membership repository
        ↓
tenant membership service
        ↓
withTenantTransaction
        ↓
PostgreSQL pool and RLS
```

Production uses the shared database pool by default. Integration tests inject
a dedicated pool while exercising the same composition.

The module is not mounted as HTTP middleware yet. Request-level tenant
selection requires an explicit transport contract and remains the next
increment.

## Automated verification

### Repository integration tests

Six live PostgreSQL tests verify:

1. A matching active membership resolves with tenant metadata and role.
2. A user without membership receives no result.
3. An invited membership is not active.
4. A suspended membership is not active.
5. Tenant B remains invisible while tenant A context is active.
6. Missing tenant context returns no membership.

The tests run through the restricted `finmark_test_runtime` role with
`NOBYPASSRLS`, preventing privileged test credentials from creating false
security evidence.

### Service unit tests

Five controlled tests verify:

1. Verified membership and transaction client reach tenant work.
2. Missing membership produces `TENANT_ACCESS_DENIED`.
3. Repository failures propagate and prevent tenant work.
4. Transaction failures prevent both lookup and tenant work.
5. Protected-operation failures propagate for rollback.

### Composed integration tests

Four live PostgreSQL tests verify:

1. The production composition resolves membership and exposes only the active
   tenant.
2. An unrelated user cannot execute tenant work.
3. A valid tenant A member cannot access tenant B.
4. A database change made by failing tenant work is rolled back.

Together, the tests prove both access denial and transactional integrity.

## Validation commands

### Fast backend validation

```bash
npm run validate:backend
```

This performs type checking, linting, 88 unit/component tests, and the
production build.

### PostgreSQL integration validation

```bash
npm run test:integration --workspace=@finmark/backend
```

This runs 32 live PostgreSQL integration tests across authentication, sessions,
tenant isolation, and membership resolution.

### Complete backend validation

```bash
npm run validate:backend:full
```

This combines fast validation, test-database migrations, and all integration
suites.

PostgreSQL must be running:

```bash
docker compose up -d --wait postgres
```

### Change-quality checks

```bash
git diff --check
git status --short
```

`git diff --check` should print nothing. After the final commit,
`git status --short` should also print nothing.

## Local verification results

- All 88 backend unit/component tests passed.
- All 32 PostgreSQL integration tests passed.
- All six membership-repository integration tests passed.
- All five membership-service unit tests passed.
- All four composed membership integration tests passed.
- Backend type checking passed.
- Backend linting passed.
- The backend production build passed.
- Test-database migrations were current.
- Restricted-role RLS behavior passed.
- Cross-tenant access was denied.
- Failed tenant work rolled back.
- No whitespace errors were found.
- The implementation commits left a clean working tree.

## Challenge encountered

The initial roadmap language suggested resolving all active memberships for an
authenticated user. Forced RLS made that impossible without either tenant
context or a privileged bypass.

The implementation preserved the database boundary instead of weakening it:
the application verifies one requested tenant under that tenant’s RLS context.
This turns tenant selection into an explicit future request contract and keeps
ordinary application access unprivileged.

During local integration verification, every suite initially failed with
`ECONNREFUSED` because PostgreSQL was stopped. Starting only the required
Compose service restored the environment:

```bash
docker compose up -d --wait postgres
```

The tests then passed without code changes, distinguishing an infrastructure
failure from an implementation defect.

## Security boundaries and limitations

- No HTTP request currently supplies or selects a tenant.
- No middleware combines request authentication with membership resolution.
- A verified membership does not yet authorize any role-specific action.
- Owner, admin, member, and viewer policies are not implemented.
- No tenant-owned business resource exists yet beyond the foundation tables.
- The local and test restricted role is not production role provisioning.
- Tenant enumeration remains intentionally unavailable through ordinary RLS
  connections.
- Redis-backed rate limiting and audit events remain future work.
- Privileged support access is intentionally absent.

## Next increments

1. Define a validated request contract for selecting one tenant.
2. Combine authenticated user identity with the selected tenant ID.
3. Attach safe verified tenant membership metadata to the request where useful.
4. Add reusable middleware for tenant-protected endpoints.
5. Define owner, admin, member, and viewer permission policies.
6. Add resource-level authorization without revealing cross-tenant existence.
7. Add the first tenant-owned business repository through the verified
   transaction boundary.
8. Add safe authorization-denial logs and audit events.

## Lessons learned

- A client-provided tenant ID is context, not proof of authorization.
- RLS constraints should influence application interfaces rather than be
  bypassed for convenience.
- Membership status and membership role answer different security questions.
- Verification and protected work should share one transaction.
- Passing a transaction-bound client makes database context explicit.
- Generic denial responses reduce tenant-enumeration risk.
- Operational failures must remain distinguishable from access denial.
- Unit tests verify orchestration; restricted-role integration tests verify
  actual database enforcement.
- Rollback evidence is as important as successful access evidence.
- Authentication, tenant selection, membership verification, and role
  authorization are separate boundaries that should be implemented
  incrementally.
