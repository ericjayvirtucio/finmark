# Local infrastructure and PostgreSQL foundation

## Branch

`chore/local-infrastructure-foundation`

## Goal

Establish reproducible local PostgreSQL, Redis, and RabbitMQ services; connect the
backend to PostgreSQL through a bounded connection pool; introduce versioned
database migrations; expose database-aware readiness; and provide one-command
frontend and backend validation.

## Commit history

| Commit | Purpose |
| --- | --- |
| `chore: add local infrastructure services` | Add version-pinned PostgreSQL, Redis, and RabbitMQ containers with health checks and persistent storage |
| `feat(backend): add PostgreSQL foundation` | Add database configuration, connection pooling, migration tooling, the initial database migration, and configuration tests |
| `feat(backend): add database readiness and shutdown` | Add database-aware readiness, safe failure responses, tests, and PostgreSQL pool cleanup during shutdown |
| `chore: add workspace validation commands` | Add separate frontend and backend validation commands plus a combined repository check |
| `docs: explain local infrastructure foundation` | Document the implementation, verification, challenges, refinements, and lessons learned |

Commit subjects are used instead of hashes because hashes may change when
commits are amended or rebased.

## Resulting structure

```text
finmark/
├── backend/
│   ├── migrations/
│   │   └── <timestamp>_initialize-database.sql
│   ├── src/
│   │   ├── config/
│   │   │   └── env.ts
│   │   ├── database/
│   │   │   └── pool.ts
│   │   ├── app.ts
│   │   └── server.ts
│   ├── tests/
│   │   ├── env.test.ts
│   │   └── readiness.test.ts
│   ├── .env.example
│   └── package.json
├── .env.example
├── compose.yaml
├── package-lock.json
└── package.json
```

## Infrastructure design

```mermaid
flowchart LR
    developer["Developer workstation"] --> compose["Docker Compose"]

    compose --> postgres[("PostgreSQL 18.4")]
    compose --> redis[("Redis 8.8")]
    compose --> rabbit["RabbitMQ 4.3<br/>management interface"]

    api["FinMark API"] --> pool["Bounded PostgreSQL pool"]
    pool --> postgres

    migration["node-pg-migrate"] --> postgres

    postgres --> postgresVolume["PostgreSQL volume"]
    redis --> redisVolume["Redis volume"]
    rabbit --> rabbitVolume["RabbitMQ volume"]
```

PostgreSQL, Redis, and RabbitMQ run as separate containers because they have
different responsibilities and lifecycles:

- PostgreSQL is the authoritative store for business state.
- Redis will support disposable caching and authentication rate limiting.
- RabbitMQ will support asynchronous jobs and domain events.

Only PostgreSQL is connected to the application in this increment. Redis and
RabbitMQ are available for later platform work without prematurely adding
unused clients to the backend.

## Docker Compose services

The root `compose.yaml` defines version-pinned service images:

```yaml
services:
  postgres:
    image: postgres:18.4

  redis:
    image: redis:8.8.0-alpine

  rabbitmq:
    image: rabbitmq:4.3.4-management-alpine
```

Pinning exact versions makes local behavior reproducible and prevents a
floating image tag from introducing an unreviewed major or patch update.

### Local network exposure

Ports bind to the loopback interface:

```yaml
ports:
  - "127.0.0.1:5432:5432"
```

Redis and RabbitMQ use the same pattern for their ports. This makes the
services reachable from the developer workstation without exposing them on
every network interface.

The RabbitMQ management interface is available locally on port `15672`, while
AMQP clients will use port `5672`.

### Persistent development data

Each stateful dependency owns a named volume:

```yaml
volumes:
  postgres-data:
  redis-data:
  rabbitmq-data:
```

Container recreation therefore does not remove local state unless the
developer explicitly removes the volumes. Redis also enables append-only
persistence so its local restart behavior is more representative.

### Health checks

The services use dependency-specific health commands:

```text
PostgreSQL: pg_isready
Redis:      redis-cli ping
RabbitMQ:   rabbitmq-diagnostics ping
```

A running container is not necessarily ready to accept application traffic.
Health checks make that distinction visible through `docker compose ps` and
provide a foundation for future application-container startup conditions.

### Local credentials

The committed root `.env.example` documents required Compose variables with
placeholder passwords. Developers copy it to an ignored `.env` and select
local-only credentials.

Real credentials are not committed. Production credentials must be generated
securely and supplied by a managed secret system rather than copied from the
local example.

## PostgreSQL configuration

The backend environment schema adds:

```text
DATABASE_URL
DATABASE_POOL_MAX
```

`DATABASE_URL` describes the PostgreSQL connection. `DATABASE_POOL_MAX` is
coerced to an integer and constrained to a range of 1 through 50:

```typescript
DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10)
```

The explicit upper bound protects PostgreSQL from accidental connection
exhaustion. In a horizontally scaled deployment, the total potential
connections are approximately:

