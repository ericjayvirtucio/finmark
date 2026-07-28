# Authentication API

## Branch

`feat/authentication-api`

## Goal

Expose the authentication foundation through versioned HTTP session endpoints
with secure cookie transport, safe error contracts, explicit production
composition, and live PostgreSQL lifecycle evidence.

## Commit history

| Commit | Purpose |
| --- | --- |
| `feat(backend): add session cookie configuration` | Validate the cookie name and require secure cookies in production |
| `feat(backend): add secure session cookie policy` | Centralize cookie parsing, issuance, expiry, and clearing |
| `test(backend): verify session cookie policy` | Verify real Express cookie serialization and parsing |
| `feat(backend): add authentication session routes` | Add sign-in, current-session, and sign-out endpoints |
| `test(backend): verify authentication session routes` | Verify the HTTP contract with controlled service dependencies |
| `feat(backend): mount authentication API` | Compose real authentication services and mount the versioned router |
| `test(backend): verify authentication API lifecycle` | Prove the complete HTTP and PostgreSQL session lifecycle |
| `docs: explain authentication API` | Document the implementation, evidence, boundaries, and lessons learned |

Commit subjects are used instead of hashes because hashes may change when
commits are amended or rebased.

## Resulting structure

```text
finmark/
├── backend/
│   ├── src/
│   │   ├── auth/
│   │   │   ├── authentication-module.ts
│   │   │   ├── authentication-router.ts
│   │   │   └── session-cookie.ts
│   │   ├── config/
│   │   │   └── env.ts
│   │   ├── errors/
│   │   │   └── api-error.ts
│   │   ├── app.ts
│   │   └── server.ts
│   ├── tests/
│   │   ├── authentication-api.integration.ts
│   │   ├── authentication-router.test.ts
│   │   ├── env.test.ts
│   │   └── session-cookie.test.ts
│   ├── .env.example
│   └── package.json
└── package-lock.json
```

## Request flow

```mermaid
sequenceDiagram
    participant Browser
    participant API as Express API
    participant Password as Password authenticator
    participant Sessions as Session service
    participant DB as PostgreSQL

    Browser->>API: POST /api/v1/auth/sessions
    API->>Password: Verify email and password
    Password->>DB: Read and update credential state
    DB-->>Password: Authenticated user or rejection
    Password-->>API: User identity
    API->>Sessions: Issue session
    Sessions->>DB: Store token hash and expiry
    DB-->>Sessions: Session identifier
    Sessions-->>API: Raw token returned once
    API-->>Browser: 201 and HTTP-only cookie

    Browser->>API: GET /api/v1/auth/sessions/current
    API->>Sessions: Hash and resolve cookie token
    Sessions->>DB: Find active session
    DB-->>Sessions: Session and user identity
    Sessions-->>API: Active session
    API-->>Browser: 200 with safe session metadata

    Browser->>API: DELETE /api/v1/auth/sessions/current
    API->>Sessions: Revoke cookie token
    Sessions->>DB: Set revoked timestamp
    API-->>Browser: 204 and expired cookie
```

The bearer token appears only in the cookie transport. API response bodies
contain user and session metadata but never the raw token or stored token hash.

## Cookie configuration

The backend environment now exposes:

```dotenv
SESSION_COOKIE_NAME=finmark_session
SESSION_COOKIE_SECURE=false
```

The cookie name:

- Must contain between 1 and 64 characters.
- May contain letters, numbers, underscores, and hyphens.
- Defaults to `finmark_session`.

`SESSION_COOKIE_SECURE` accepts only the strings `true` or `false`. It does not
use general Boolean coercion because a nonempty string such as `"false"` is
truthy in JavaScript.

Development defaults to an insecure transport flag so local HTTP works.
Production defaults to secure cookies and rejects an explicit attempt to set
the value to `false`.

The cookie name and secure flag are configuration, not secrets. Raw session
tokens must never be added to environment files or examples.

## Cookie policy

`createSessionCookieManager` owns the complete session-cookie policy:

```ts
read(request)
set(response, token, expiresAt)
clear(response)
```

Issued cookies use:

```text
HttpOnly
SameSite=Lax
Path=/
Secure in production
Explicit session expiry
```

