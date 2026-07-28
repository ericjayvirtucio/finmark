# Request authentication

## Branch

`feat/request-authentication`

## Goal

Turn the existing session cookie and session service into reusable Express
request authentication. Public routes can remain anonymous, protected routes
can require an authenticated identity, and route handlers can access typed,
safe session metadata without repeating cookie and session logic.

## Commit history

| Commit | Purpose |
| --- | --- |
| `feat(backend): add request authentication middleware` | Resolve a session cookie and attach safe authentication metadata to the Express request |
| `test(backend): verify request authentication middleware` | Verify anonymous, authenticated, stale-session, protected-route, and failure behavior |
| `refactor(backend): use request authentication middleware` | Replace duplicated current-session authentication with the shared middleware |
| `docs: explain request authentication` | Document the implementation, request flow, evidence, boundaries, and lessons learned |

Commit subjects are used instead of hashes because hashes may change when
commits are amended or rebased.

## Resulting structure

```text
finmark/
├── backend/
│   ├── src/
│   │   ├── auth/
│   │   │   └── authentication-router.ts
│   │   └── middleware/
│   │       └── request-authentication.ts
│   └── tests/
│       └── request-authentication.test.ts
└── docs/
    └── implementation/
        ├── README.md
        └── 10-request-authentication.md
```

## Request flow

```mermaid
flowchart TD
    A[Incoming request] --> B[Read configured session cookie]
    B -->|Cookie absent| C[Continue anonymously]
    B -->|Cookie present| D[Authenticate session token]
    D -->|Session active| E[Attach safe identity metadata]
    D -->|Session invalid| F[Clear stale cookie]
    F --> C
    D -->|Operational failure| G[Central error handler]
    E --> H{Route policy}
    C --> H
    H -->|Public route| I[Continue]
    H -->|Protected and authenticated| I
    H -->|Protected and anonymous| J[401 AUTHENTICATION_REQUIRED]
```

The authentication middleware resolves identity but does not decide whether a
route must be authenticated. This separation lets the same middleware support
both public and protected endpoints.

## Request authentication model

Only safe metadata is attached to the request:

```ts
export type RequestAuthentication = {
  userId: string;
  sessionId: string;
  expiresAt: Date;
};
```

The raw bearer token and its stored hash are deliberately excluded. A route
handler therefore cannot accidentally return either credential by serializing
`request.authentication`.

Express request typing is extended through module augmentation:

```ts
declare module "express-serve-static-core" {
  interface Request {
    authentication?: RequestAuthentication;
  }
}
```

The property is optional because a missing cookie and an invalid session both
produce an anonymous request.

## Optional authentication middleware

`createRequestAuthenticationMiddleware` receives only the capabilities it
needs:

```ts
{
  sessionCookie: {
    read,
    clear
  },
  authenticateSession
}
```

For each request, it:

1. Reads the configured session cookie.
2. Continues anonymously when the cookie is absent.
3. Resolves a present token through the session service.
4. Clears the browser cookie and continues anonymously when the session is no
   longer valid.
5. Attaches the user ID, session ID, and expiry when the session is active.
6. Passes operational failures to the centralized error handler.

An invalid session and an operational failure have different meanings. An
expired, revoked, or otherwise invalid session is known to be unusable, so its
cookie is cleared. A database or service failure does not prove the credential
is invalid, so the cookie remains intact and the API returns a safe
`INTERNAL_ERROR`.

## Protected-route enforcement

`requireAuthentication` is a separate middleware:

```ts
router.get(
  "/protected",
  requestAuthentication,
  requireAuthentication,
  protectedHandler,
);
```

It checks `request.authentication` and otherwise sends the existing
`AUTHENTICATION_REQUIRED` error through the centralized error path.

Keeping enforcement separate provides two useful compositions:

```text
requestAuthentication → public handler
requestAuthentication → requireAuthentication → protected handler
```

A public route can personalize its result when identity is available while
still working anonymously. A protected route fails closed when identity is
missing.

## Typed request access

`getRequestAuthentication(request)` gives handlers a non-optional,
`RequestAuthentication` value. It also fails with
`AUTHENTICATION_REQUIRED` if a handler is accidentally reached without the
required middleware.

