# restic-secrets-manager — Agent Instructions

## Specifications

### Spec files are the source of truth

Specifications are defined in [docs/specs/](docs/specs/). Each spec file embeds its own implementation status using inline markers:

- `[x]` = Implemented
- `[~]` = Partially implemented
- `[ ]` = Not yet implemented
- `[NEEDS CLARIFICATION: ...]` = Ambiguity that needs user input before proceeding

When starting any development task, read all spec files first. Items marked `[ ]` are what needs to be built. Items marked `[x]` are already done. Items marked `[NEEDS CLARIFICATION]` signal incomplete requirements that need user input before proceeding.

### Development workflow

#### Before starting

1. Read all spec files in `docs/specs/`
2. Identify items marked `[ ]` — these are what needs to be built
3. Identify items marked `[~]` — these are partially implemented, check what remains
4. Identify any `[NEEDS CLARIFICATION: ...]` markers — flag these to the user before proceeding
5. Review items marked `[x]` for context on existing patterns

#### During implementation

1. Build features exactly matching spec requirements
2. For each ambiguity encountered, use `[NEEDS CLARIFICATION]` to flag it rather than guessing
3. Follow existing patterns from what is already marked `[x]`

#### After implementation

1. Change `[ ]` to `[x]` (or `[~]` for partial implementation)
2. Update the "Last spec review" date in the footer to the current date
3. Run automated checks (tests, build, lint) — see Post-Change Validation for project-specific commands
4. Verify the implementation against the relevant spec file

### Anti-patterns awareness

- **Specification Theater**: Specs must be living documents actively used in the workflow, not static documents no one references
- **Spec-Implementation Drift**: Always update markers immediately after implementation to keep specs and code aligned
- **Implementation Detail Leakage**: Specs focus on WHAT users need, not HOW to implement it
- **Speculative Features**: Only implement what is specified

## Project Structure

```
restic-secrets-manager/
  restic-secrets-manager-proxy/       # Traefik reverse proxy (routing, dev only)
  restic-secrets-manager-server/      # Fastify API server (TypeScript)
    src/                              # TypeScript source
    config.json                       # Server configuration
    sql/                              # SQL migrations (sqlite + postgres)
  restic-secrets-manager-web/         # Nuxt SPA frontend
  docs/
    dev/                              # Development scripts
    deployments/                      # Deployment examples
    specs/                            # Application specifications (with inline [x]/[ ] status markers)
```

## Coding Conventions

### Server (`restic-secrets-manager-server/`)