`HttpOnly` prevents frontend JavaScript from reading the bearer token.
`Secure` prevents transmission over plaintext HTTP in production.
`SameSite=Lax` reduces cross-site cookie transmission while preserving
ordinary same-site navigation. `Path=/` makes one session available to all API
routes.

Clearing uses the same name, path, secure flag, and same-site policy as
issuance. A browser matches those attributes when deciding which cookie to
expire.

The manager returns `null` when the configured cookie is absent or is not a
string. Cookie parsing is provided by `cookie-parser`, which is mounted before
the authentication router.

## HTTP endpoints

The authentication router is mounted at:

```text
/api/v1/auth
```

### Sign in

```http
POST /api/v1/auth/sessions
Content-Type: application/json

{
  "email": "user@example.com",
  "password": "user-supplied-password"
}
```

A successful request returns `201 Created`:

```json
{
  "data": {
    "user": {
      "id": "user-uuid"
    },
    "session": {
      "expiresAt": "ISO-8601 timestamp"
    }
  }
}
```

The response also sets the raw session token as the protected cookie.

An invalid request structure returns:

```text
400 INVALID_REQUEST
```

An unknown account, incorrect password, suspended account, or active lockout
returns the same result:

```text
401 AUTHENTICATION_FAILED
```

The generic response prevents the HTTP contract from revealing whether an
account exists or why it was rejected.

### Current session

```http
GET /api/v1/auth/sessions/current
```

An active cookie returns `200 OK` with:

```json
{
  "data": {
    "user": {
      "id": "user-uuid"
    },
    "session": {
      "id": "session-uuid",
      "expiresAt": "ISO-8601 timestamp"
    }
  }
}
```

A missing, malformed, expired, revoked, pre-password-change, or
suspended-account session returns:

```text
401 AUTHENTICATION_REQUIRED
```

When a cookie exists but its session is no longer valid, the API also expires
the stale browser cookie.

### Sign out

```http
DELETE /api/v1/auth/sessions/current
```

Sign-out:

1. Reads the configured cookie.
2. Revokes its server-side session when present.
3. Clears the browser cookie.
4. Returns `204 No Content`.

The operation is idempotent. A request without a cookie still clears the cookie
policy and returns success.

Cookie clearing occurs in a `finally` block. If PostgreSQL revocation fails,
the centralized handler returns a safe `500` response while the browser still
discards its local credential.

## Authentication errors

The stable API error catalog now includes:

```text
INVALID_REQUEST
AUTHENTICATION_FAILED
AUTHENTICATION_REQUIRED
```

These codes use the existing error envelope and request correlation ID:

```json
{
  "error": {
    "code": "AUTHENTICATION_REQUIRED",
    "message": "Authentication is required.",
    "requestId": "correlation-id"
  }
}
```

Database, Argon2, and other operational errors are not converted into
credential failures. They reach the centralized error handler and return the
safe `INTERNAL_ERROR` response.

Every authentication-router response sets:

```http
Cache-Control: no-store
```

This prevents browsers and intermediaries from retaining authentication
responses or session metadata.

## Production composition

`createAuthenticationModule` builds the concrete runtime graph:

```text
PostgreSQL credential repository
        ↓
Password authenticator + Argon2 verifier
        ↓
Authentication router
        ↑
Session service
        ↑
PostgreSQL session repository
```

It also creates the cookie manager from validated environment configuration.

A valid dummy Argon2id hash is generated during startup. Unknown and malformed
accounts use that hash so their requests still perform password-verification
work. Startup therefore also verifies that Argon2 is operational before the
server begins accepting traffic.

`server.ts` awaits module creation, supplies the authentication router to
`createApp`, and then starts listening. Application tests can omit the optional
router dependency, preserving fast health and readiness tests without real
database authentication services.

## Automated verification

### Configuration tests

Twelve environment tests include:

- Development cookie defaults.
- Production secure-cookie defaults.
- Secure cookies during local development.
- Rejection of insecure production cookies.
- Rejection of invalid Boolean strings.
- Rejection of invalid cookie names.

### Cookie component tests

Five tests use real Express serialization and `cookie-parser` to verify:

- Secure HTTP-only cookie issuance.
- Local HTTP behavior without `Secure`.
- Configured cookie parsing.
- Missing-cookie behavior.
- Cookie clearing with matching policy.

