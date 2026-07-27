# API error foundation

## Branch

`feat/api-error-foundation`

## Goal

Establish a centralized API error contract with stable machine-readable codes,
safe user-facing messages, request correlation, structured internal logging,
and automated coverage for known and unexpected failures.

## Commit history

| Commit | Purpose |
| --- | --- |
| `feat(backend): add standardized API errors` | Add the API error type, not-found conversion, centralized error middleware, and middleware registration |
| `test(backend): verify API error handling` | Verify stable `404` responses, safe `500` responses, request-ID correlation, and protection from internal error leakage |
| `docs: explain API error foundation` | Document the implementation, verification, challenges, refinements, and lessons learned |

Commit subjects are used instead of hashes because hashes may change when
commits are amended or rebased.

## Resulting structure

```text
backend/
├── src/
│   ├── errors/
│   │   └── api-error.ts
│   ├── middleware/
│   │   ├── error-handler.ts
│   │   └── not-found.ts
│   └── app.ts
└── tests/
    └── error-handler.test.ts
```

## Error flow

```mermaid
flowchart TD
    request["HTTP request"] --> routes["Application routes"]
    routes -->|handled| response["Successful response"]
    routes -->|no route matched| notFound["Not-found middleware"]
    routes -->|throws or rejects| errorHandler["Central error handler"]
    notFound --> apiError["ApiError<br/>404 + ROUTE_NOT_FOUND"]
    apiError --> errorHandler

    errorHandler --> known{"Known ApiError?"}
    known -->|yes| safeKnown["Approved status, code,<br/>message, and request ID"]
    known -->|no| log["Log internal exception"]
    log --> safeInternal["500 + INTERNAL_ERROR<br/>safe message + request ID"]
```

Every unsuccessful request reaches one response boundary. Route handlers do not
need to reproduce JSON error formatting or decide whether an exception is safe
to expose.

## Stable error codes

`backend/src/errors/api-error.ts` defines the initial error-code catalog:

```typescript
export const apiErrorCodes = {
  routeNotFound: "ROUTE_NOT_FOUND",
  internalError: "INTERNAL_ERROR",
} as const;
```

The values are declared with `as const`, allowing TypeScript to derive a union
of the exact supported strings:

```typescript
export type ApiErrorCode =
  (typeof apiErrorCodes)[keyof typeof apiErrorCodes];
```

API consumers should make decisions using stable codes rather than English
messages. Messages may later be clarified or translated without breaking
client behavior.

## Operational API errors

The `ApiError` class groups the information required for an approved
user-facing failure:

```typescript
type ApiErrorOptions = {
  code: ApiErrorCode;
  message: string;
  statusCode: number;
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly statusCode: number;
}
```

An `ApiError` represents an expected rejection that the application knows how
to describe safely. Examples in future modules may include invalid input,
authentication failure, forbidden tenant access, resource conflicts, and
rate-limit decisions.

Unexpected exceptions are intentionally not converted into `ApiError`
instances at their source. They remain distinguishable so the centralized
handler can log them and return a generic internal response.

## Not-found middleware

When no route handles a request, `notFoundHandler` creates an approved
operational error:

```typescript
new ApiError({
  code: apiErrorCodes.routeNotFound,
  message: "The requested endpoint does not exist.",
  statusCode: 404,
});
```

The response does not repeat the requested path or reveal routing internals.
Passing the error to `next()` transfers response responsibility to the
centralized handler.

## Centralized error middleware

`errorHandler` is registered after all application routes:

```text
Request logging and request ID
Security headers and CORS
JSON parsing
Application routes
Not-found middleware
Centralized error middleware
```

This order is required. Registering the not-found middleware before routes
would cause valid requests to return `404`. Registering the error handler too
early would prevent it from receiving later route failures.

### Known errors

When the received value is an `ApiError`, the handler:

1. Logs the rejection with its stable code and HTTP status.
2. Returns the approved status.
3. Returns the approved safe message.
4. Includes the request correlation ID.

Example response:

```json
{
  "error": {
    "code": "ROUTE_NOT_FOUND",
    "message": "The requested endpoint does not exist.",
    "requestId": "error-contract-001"
  }
}
```

### Unexpected errors

Unknown exceptions are logged internally with the `INTERNAL_ERROR` code and a
`500` status. The caller receives:

```json
{
  "error": {
    "code": "INTERNAL_ERROR",
    "message": "An unexpected error occurred.",
    "requestId": "unexpected-error-001"
  }
}
```

The original exception message, stack, dependency details, credentials, and
hostnames are not included in the response.

### Headers already sent

The handler first checks:

```typescript
if (response.headersSent) {
  next(error);
  return;
}
```

Once response headers have been sent, attempting to replace the response would
create another failure. Passing the error back to Express allows the runtime to
finish or close the partially written response through its normal behavior.