This accessor is defensive rather than a replacement for
`requireAuthentication`. The enforcement middleware makes the route policy
visible where the route is declared; the accessor prevents unsafe non-null
assertions inside the handler.

## Authentication API reuse

The existing current-session endpoint previously repeated:

```text
read cookie
→ require cookie
→ authenticate token
→ clear stale cookie
→ require active session
```

It now composes the shared middleware:

```ts
router.get(
  "/sessions/current",
  requestAuthentication,
  requireAuthentication,
  (request, response) => {
    const authentication = getRequestAuthentication(request);

    // Return safe user and session metadata.
  },
);
```

The HTTP contract remains unchanged while the authentication behavior gains a
single implementation. Sign-in and sign-out remain responsible for their
distinct credential-issuance and revocation workflows.

## Automated verification

Seven request-authentication component tests use Express, controlled
dependencies, and the centralized error handler to verify:

1. Public requests continue without a cookie.
2. Active sessions attach typed identity metadata.
3. Protected requests without identity return
   `401 AUTHENTICATION_REQUIRED`.
4. Invalid sessions clear stale cookies and protected requests are rejected.
5. Public requests continue anonymously after stale-cookie clearing.
6. Operational failures return a safe `500 INTERNAL_ERROR` without clearing a
   potentially valid cookie.
7. The typed accessor fails safely when authentication is absent.

The existing authentication-router tests verify that the refactored
current-session endpoint preserves its HTTP behavior. The live authentication
API integration suite exercises that endpoint through the real PostgreSQL
session repository.

## Validation commands

### Fast backend validation

```bash
npm run validate:backend
```

This performs backend type checking, linting, 83 unit/component tests, and the
production build.

### Complete backend validation

```bash
npm run validate:backend:full
```

This adds test-database migrations and 22 live PostgreSQL integration tests.

### Change-quality checks

```bash
git diff --check
git status --short
```

`git diff --check` should print nothing. Before a commit,
`git status --short` should list only the intended files; after a commit, it
should print nothing.

## Local verification results

- All 83 backend unit/component tests passed.
- All 22 PostgreSQL integration tests passed.
- All seven request-authentication component tests passed.
- The authentication API lifecycle integration tests passed after the router
  refactor.
- Backend type checking passed.
- Backend linting passed.
- The backend production build passed.
- Test-database migrations were current.
- No whitespace errors were found.
- The implementation commit left a clean working tree.

## Security boundaries and limitations

- Authentication proves the request has an active user session; it does not
  grant access to a tenant or resource.
- Tenant membership, role, and resource authorization are not resolved yet.
- Redis-backed rate limiting is not implemented.
- Cross-site request forgery controls still require review for future
  state-changing protected endpoints.
- Session last-seen updates and expired-session cleanup are not scheduled.
- Request authentication currently runs where explicitly mounted; a future
  API-wide policy must carefully preserve public-route behavior.
- The request object contains identifiers and expiry metadata, not a complete
  user profile.

These boundaries keep authentication, tenant selection, and authorization as
separate security decisions.

## Next increments

1. Resolve an authenticated user’s active tenant memberships.
2. Establish how a request selects one tenant from its allowed memberships.
3. Run tenant-owned database work inside the existing transaction-local tenant
   context.
4. Add owner, admin, member, and viewer authorization policies.
5. Add reusable authorization middleware for protected resources.
6. Add Redis-backed authentication rate limiting.
7. Record auditable authentication and authorization events.

## Lessons learned

- Authentication resolution and route enforcement are related but distinct
  middleware responsibilities.
- Public routes can support optional identity without silently becoming
  protected.
- Invalid credentials and unavailable infrastructure require different cookie
  behavior.
- Request objects should carry safe identity metadata, never bearer tokens.
- Type augmentation makes framework extensions explicit to the compiler.
- A typed accessor avoids scattered non-null assertions and provides a safe
  fallback.
- Route declarations should make authentication requirements visible.
- Refactoring a proven endpoint is safer when existing component and live
  integration tests preserve its contract.
- Authentication answers who is making the request; authorization must still
  decide what that identity may do.
