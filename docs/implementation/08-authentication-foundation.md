# Authentication foundation

## Branch

`feat/authentication-foundation`

## Goal

Establish secure password verification, credential lockout state, opaque
server-side sessions, and automated database evidence before exposing
authentication through HTTP routes and cookies.

## Commit history

| Commit | Purpose |
| --- | --- |
| `feat(backend): add authentication schema` | Add password credentials, account state, and persistent session records |
| `feat(backend): add password hashing service` | Hash and verify passwords with Argon2id |
| `test(backend): verify password hashing` | Verify password rules, Argon2id output, and failure behavior |
| `feat(backend): add password authentication service` | Authenticate credentials without revealing why a sign-in failed |
| `test(backend): verify password authentication` | Verify normalization, dummy verification, lockout, suspension, and operational failures |
| `feat(backend): add password credential repository` | Persist credential lookup and atomic failed-login state changes |
| `test(backend): verify password credential repository` | Verify credential behavior against live PostgreSQL |
| `feat(backend): add secure session tokens` | Generate opaque random tokens and storeable SHA-256 hashes |
| `test(backend): verify secure session tokens` | Verify token format, uniqueness, validation, and deterministic hashing |
| `feat(backend): add session repository` | Persist, resolve, and revoke hashed sessions |
| `test(backend): verify session repository` | Verify session lifecycle rules against live PostgreSQL |
| `feat(backend): add session lifecycle service` | Compose token issuance, expiry, authentication, and revocation |
| `test(backend): verify session lifecycle service` | Verify session orchestration independently from PostgreSQL |
| `docs: explain authentication foundation` | Document the implementation, evidence, boundaries, and lessons learned |

Commit subjects are used instead of hashes because hashes may change when
commits are amended or rebased.

## Resulting structure

```text
finmark/
├── backend/
│   ├── migrations/
│   │   └── 1785149919650_add-authentication-schema.sql
│   ├── src/
│   │   └── auth/
│   │       ├── authenticate-password.ts
│   │       ├── password-credential-repository.ts
│   │       ├── password.ts
│   │       ├── session-repository.ts
│   │       ├── session-service.ts
│   │       └── session-token.ts
│   ├── tests/
│   │   ├── authenticate-password.test.ts
│   │   ├── password-credential-repository.integration.ts
│   │   ├── password.test.ts
│   │   ├── session-repository.integration.ts
│   │   ├── session-service.test.ts
│   │   └── session-token.test.ts
│   └── package.json
└── package-lock.json
```

## Authentication flow

```mermaid
flowchart TD
    input["Email and password"] --> normalize["Validate and normalize email"]
    normalize --> lookup["Look up credential"]
    lookup --> verify["Run Argon2 verification"]
    verify --> state{"Password and account valid?"}
    state -. no .-> failure["Record eligible failure<br/>and return generic rejection"]
    state -- yes --> clear["Clear failed-login state"]
    clear --> issue["Generate opaque session token"]
    issue --> hash["Store only SHA-256 token hash"]
    hash --> client["Return raw token once<br/>(future secure cookie)"]
```

Password authentication and session management are application services rather
than HTTP handlers. This keeps credential rules independent from Express,
cookie policy, and future Redis rate limiting.

## Authentication schema

### Password credentials

`app.user_authentication` stores authentication state separately from the
global user identity:

```sql
CREATE TABLE app.user_authentication (
  user_id uuid PRIMARY KEY,
  password_hash text NOT NULL,
  status app.user_account_status NOT NULL DEFAULT 'active',
  failed_login_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  password_changed_at timestamptz NOT NULL DEFAULT NOW(),
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW()
);
```

Account status is either `active` or `suspended`. Constraints prevent blank
password hashes, negative failure counts, and lock timestamps that predate the
record's update time.

The credential row references `app.users` and is deleted with its user. Keeping
credentials out of `app.users` allows identity and authentication concerns to
evolve independently.

### Sessions

`app.user_sessions` stores one-way token hashes:

```sql
CREATE TABLE app.user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT NOW(),
  created_at timestamptz NOT NULL DEFAULT NOW()
);
```

The schema requires a 64-character lowercase hexadecimal hash, a future expiry,
and consistent revocation and last-seen timestamps. Indexes support active
session lookup and expiry cleanup.

The migration was applied, rolled back, and restored successfully before the
branch proceeded.

## Password hashing

Passwords use Argon2id through the `argon2` package:

```ts
await hashPassword(password)
await verifyPassword(encodedHash, candidatePassword)
```

The service:

- Accepts passwords from 12 through 128 characters.
- Does not trim or normalize passwords because every character is meaningful.
- Produces encoded Argon2id hashes containing their parameters and salt.
- Returns `false` for an invalid candidate password.
- Preserves errors caused by corrupt stored hashes so operational or data
  failures are not mistaken for invalid credentials.

Argon2 is intentionally nondeterministic: hashing the same password twice
produces different encoded values because each hash has a unique salt.

## Password authentication

`createPasswordAuthenticator` coordinates credential verification using
injected dependencies.

It:

1. Validates, trims, and lowercases the email address.
2. Looks up its credential record.
3. Runs password verification.
4. Rejects suspended or currently locked accounts.
5. Records an eligible failed attempt.
6. Clears failure state after successful authentication.
7. Returns only the authenticated user identifier.

Every ordinary authentication failure returns `null`. Callers cannot
distinguish an unknown email, wrong password, suspended account, or lockout
from the service result.

Unknown or malformed emails still perform Argon2 verification using a valid
dummy hash. This reduces timing differences that could otherwise reveal
whether an account exists.

Operational failures are not converted to authentication failures. Database
errors and corrupt stored hashes propagate so they can be logged safely and
handled as service failures.

## Failed-login state

The PostgreSQL credential repository owns failure-state transitions.

Failed attempts are updated atomically to avoid lost increments during
concurrent requests. The fifth failure establishes a 15-minute lock:

```text
attempts 1-4 -> increment count
attempt 5    -> increment count and set locked_until
success      -> clear count and lock
```

The integration suite sends five failures concurrently and verifies that all
five are recorded. Updates require exactly one credential row; a missing row is
treated as an invariant failure rather than silently succeeding.

This database lockout is one layer of protection. A future Redis-backed rate
limit must also bound requests by dimensions such as source address and
normalized account identifier.

## Secure session tokens

Session tokens contain 32 cryptographically random bytes encoded as unpadded
base64url:

```text
raw token:  43 URL-safe characters
token hash: 64 lowercase hexadecimal characters
```

The raw token is the bearer credential and is returned only when a session is
issued. SHA-256 is appropriate for storage because the input is already a
high-entropy random secret rather than a human-selected password.

Only the hash is persisted. A database disclosure therefore does not directly
expose usable session tokens.

Malformed token strings are rejected before repository access.

## Session repository

The session repository:

- Creates sessions with explicit creation and expiry timestamps.
- Resolves active sessions by token hash.
- Revokes one session idempotently.
- Revokes every active session for a user.

An active lookup requires:

```sql
sessions.revoked_at IS NULL
AND sessions.expires_at > checked_at
AND authentication.status = 'active'
AND sessions.created_at >= authentication.password_changed_at
```

The password-change comparison invalidates sessions issued before the latest
credential change without requiring an immediate update to every session row.
Suspending an account also prevents its existing sessions from authenticating.

All SQL values are parameterized, and raw session tokens never reach the
repository.

## Session lifecycle service

`createSessionService` provides the application-facing lifecycle:

```ts
issueSession(userId)
authenticateSession(token)
revokeSession(token)
revokeAllUserSessions(userId)
```

Sessions expire after seven days by default. The duration must be a positive
safe integer and can be configured for future policy changes.

Issuance:

1. Captures the current time.
2. Calculates the expiry.
3. Generates a random token and its hash.
4. Persists only the hash.
5. Returns the raw token with safe session metadata.

Authentication and revocation hash a valid raw token before repository access.
A malformed token produces an ordinary negative result, while repository
failures still propagate.

