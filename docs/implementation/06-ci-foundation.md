# Continuous integration foundation

## Branch

`chore/ci-foundation`

## Goal

Establish automatic pull-request and main-branch validation for the frontend
and backend using the same type-check, lint, test, and build commands used
locally.

## Commit history

| Commit | Purpose |
| --- | --- |
| `ci: add workspace validation workflow` | Add independent GitHub Actions jobs for frontend and backend validation |
| `docs: explain CI foundation` | Document workflow triggers, permissions, runtime setup, caching, validation, limitations, and lessons learned |

Commit subjects are used instead of hashes because hashes may change when
commits are amended or rebased.

## Resulting structure

```text
finmark/
├── .github/
│   └── workflows/
│       └── validate.yml
├── backend/
├── frontend/
├── package-lock.json
└── package.json
```

## Validation flow

```mermaid
flowchart TD
    event["Pull request to main<br/>push to main<br/>manual dispatch"] --> workflow["Validate workflow"]

    workflow --> frontend["Frontend job"]
    workflow --> backend["Backend job"]

    frontend --> frontendSetup["Checkout<br/>Node and npm setup<br/>npm ci"]
    backend --> backendSetup["Checkout<br/>Node and npm setup<br/>npm ci"]

    frontendSetup --> frontendChecks["Type-check → lint → test → build"]
    backendSetup --> backendChecks["Type-check → lint → test → build"]

    frontendChecks --> frontendStatus["Frontend check"]
    backendChecks --> backendStatus["Backend check"]
```

Frontend and backend validation run as independent jobs. A failure therefore
identifies the affected application without requiring contributors to search
through one combined log.

## Workflow triggers

The workflow runs for:

```yaml
on:
  pull_request:
    branches:
      - main
  push:
    branches:
      - main
  workflow_dispatch:
```

### Pull requests

Every pull request targeting `main` receives frontend and backend validation.
This is the primary review gate.

### Main-branch pushes

Validation runs again after a merge or other push to `main`. This verifies the
resulting default-branch state rather than relying only on the source branch.

### Manual execution

`workflow_dispatch` allows the workflow to be started manually from GitHub
Actions. This is useful when investigating runner behavior or revalidating a
commit without changing source files.

## Read-only permissions

The workflow declares:

```yaml
permissions:
  contents: read
```

Validation needs to read repository content but does not need to modify source,
pull requests, issues, releases, packages, or deployments. Explicit read-only
permissions reduce the effect of an accidental or compromised workflow step.

Future workflows that require additional access should declare only the
specific permission needed by their responsibility rather than widening this
validation workflow.

## Concurrency

The workflow groups runs by workflow and Git reference:

```yaml
concurrency:
  group: validate-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true
```

When another commit is pushed to the same pull request, the earlier run becomes
obsolete. Cancelling it:

- Saves hosted-runner time.
- Reduces duplicated logs.
- Keeps the latest commit as the relevant result.
- Shortens feedback when several corrections are pushed quickly.

Runs for different pull requests or branches remain independent because their
Git references differ.

## Separate frontend and backend jobs

The job names become visible PR checks:

```text
Frontend
Backend
```

Both jobs currently use `ubuntu-latest` with a ten-minute timeout:

```yaml
runs-on: ubuntu-latest
timeout-minutes: 10
```

The timeout prevents a stalled installation, test, or build from consuming a
runner indefinitely. It should be recalibrated if representative integration
or browser tests legitimately require more time.

Keeping the jobs separate provides clear ownership and allows them to execute
in parallel on GitHub-hosted runners.

## Runtime setup

The workflow uses the current official major releases:

```yaml
- uses: actions/checkout@v6
- uses: actions/setup-node@v6
```

`checkout` places the requested repository revision in the runner workspace.
`setup-node` installs and activates the project runtime.

Node.js comes from the repository's `.nvmrc`:

```yaml
with:
  node-version-file: .nvmrc
```

This avoids maintaining a separate Node version inside the workflow. Updating
`.nvmrc` updates local version-manager guidance and CI together.

The workflow installs the exact npm release declared by the root package:

```yaml
- name: Install required npm version
  run: npm install --global npm@11.12.1
```

Runtime versions are printed before installation and validation so failures
can be correlated with the actual toolchain used by the runner.

## Reproducible dependency installation

Each job installs dependencies with:

```yaml
- name: Install dependencies
  run: npm ci
```

`npm ci`:

- Requires the package manifests and lockfile to agree.
- Installs the exact dependency graph recorded in `package-lock.json`.
- Recreates the dependency tree instead of incrementally changing it.
- Does not rewrite the lockfile.

A lockfile mismatch therefore fails CI rather than silently producing a
different dependency graph.

## Dependency caching

