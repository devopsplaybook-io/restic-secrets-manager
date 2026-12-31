# Technologies

## Server

- TypeScript
- Fastify 5 (REST API)
- `@devopsplaybook.io/common-utils` (config, database facade, authentication, users management, cross-device login codes, OTel context); since 2.25 database calls follow the `parented` telemetry policy by default — a span is emitted per call only with a request parent, while slow (`DB_TELEMETRY_SLOW_THRESHOLD_MS`, default 50 ms) or failing parentless calls produce a backdated root span (`DB_TELEMETRY_MODE` `all` restores one span per call, `off` disables them)
- `@fastify/rate-limit` (login and session-refresh throttling, `429` + `Retry-After`)
- `@devopsplaybook.io/otel-utils-fastify` (OpenTelemetry request hooks)
- SQLite via `better-sqlite3` (default) with optional PostgreSQL support; schema migrations (database version 13) include `users.tokenVersion` for session revocation, `secrets.version` for optimistic concurrency, a cascading `secrets.projectId → projects.id` foreign key (SQLite foreign-key enforcement is enabled after the migrations) and the `users_login_codes` table (hashed, single-use cross-device login codes) with its rotation-grace `previousCodeHash` partial index
- Secret updates use a single conditional `UPDATE ... WHERE version = ?` (version incremented in the same statement), which is atomic on both database types
- `restic` CLI invoked for pull/push operations against S3-compatible repositories, through a `spawn` runner with per-operation timeouts, SIGTERM→SIGKILL escalation and AbortSignal support for client disconnects
- PostgreSQL advisory locks (via the common-utils database facade) serializing synchronization operations per project across replicas and project creation/name-target checks; SQLite deployments stay single-replica
- `config.json` is watched and reloaded in place: the restic timeouts and kill grace, `TMP_DIR` (for operations started after the reload), the sync notifications settings and `SYNC_STATUS_CACHE_TTL_MS`/`SYNC_STATUS_REQUEST_DEADLINE_MS`/`SYNC_STATUS_MAX_WAITERS` (applied to the next status requests) apply without a restart; all other settings (port, `TRUST_PROXY`, CORS, database, JWT/auth, OTel exporters) are applied at startup
- Jest with `@swc/jest` and `oxlint` for unit tests and linting on the server

## Web

- Nuxt 4 (SPA mode, SSR disabled)
- Pinia for state management
- Pico CSS + Bootstrap Icons
- `@vite-pwa/nuxt` for PWA support
- Axios for API calls, `jwt-decode` for token inspection
- `@devopsplaybook.io/common-web` login-code service and components (`LoginCodeService`, `LoginWithCodeCard`, `AuthorizeDeviceCard`, `LoginCodeInput`) for cross-device login with a code
- Vitest for unit tests (page logic extracted into tested utilities), ESLint (typescript-eslint) for linting
- CSS Grid preferred for layout

## Proxy (dev only)

- Traefik 3.7.17, downloaded by `restic-secrets-manager-proxy/start.sh` from the pinned GitHub release and verified against the release `sha256` checksum before extraction; Linux `amd64`/`arm64` only
- Dashboard/API bound to `127.0.0.1:9091` (unauthenticated, loopback-only); routes on port `9999`

## Packaging

- Single Docker image (node:26-alpine) including the `restic` binary, serving the API and the generated web assets
- Static assets are served as immutable; the SPA entry files (`index.html`, `sw.js`, `manifest.webmanifest`) are always revalidated so upgrades are picked up without stale-build chunk errors
- GitHub Actions CI reusing the shared devopsplaybook.io workflows: build/lint/test of the server and web apps, the immutable PR-image promotion, and the shared dependency-audit gate (`npm audit --omit=dev`; unallowlisted high/critical production advisories fail, dev-only advisories are reported, accepted exceptions live in `.github/audit-allowlist.json` with an owner and expiry date). As of 2026-12-31 both production trees report no high or critical advisories (2 moderate server, 8 moderate web): the server pins a scoped npm `overrides` entry (`@fastify/static` → `glob ^14.0.9`, which brings the fixed `minimatch` 11.x) until `@fastify/static` widens its own `glob` range, the web app pins `tar ^8.2.3` / `minimatch ^11.0.33` and refreshes `node-forge` to 1.7.0 within `listhen`'s own `^1.4.0` range, and `.github/audit-allowlist.json` is empty. The remaining moderates are `glob` findings whose only `npm audit` fix is a downgrade, and the other dev/build-only advisories stay informational
- The application release version is the root `package.json` version: it drives the Docker image tag and is the version the server reports (OpenTelemetry service version) both in development and in the container; `VERSION` still overrides it per `ConfigBase`
- Container hardening: the image runs as non-root (uid/gid `10001`) with `exec` in the entrypoint so SIGTERM reaches Node and Fastify drains in-flight requests; the Kubernetes base deployment adds `runAsNonRoot`, `fsGroup`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, `seccompProfile: RuntimeDefault`, a read-only root filesystem and a memory-backed `emptyDir` for `TMP_DIR`/`RESTIC_CACHE_DIR`; the Compose example mirrors the non-root user, read-only root, dropped capabilities and `/tmp` tmpfs
- HTTP security headers on every response: `Content-Security-Policy` (inline Nuxt bootstrap pinned by sha256 hashes, no `unsafe-inline` for scripts; `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY`
- restic child processes receive a minimal allowlisted environment (process, proxy/CA and `AWS_*`/`RESTIC_*` variables plus the project credentials), never the whole server environment, so JWT, database and notification credentials are not exposed
- `TRUST_PROXY` is `false` in the base manifests and only enabled by the opt-in Ingress overlay when the controller overwrites `X-Forwarded-For`

Last spec review: 2026-12-31
