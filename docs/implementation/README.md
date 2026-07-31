# Implementation guides

These guides document FinMark’s implementation branch by branch and commit by commit. They explain what was built, why each decision was made, how important code works, and how the result was verified.

## Guides

| Guide | Branch | Purpose |
| --- | --- | --- |
| [Repository foundation](01-repository-foundation.md) | `chore/repository-foundation` | Establish the npm workspace and repository conventions |
| [Backend foundation](02-backend-foundation.md) | `chore/backend-foundation` | Establish the TypeScript API, health endpoint, structured logging, configuration validation, and automated tests |
| [Frontend foundation](03-frontend-foundation.md) | `chore/frontend-foundation` | Establish the React application, backend health integration, runtime response validation, user-visible states, and automated tests |
| [Local infrastructure and PostgreSQL foundation](04-local-infrastructure-foundation.md) | `chore/local-infrastructure-foundation` | Establish local data services, PostgreSQL pooling and migrations, database-aware readiness, graceful shutdown, and workspace validation |
| [API error foundation](05-api-error-foundation.md) | `feat/api-error-foundation` | Establish stable error codes, safe centralized responses, request correlation, structured logging, and automated error-contract tests |
| [Continuous integration foundation](06-ci-foundation.md) | `chore/ci-foundation` | Add automatic, read-only frontend and backend validation for pull requests and the main branch |
| [Tenant isolation foundation](07-tenant-isolation-foundation.md) | `feat/tenant-isolation-foundation` | Establish tenant identity, transaction-local context, PostgreSQL row-level security, restricted-role integration tests, and hosted validation |
| [Authentication foundation](08-authentication-foundation.md) | `feat/authentication-foundation` | Establish Argon2id password verification, atomic lockout state, opaque server-side sessions, revocation, and automated PostgreSQL evidence |
| [Authentication API](09-authentication-api.md) | `feat/authentication-api` | Expose versioned sign-in, current-session, and sign-out routes with protected cookies, safe errors, production composition, and live PostgreSQL lifecycle tests |
| [Request authentication](10-request-authentication.md) | `feat/request-authentication` | Resolve optional session identity once per request, protect selected routes, expose typed identity access, and reuse the middleware in the authentication API |
| [Tenant membership resolution](11-tenant-membership-resolution.md) | `feat/tenant-membership-resolution` | Verify active membership under PostgreSQL row-level security and execute tenant work in the same transaction |

## Documentation standard

Each implementation guide should include:

1. The branch goal
2. Commits included
3. Files introduced or changed
4. Important code snippets
5. Explanation of the implementation
6. Commands used
7. Verification results
8. Challenges encountered
9. Possible refinements
10. Lessons learned