### Router component tests

Nine tests combine Express, cookie parsing, controlled service dependencies,
and the centralized error handler to verify:

- Invalid request rejection.
- Generic invalid-credential responses.
- Cookie-only raw-token transport.
- Missing-cookie authentication requirements.
- Current-session responses.
- Stale-cookie clearing.
- Session revocation and cookie clearing.
- Idempotent sign-out.
- Safe revocation-failure behavior.

### PostgreSQL API integration tests

Three tests exercise the actual password and session services through HTTP:

1. Sign in, verify hashed persistence, resolve the session, sign out, and
   verify revocation.
2. Submit an incorrect password, record one failed attempt, and create no
   session.
3. Suspend an account and verify the API returns the same generic failure with
   no session.

The successful lifecycle proves:

```text
HTTP request
→ password authentication
→ PostgreSQL credential state
→ session token issuance
→ hashed PostgreSQL persistence
→ cookie transport
→ current-session lookup
→ server-side revocation
→ cookie expiry
```

## Validation commands

### Fast backend validation

```bash
npm run validate:backend
```

This performs type checking, linting, 76 unit/component tests, and the
production build.

### PostgreSQL integration validation

```bash
npm run test:integration --workspace=@finmark/backend
```

This runs 22 live PostgreSQL integration tests across authentication,
credentials, sessions, and tenant isolation.

### Complete backend validation

```bash
npm run validate:backend:full
```

This combines fast validation, test-database migrations, and all PostgreSQL
integration suites.

## Local verification results

- All 76 backend unit/component tests passed.
- All 22 PostgreSQL integration tests passed.
- Backend type checking passed.
- Backend linting passed.
- The backend production build passed.
- Test-database migrations were current.
- The complete sign-in, current-session, and sign-out lifecycle passed.
- Raw session tokens were absent from JSON responses.
- PostgreSQL stored only session-token hashes.
- Revocation timestamps were persisted.
- `npm run validate:backend:full` passed.
- No whitespace errors were found.

## Security boundaries and limitations

- Redis-backed authentication rate limiting is not implemented yet.
- No reusable middleware attaches an authenticated identity to arbitrary
  protected requests.
- Tenant membership is not yet resolved from the authenticated user.
- Role and resource authorization are not implemented.
- Account registration, password reset, and password change endpoints are not
  implemented.
- User-wide session revocation is implemented in the domain service but not
  exposed as an HTTP endpoint.
- Social login and two-factor authentication remain future requirements.
- `SameSite=Lax` is one CSRF control, not a complete authorization strategy.
  Future cross-site deployment or sensitive state-changing routes require an
  explicit Origin and CSRF review.
- Session cleanup and last-seen updates are not scheduled.
- Production TLS termination, proxy trust, secrets, and database roles remain
  deployment-specific concerns.

These boundaries keep the branch focused on the session HTTP lifecycle. The
next protected-request increment can build on the verified cookie and session
contract without changing sign-in behavior.

## Next increments

1. Add reusable request-authentication middleware.
2. Attach a safe authenticated identity to protected Express requests.
3. Resolve active tenant membership for the authenticated user.
4. Add owner, admin, member, and viewer authorization.
5. Add Redis-backed sign-in rate limiting.
6. Record auditable sign-in, sign-out, lockout, and administrative events.
7. Add password-change and password-reset workflows.

Request authentication and tenant authorization should remain separate from
Redis rate limiting because they have different correctness and failure-mode
requirements.

## Lessons learned

- A secure authentication domain still needs an explicit HTTP transport
  policy.
- Cookie attributes should be centralized rather than repeated in handlers.
- Production must fail closed when secure-cookie configuration is unsafe.
- Raw session tokens belong in protected cookies, not JSON or PostgreSQL.
- Authentication errors should be stable without revealing account state.
- Sign-out should be idempotent and clear local credentials even when
  revocation encounters an operational failure.
- Authentication responses should not be cached.
- Dependency injection supports realistic HTTP tests without weakening
  production composition.
- Component tests verify contracts; live PostgreSQL tests verify that the
  complete security path actually works.
- Request identity, tenant authorization, and distributed rate limiting are
  distinct security boundaries and deserve focused increments.