The clock is injectable, making expiry and revocation tests deterministic.

## Automated verification

### Unit tests

The authentication unit suites verify:

- Password length boundaries and Argon2id behavior.
- Correct and incorrect password verification.
- Malformed email and unknown-account dummy verification.
- Failed attempts, active lockouts, expired lockouts, and suspended accounts.
- Operational error propagation.
- Session-token format, uniqueness, and deterministic SHA-256 hashing.
- Default and configured session expiry.
- Valid and malformed token authentication.
- Single-session and user-wide revocation orchestration.

The complete fast backend suite contains 57 passing tests across nine files.

### PostgreSQL integration tests

Six credential-repository tests verify:

- Normalized email lookup.
- Missing credentials.
- Failed-attempt increments.
- Five concurrent failures and lock establishment.
- Successful-login state cleanup.
- Missing-row invariant failures.

Eight session-repository tests verify:

- Hashed-token persistence.
- Active-session lookup.
- Unknown and expired sessions.
- Revoked sessions.
- Suspended accounts.
- Password-change invalidation.
- Idempotent single-session revocation.
- User-wide session revocation.

Together with the existing five tenant-isolation cases, the complete
integration suite contains 19 passing PostgreSQL tests across three files.

## Validation commands

### Fast backend validation

```bash
npm run validate:backend
```

This performs type checking, linting, 57 unit tests, and the production build.

### Authentication and tenant database validation

```bash
npm run test:integration --workspace @finmark/backend
```

This runs the 19 live PostgreSQL integration tests after test migrations have
been applied.

### Complete backend validation

```bash
npm run validate:backend:full
```

This combines fast validation, test-database migrations, and all PostgreSQL
integration tests.

## Local verification results

- The authentication migration applied successfully.
- The migration rolled back and reapplied successfully.
- All 57 backend unit tests passed.
- All 19 PostgreSQL integration tests passed.
- Backend type checking passed.
- Backend linting passed.
- The backend production build passed.
- `npm run validate:backend:full` passed.
- No whitespace errors were found.

## Security boundaries and limitations

- No sign-in, sign-out, or session HTTP routes exist yet.
- Raw session tokens are not yet transported in secure HTTP-only cookies.
- No middleware resolves an authenticated request identity.
- Redis-backed authentication rate limiting is not implemented yet.
- Account registration, password reset, and password-change workflows are not
  implemented.
- Tenant membership is not yet resolved from an authenticated identity.
- Authorization rules are not part of this increment.
- Social login and two-factor authentication remain future requirements.
- Session expiry cleanup and last-seen updates are not scheduled yet.
- Production secrets, cookie settings, TLS, and database roles remain
  deployment concerns.

These boundaries are intentional. They keep credential and session domain
rules reviewable before adding HTTP and distributed abuse-control policies.

## Next increments

1. Add versioned sign-in and sign-out routes with safe API errors.
2. Transport session tokens using secure, HTTP-only, same-site cookies.
3. Add authentication middleware that resolves a request identity.
4. Add Redis-backed authentication rate limiting with fail-safe behavior.
5. Resolve active tenant membership from the authenticated identity.
6. Add role and resource authorization.
7. Add auditable authentication and administrative security events.

HTTP authentication and Redis rate limiting should use separate branches so
their policies, tests, and operational tradeoffs remain focused.

## Lessons learned

- Password hashes and random session-token hashes solve different problems and
  require different algorithms.
- Authentication failures should be indistinguishable to callers.
- Dummy password verification reduces account-enumeration timing signals.
- Concurrent security-state changes require atomic database updates.
- Raw bearer tokens should be returned once and never stored.
- Session revocation and password-change invalidation are complementary.
- Suspended accounts must invalidate existing authentication, not only block
  new password attempts.
- Malformed credentials are expected failures; database failures are not.
- Injected clocks make security time rules deterministic to test.
- Unit and live-database tests provide different and complementary evidence.
- HTTP transport and distributed rate limiting deserve their own security
  reviews rather than being hidden inside a domain-foundation branch.