```text
API replicas × pool maximum
```

The configured value must therefore be considered together with worker pools,
migration connections, administrative access, and PostgreSQL's connection
limit.

Configuration tests verify:

- Development defaults include the database settings.
- A valid pool-size string is converted to a number.
- An invalid database URL is rejected.
- A pool size above the approved maximum is rejected.

## PostgreSQL connection pool

`backend/src/database/pool.ts` owns the shared `pg` pool:

```typescript
export const databasePool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
});
```

The pool:

- Reuses connections instead of opening one for every query.
- Limits the number of connections owned by one API instance.
- Bounds how long connection acquisition may wait.
- Releases idle connections after a defined period.

The module does not connect during import. PostgreSQL connections are opened
when a query first needs one.

Unexpected errors from idle clients are logged:

```typescript
databasePool.on("error", (error) => {
  logger.error(
    {
      error,
    },
    "Unexpected error from an idle PostgreSQL client",
  );
});
```

The module also exposes focused lifecycle operations:

```typescript
export async function checkDatabaseConnection(): Promise<void> {
  await databasePool.query("SELECT 1");
}

export async function closeDatabasePool(): Promise<void> {
  await databasePool.end();
}
```

These functions keep readiness and shutdown code independent from the pool's
construction details.

## Database migrations

FinMark uses `node-pg-migrate` with SQL migration files. Migration commands load
the ignored backend `.env` and use its `DATABASE_URL`:

```json
{
  "migrate:create": "dotenv -e .env -- node-pg-migrate create --migration-file-language sql",
  "migrate:up": "dotenv -e .env -- node-pg-migrate up",
  "migrate:down": "dotenv -e .env -- node-pg-migrate down"
}
```

The initial migration enables `pgcrypto` and creates an application schema:

```sql
-- Up Migration

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS app;

-- Down Migration

DROP SCHEMA IF EXISTS app;
DROP EXTENSION IF EXISTS pgcrypto;
```

The `app` schema separates FinMark-owned tables from PostgreSQL's default
`public` namespace. Future user, tenant, catalog, order, audit, and outbox
tables will be created inside this schema.

`node-pg-migrate` records applied migrations in `public.pgmigrations`. Running
`migrate:up` again does not reapply a completed migration.

## Liveness and readiness

The backend now exposes two operational endpoints:

| Endpoint | Meaning | PostgreSQL unavailable |
| --- | --- | --- |
| `GET /health` | The API process can receive HTTP requests | Remains `200` |
| `GET /ready` | The instance can reach its required database dependency | Returns `503` |

The distinction allows a load balancer or container platform to avoid
restarting a live process merely because a dependency is temporarily
unavailable, while still removing that instance from request routing.

Successful readiness response:

```json
{
  "status": "ready",
  "service": "finmark-api",
  "dependencies": {
    "database": "ready"
  }
}
```

Unavailable response:

```json
{
  "status": "unavailable",
  "service": "finmark-api",
  "dependencies": {
    "database": "unavailable"
  }
}
```

Internal connection errors are logged but are not returned to the caller. This
prevents credentials, hostnames, or driver details from leaking through the
readiness contract.

### Dependency injection for tests

`createApp` accepts the database-check operation as a dependency:

```typescript
type AppDependencies = {
  checkDatabaseConnection: () => Promise<void>;
};
```

Production uses the real PostgreSQL check. Tests inject resolved or rejected
functions, allowing both response paths to be verified without making the unit
test suite depend on Docker.

The failure test uses a sensitive-looking internal error and verifies that its
value is absent from the response body.

## Graceful shutdown

The existing `SIGINT` and `SIGTERM` handling now closes the PostgreSQL pool
after the HTTP server stops accepting and drains requests:

```text
Shutdown signal
      ↓
Stop and drain HTTP server
      ↓
Close PostgreSQL pool
      ↓
Clear forced-shutdown timer
```

The ten-second forced-shutdown limit remains active until dependency cleanup
finishes. A shutdown failure sets a non-zero process exit code and records a
structured error.

Direct execution of the compiled server confirmed both lifecycle messages:

```text
Graceful shutdown started
HTTP server and PostgreSQL pool stopped
```

Development wrappers such as npm and `tsx watch` may supervise or force-stop
their child process differently. Direct compiled execution was used to verify
the application's own signal handling independently.

## Workspace validation

The root package provides scoped commands:

```text
npm run validate:frontend
npm run validate:backend
npm run validate
```

Each scoped command runs, in order:

1. Type checking
2. Linting
3. Automated tests
4. Production build

The combined command validates the frontend followed by the backend. Separate
commands provide faster feedback during focused development, while the
combined command provides the branch and pull-request gate.

## Commands used

### Infrastructure

```bash
docker compose config
docker compose up -d
docker compose ps
docker compose down --volumes
docker compose stop postgres
docker compose start postgres
```