`setup-node` caches npm's package download cache:

```yaml
with:
  cache: npm
  cache-dependency-path: package-lock.json
```

The cache key changes when the root lockfile changes. Cached package downloads
can make later installations faster, while `npm ci` still creates a clean
`node_modules` tree for each job.

The workflow does not cache `node_modules`. Reusing a completed dependency tree
could hide installation problems or preserve files that no longer belong to
the lockfile.

## Validation commands

The frontend job runs:

```bash
npm run validate:frontend
```

The backend job runs:

```bash
npm run validate:backend
```

These commands were introduced before CI so local development and hosted
validation use the same entry points.

Each command performs:

```text
Type checking → linting → automated tests → production build
```

Using existing package scripts prevents the workflow from becoming a second,
divergent definition of project quality.

## Why no service containers are required yet

The current backend test suite does not require a live PostgreSQL, Redis, or
RabbitMQ service:

- Health endpoint tests exercise Express through Supertest.
- Readiness tests inject database success and failure.
- Error-handler tests use a test-controlled Express application.
- Environment tests validate configuration without connecting.

Docker services should be added to CI when the repository introduces dedicated
database, cache, broker, migration, or repository integration tests. Adding
unused services now would increase startup time and failure surface without
improving test evidence.

## Commands used

### Local complete validation

```bash
npm run validate
```

### Scoped validation

```bash
npm run validate:frontend
npm run validate:backend
```

### Repository review

```bash
git diff --check
git status --short
git diff -- .github/workflows/validate.yml
```

## Local verification results

- Frontend type checking passed.
- Frontend linting passed.
- All 6 frontend tests passed across two test files.
- The frontend production build transformed 99 modules successfully.
- Backend type checking passed.
- Backend linting passed.
- All 16 backend tests passed across four test files.
- The backend production build passed.
- The combined `npm run validate` command passed.
- The workflow file was reviewed with no whitespace errors.
- Only `.github/workflows/validate.yml` changed in the implementation commit.

## Hosted verification gate

The workflow cannot fully prove its GitHub-hosted behavior before the branch is
pushed. The first pull request for this branch must provide:

- A `Frontend` check.
- A `Backend` check.
- Successful checkout and runtime setup.
- Successful `npm ci` in both jobs.
- Successful scoped validation in both jobs.

The branch is not ready to merge if the workflow is rejected as invalid, a job
is absent, or either check fails. The hosted run is therefore implementation
evidence, not an optional follow-up.

## Challenges encountered

### No automated PR checks

Earlier pull requests relied on documented local validation because the
repository did not contain a GitHub Actions workflow. The missing check surface
made CI the next platform-foundation priority before tenant and authentication
work increased application risk.

### Complete workspace installation

Earlier local validation exposed a development environment where backend
dependencies were installed but declared frontend dependencies were absent
from `node_modules`. A root npm installation restored the complete workspace.

CI avoids this state by running `npm ci` from the repository root in every job.

### Workflow editor support

VS Code offered the official GitHub Actions extension when the workflow file
was created. The extension is optional for execution but can provide schema
completion, inline validation, documentation, and hosted-run visibility.

Editor validation complements but does not replace the first hosted workflow
run.

### Local versus hosted evidence

Local validation proves the application commands succeed on the development
machine. It does not prove GitHub Actions syntax, permissions, runtime
availability, caching behavior, or runner-specific installation.

The pull-request checks are required to close that evidence gap.

## Possible refinements

- Pin third-party and official actions to immutable commit SHAs for stronger
  supply-chain control.
- Add dependency review and secret scanning.
- Add a PostgreSQL service container for migration and repository integration
  tests.
- Add Redis and RabbitMQ services when integration tests require them.
- Upload coverage reports or test artifacts when they become useful review
  evidence.
- Add automated accessibility and browser end-to-end checks.
- Add dependency-update automation for npm packages and GitHub Actions.
- Add workflow linting with a pinned tool.
- Configure branch protection to require `Frontend` and `Backend`.
- Migrate from Node.js 25 to a supported even-numbered LTS release before
  production deployment.
- Consider a reusable workflow if more repositories or deployment workflows
  need the same validation contract.

## Lessons learned

- CI should run the same commands developers run locally.
- Separate jobs make failures easier to identify and can run concurrently.
- A committed lockfile and `npm ci` make hosted installation reproducible.
- Dependency-download caching can improve speed without caching
  `node_modules`.
- Explicit permissions reduce workflow authority.
- Concurrency cancellation keeps PR feedback focused on the newest commit.
- Timeouts bound the effect of stalled tooling.
- Mocked unit tests should not start unused infrastructure services.
- Local success and hosted-runner success are distinct forms of evidence.
- The first pull request is part of validating a new CI workflow.