## Request correlation

The backend foundation already creates or accepts an `x-request-id`. The error
handler reads the same request ID from the request logger and places it in the
JSON envelope.

For one unsuccessful request:

```text
x-request-id response header
        =
error.requestId response field
        =
request ID in structured logs
```

This lets a user or API consumer provide a safe identifier when reporting a
failure without exposing the internal exception.

## Structured logging

Known errors are logged with:

```text
err
code
statusCode
request context supplied by pino-http
```

Unexpected failures use error-level logging. Known operational rejections use
warning-level logging in the current foundation.

The logger receives the full exception, while the HTTP response receives only
the safe envelope. Future observability work can route these structured fields
into metrics, traces, dashboards, and alerts.

## Automated tests

`backend/tests/error-handler.test.ts` contains two integration-style HTTP
tests using Express and Supertest.

### Not-found contract

The first test sends a request to an unregistered route with a known request
ID. It verifies:

- HTTP status `404`
- `x-request-id` response header
- `ROUTE_NOT_FOUND` code
- Approved message
- The same request ID in the response body

### Unexpected-error safety

The second test builds a small Express application with the real error
middleware. A test-only route throws:

```text
password=secret-value host=private-database
```

The test verifies:

- HTTP status `500`
- `INTERNAL_ERROR` code
- Generic user-facing message
- Header/body request-ID equality
- Absence of the password-like value
- Absence of the private hostname

Using a miniature test application exercises the unexpected-error path without
adding a fake failure endpoint to production code.

## Commands used

### Development server

```bash
npm run dev --workspace @finmark/backend
```

### Manual failure request

```bash
curl -i http://localhost:3001/endpoint-that-does-not-exist
curl -s http://localhost:3001/endpoint-that-does-not-exist
```

### Backend validation

```bash
npm run validate:backend
```

The scoped validation command runs:

```text
Type checking → linting → tests → production build
```

## Verification results

- Type checking passed.
- ESLint passed.
- All 16 backend tests passed across four test files.
- The backend production build passed.
- An unregistered route returned HTTP `404`.
- The response used the `ROUTE_NOT_FOUND` code and approved message.
- The response header and structured request log used the same request ID.
- Automated coverage verified header/body request-ID equality.
- Automated coverage verified that an unexpected exception returned HTTP
  `500`.
- Password-like and private-host values from the exception were absent from
  the response.
- Existing health and readiness behavior remained covered and passing.

## Challenges encountered

### Development command typo

The first manual server command used `--worspace` instead of `--workspace`.
npm therefore treated it as an ordinary argument and ran the root development
script, which started the frontend on port `5173` rather than the backend on
port `3001`.

Correcting the workspace option started the intended backend service.

### Testing a server that was not listening

The initial `curl` request returned a connection failure because no backend
process was listening on port `3001`. Checking the development-terminal output
and using:

```bash
lsof -nP -iTCP:3001 -sTCP:LISTEN
```

distinguished a process-startup problem from an API response problem.

### Test filename consistency

The test file was initially named `error.handler.test.ts`. It was renamed to
`error-handler.test.ts` to follow the repository's hyphenated multiword
filename convention and keep the `.test.ts` suffix unambiguous.

### Internal failure coverage

The production application intentionally has no endpoint that throws an
internal exception on demand. A small test-only Express application provided a
safe way to exercise the real middleware without weakening the production
route surface.

## Possible refinements

- Add error codes for validation, authentication, authorization, tenant
  isolation, conflict, rate limiting, and dependency unavailability as those
  capabilities are implemented.
- Add optional field-level validation details with a stable and safe schema.
- Define a versioned OpenAPI contract for the error envelope.
- Add contract tests shared with the frontend or generate client types from the
  API specification.
- Add metrics grouped by error code and route.
- Tune logging levels so expected high-volume client errors do not create
  excessive alert noise.
- Add log-redaction tests that inspect serialized log output.
- Reject or normalize unsupported request-ID characters at a trusted boundary.
- Add request deadlines and overload errors using the same envelope.
- Add a top-level frontend error translator that maps stable codes to clear
  user-facing states.

## Lessons learned

- HTTP status alone is not a stable application error contract.
- Machine-readable codes should remain stable even when messages change.
- Error middleware order determines whether routes and failures are handled
  correctly.
- Known operational errors and unexpected exceptions require different
  response and logging behavior.
- Internal exceptions can be logged without exposing them to API consumers.
- Correlation IDs connect safe user reports to detailed internal diagnostics.
- A small test application can exercise infrastructure middleware without
  adding test-only behavior to production.
- Manual connectivity checks should confirm the intended process and port
  before diagnosing application logic.
- Full backend validation protects existing health and readiness behavior while
  cross-cutting middleware is introduced.