### Dependencies and migrations

```bash
npm install pg --workspace @finmark/backend
npm install --save-dev node-pg-migrate dotenv-cli --workspace @finmark/backend
npm install --save-dev @types/pg --workspace @finmark/backend
npm run migrate:create --workspace @finmark/backend -- initialize-database
npm run migrate:up --workspace @finmark/backend
npm run migrate:down --workspace @finmark/backend
```

### Database inspection

```bash
docker compose exec postgres \
  psql -U finmark -d finmark -c '\dn'

docker compose exec postgres \
  psql -U finmark -d finmark \
  -c 'SELECT name, run_on FROM pgmigrations ORDER BY run_on;'
```

### Verification

```bash
npm run validate:frontend
npm run validate:backend
npm run validate
curl -i http://localhost:3001/health
curl -i http://localhost:3001/ready
```

## Verification results

- PostgreSQL, Redis, and RabbitMQ started with service-specific health checks.
- PostgreSQL reported healthy and accepted connections for the local `finmark`
  database.
- The initial migration applied successfully.
- The migration rolled back and reapplied successfully.
- The final database contained both `app` and `public` schemas.
- `public.pgmigrations` contained one applied initialization migration.
- Backend type checking passed.
- Backend linting passed.
- All 14 backend tests passed across three test files.
- The backend production build passed.
- Frontend type checking, linting, all 6 tests, and production build passed.
- `/health` returned `200` while PostgreSQL was available and unavailable.
- `/ready` returned `200` while PostgreSQL was available.
- `/ready` returned `503` while PostgreSQL was stopped.
- `/ready` recovered to `200` after PostgreSQL restarted.
- Direct compiled-server execution completed graceful HTTP and database-pool
  shutdown.
- The complete frontend and backend validation command passed.

## Challenges encountered

### Local credential initialization

The containers were initially started with example placeholder passwords.
Because PostgreSQL and RabbitMQ persist initialized credentials in their
volumes, changing environment variables alone did not reinitialize them.

The newly created local volumes were removed before any project data existed,
then the services were initialized again with ignored local credentials.

### Migration scripts outside the npm scripts object

The first package edit placed migration commands at the top level of
`backend/package.json`. The JSON was valid, but npm did not recognize the
commands.

Moving the commands into the `scripts` object made them available through the
workspace runner.

### Missing PostgreSQL declarations

The installed `pg` package did not provide TypeScript declarations through its
package metadata. Adding `@types/pg` supplied the required types for the pool
and event handlers.

### Configuration-test drift

Adding database defaults changed the complete environment object returned by
the parser. The original defaults test initially failed because its expected
object still described the earlier configuration contract.

The expectation was updated, and new field-specific rejection tests were
added. Duplicate versions of two tests were removed during review.

### Frontend dependency installation

The validation command revealed that frontend dependencies declared in the
workspace and lockfile were not installed locally. A root `npm install`
restored the complete workspace dependency tree without changing the declared
dependencies.

### Development-runner shutdown behavior

`tsx watch` reported that it force-killed its child process after `Ctrl+C`, and
the npm start wrapper did not display the application lifecycle messages.
Running the compiled Node entry point directly proved that the API received
`SIGINT`, drained HTTP work, closed the PostgreSQL pool, and exited normally.

## Possible refinements

- Add Redis and RabbitMQ clients when their first application use cases are
  implemented.
- Include Redis and RabbitMQ in readiness only after they become required for
  accepted synchronous traffic.
- Add dedicated integration tests that run migrations against an isolated test
  database.
- Validate that production database configuration cannot use development
  placeholder credentials.
- Add TLS database configuration for deployed environments.
- Calculate production pool limits from replica counts and the managed
  PostgreSQL connection budget.
- Add readiness timeouts so a slow dependency cannot hold health-check
  connections indefinitely.
- Add structured readiness metrics and alerts.
- Test shutdown behavior through an extracted lifecycle abstraction.
- Add Docker Compose application containers and dependency startup conditions
  after backend containerization.
- Remove `--if-present` from mandatory root validation scripts when the
  repository formalizes continuous integration.

## Lessons learned

- A started container and a ready dependency are different states.
- Local credentials belong in ignored files even when services bind only to
  localhost.
- Persisted service initialization can outlive later environment-variable
  changes.
- Connection pools must be bounded per replica and closed during shutdown.
- Schema migrations make database state reproducible and reviewable.
- Liveness and readiness answer different operational questions.
- Dependency injection makes infrastructure failure paths testable without
  turning unit tests into environment-dependent integration tests.
- Error responses should describe dependency state without exposing internal
  failure details.
- Validation scripts are useful not only as release gates but also as checks
  for incomplete local setup.
- Direct process execution can separate application lifecycle behavior from
  development-tool supervision.
- Reviewing each logical commit catches scope drift, duplicated tests,
  accidental formatting changes, and missing dependencies before pull-request
  review.