- **Language**: TypeScript
- **Framework**: Fastify
- **Database**: SQLite via `better-sqlite3` (with optional PostgreSQL support)
- **Libraries**: `@devopsplaybook.io/common-utils`, `@devopsplaybook.io/otel-utils-fastify`
- **Build**: `tsc` (compiles `src/` to `dist/`, plus spec type-check via `tsconfig.spec.json`) with TypeScript 7
- **Dev mode**: `tsx watch` (hot-reload)
- **Tests**: Jest with `@swc/jest`, files named `*.spec.ts` alongside source
- **Linting**: oxlint
- **Config**: Loaded from `config.json`, overridable via environment variables (`ConfigBase`); the file watcher reloads it in place and applies the restic timeouts and kill grace, `SYNC_STATUS_*`, `TMP_DIR` (for operations started after the reload) and the notification settings without a restart — all other settings need a restart
- **Version**: `VERSION` is the root `package.json` version (`ResolveAppVersion` in `src/Config.ts`), resolved in both the dev (`../..`) and container (`..`, next to `dist`) layouts; `VERSION` env/config still overrides it
- **Sessions**: JWT validity is 1 hour by default and sessions are never auto-renewed. This is a documented exception in the [session policy](https://github.com/devopsplaybook-io/common-utils/blob/main/docs/auth-session-policy.md) (`3600`, fewer than the 1-hour sliding default for user-facing apps, no renewal, cap field unused); `Config.spec.ts` asserts the literal `3600` after `reload()`
- **Secrets handling**: restic credentials are per-project settings; never log sensitive values

### Web (`restic-secrets-manager-web/`)

- **Framework**: Nuxt 4 (SSR disabled, SPA mode)
- **State management**: Pinia stores in `stores/` directory
- **UI library**: `@picocss/pico` for base styling, `bootstrap-icons` for icons
- **Layout preference**: **CSS Grid is strongly preferred over Flexbox** for UI layout. Use `display: grid` with `grid-template-columns`, `grid-template-areas`, etc. for page layouts, card arrangements, form sections, and any multi-column/multi-row composition. Reserve `display: flex` for simple one-dimensional alignments (e.g., centering content, inline button rows, single-axis item lists with `align-items`/`justify-content`).
- **PWA**: Enabled via `@vite-pwa/nuxt`, manifest configured in `nuxt.config.ts`
- **API calls**: Axios for HTTP requests to the backend API
- **Generating**: `nuxt generate` produces static output in `.output/public/`

### Proxy (`restic-secrets-manager-proxy/`)

- **Traefik 3.7.17** (pinned) for local development reverse proxy; `start.sh` downloads the official release on first run (Linux amd64/arm64) and verifies it against `traefik_v3.7.17_checksums.txt` before extracting — never bypass the checksum
- Routes: web UI on port 3000, API on port 8080, proxy listens on port 9999
- The API/dashboard is unauthenticated and bound to `127.0.0.1:9091` (loopback) only; never expose it on another interface without authentication
- Only used in development; production uses the all-in-one container. See `restic-secrets-manager-proxy/README.md`.

### Docker

- Multi-stage build: builder stage compiles server + generates web, runtime stage uses `node:26-alpine`
- Runtime image includes the `restic` binary
- Single container serves both API and static web files
- The **root `package.json`** is the application release version: it drives the image tag and is copied next to `dist` so the server reports the same version in development and in the container; keep it the only release-version source
- Application title ("Restic Secrets Manager") is hardcoded in `restic-secrets-manager-web/nuxt.config.ts` (browser tab and PWA manifest)

## CI/CD

GitHub Actions workflows are defined in `.github/workflows/`, reusing shared workflows from `devopsplaybook-io/common-utils`:

- **`main-build.yml`**: On push to `main`. Promotes the PR-validated image to the release tags and runs the shared dependency audit (`audit_enabled: true`).
- **`pr-check.yml`**: On PR to `main`. Runs build/lint/test for the server and the web app through the shared PR workflow, builds & pushes the immutable `beta-pr-<N>` Docker image, runs the shared dependency audit gate, and — once every check has passed — points the shared `beta` tag at that same image (the Kubernetes deployment tracks `beta`; a rollout restart runs the PR change before the merge). The merge build still promotes `beta-pr-<N>` to the release tags.
- **Dependency audit**: the shared gate fails on unallowlisted high/critical *production* advisories (`npm audit --omit=dev`) and reports dev/build-only advisories without failing. Accepted exceptions must be time-boxed in `.github/audit-allowlist.json` (`id`, `package`, `scope` `runtime|dev`, `reason`, `owner`, `expires`); never silence an advisory by weakening a check. Both production trees report 0 high/critical advisories (checked 2026-12-31; 2 moderate server, 8 moderate web): the server carries a scoped `overrides` entry (`@fastify/static` → `glob ^14.0.9`, which brings the fixed `minimatch` 11.x and `@isaacs/nonrecursive-glob-match` 1.1.15) until `@fastify/static` widens its own range, and the web app carries scoped `overrides` (`tar ^8.2.3`, `minimatch ^11.0.33`) plus a lockfile refresh of `node-forge` to 1.7.0 inside `listhen`'s own `^1.4.0` range, keeping the Nuxt build toolchain free of high/critical advisories that npm flags as production through `@devopsplaybook.io/common-web`'s `nuxt` peer dependency. The remaining web/server moderates are `glob` findings whose only `npm audit` "fix" is a downgrade (`nuxt` 4.1.3, `@fastify/static` 7.0.4), so they stay and are informational. The allowlist is empty.

Secrets required in GitHub repository:

- `DOCKER_HUB_USERNAME` - Docker Hub username
- `DOCKER_HUB_ACCESS_TOKEN` - Docker Hub access token
- `QUALITY_DASHBOARD_URL` - Quality Dashboard URL (optional)
- `QUALITY_DASHBOARD_TOKEN` - Quality Dashboard token (optional)

## Post-Change Validation

Refer to the **After implementation** workflow above for the standard validation sequence. The project-specific commands for running checks are:

- **Server update**: Run `npm run test`, `npm run build`, and `npm run lint` in `restic-secrets-manager-server/`. Also update unit tests: remove unused tests and add new coverage for new code.
- **Web update**: Run `npm run build` (or `npm run generate`) in `restic-secrets-manager-web/`
- **Container and security checklist** (changes touching the image, deployment manifests, HTTP layer, restic invocations or error handling):
  - [ ] Non-root runtime: image `USER` and manifests use uid/gid `10001`; `runAsNonRoot`, dropped capabilities, `allowPrivilegeEscalation: false`.
  - [ ] Read-only root filesystem; `TMP_DIR` and `RESTIC_CACHE_DIR` on a memory-backed tmpfs/`emptyDir`, never node disk.
  - [ ] `entrypoint.sh` keeps `exec` so SIGTERM reaches Node.
  - [ ] restic children get the minimal allowlisted environment, never `process.env`.
  - [ ] Security headers (`Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`) still sent; secret responses excluded from compression.
  - [ ] `TRUST_PROXY=true` only behind a trusted proxy/ingress that overwrites `X-Forwarded-For`.
  - [ ] Unexpected sync errors return a generic 500 with a correlation id (no raw internal message).
  - [ ] No new OpenTelemetry metric without explicit approval.
