# Projects

A project represents a set of application secrets stored in a restic repository.

## Restic repository settings

Each project is defined with the settings required to connect to a restic repository over an S3-compatible backend:

- [x] `Name` — project display name (unique)
- [x] `Description` — optional free text
- [x] `S3 Endpoint` — hostname of the S3-compatible endpoint
- [x] `S3 Bucket` — bucket name
- [x] `Repository Prefix` — path prefix inside the bucket (defaults to the project name slugified when empty)
- [x] `S3 Region` — optional, passed to restic as `s3.region`
- [x] `S3 Bucket Lookup` — optional, passed to restic as `s3.bucket-lookup` (defaults to `dns`)
- [x] `S3 Access Key ID` — sensitive
- [x] `S3 Secret Access Key` — sensitive
- [x] `Restic Password` — repository encryption password, sensitive

## Lifecycle

- [x] Projects can be created by admins
- [x] Project names are unique; creation answers HTTP 409 `PROJECT_NAME_CONFLICT` for a duplicate
- [x] A project cannot reuse the repository target (normalized endpoint, bucket and prefix) of another project: creation answers HTTP 409 `PROJECT_TARGET_CONFLICT` naming the existing project. Names that slugify to the same default prefix (`My App` / `my-app`) therefore collide
- [x] Name and repository-target uniqueness are checked under a cross-replica creation lock, so concurrent creations cannot both claim a target
- [x] Existing projects are never modified: their stored prefix and repository URL are unchanged by these rules
- [x] Projects can be deleted by admins (deleting also deletes the project secrets from the application database; the restic repository is left untouched)
- [x] Project deletion and the deletion of all its secrets run in one database transaction: a failed deletion leaves the project and its secrets intact. A `ON DELETE CASCADE` foreign key backs the guarantee (enforced on SQLite too) and the migration removes legacy orphan secrets
- [x] Deleting a project also removes its access scope from the stored user records (best effort: a failed prune never fails the completed deletion)
- [x] Deleting a project forgets its cached sync status (cache, in-flight run and generation entries)
- [x] A project's access scope reaches every replica: immediately on the replica that created or deleted it, and within 30 seconds elsewhere (documented multi-replica refresh window)
- [x] Projects can never be updated: settings are immutable after creation

## Setup confidence

- [x] The create-project dialog offers a read-only "Test connection" action: it validates the S3 endpoint, bucket and credentials and the restic password by invoking restic without writing to the repository
- [x] The connection test reports "repository is empty (it will be initialized on the first push)" when the repository does not exist yet, "N snapshots found" when it is reachable, or a clear error message when the credentials or the endpoint are wrong
- [x] The connection test also returns non-blocking warnings: the normalized repository target is already used by another project, and the repository already contains snapshots that cannot be correlated with the project (likely a wrong prefix)
- [x] The connection test is limited in time so an unreachable endpoint cannot hang the dialog indefinitely
- [x] Before creation, a confirmation summary step shows the settings that were entered (secret key and restic password masked) and warns that the settings cannot be changed after creation
- [x] Project settings remain immutable: a mistake is corrected by deleting and re-creating the project, which the test and review steps aim to make rare

## Synchronization lifecycle

- [x] Pull, push, snapshot restore, discard and their previews are serialized per project: an in-process queue wraps the whole operation, and the short database sections (compare-and-swap, replacement, sync state) take a PostgreSQL advisory lock when `DATABASE_TYPE=postgres`, so independent replicas cannot interleave them; SQLite deployments stay single-replica
- [x] Every restic invocation of a synchronization (snapshots, restore, backup, init) is bounded by a configurable timeout (`RESTIC_TIMEOUT_*`); on expiry the process is terminated (SIGTERM, then SIGKILL after `RESTIC_KILL_GRACE_MS`) and the API answers HTTP 504
- [x] A client disconnect aborts the restic process of its request; the project lock and status-cache slots are released on success, error and timeout, and an aborted status run is never cached
- [x] The project status list is served from a per-project stale-while-revalidate cache (`SYNC_STATUS_CACHE_TTL_MS`, default 30 s) with one run per project at a time and at most three concurrent runs per instance
- [x] `GET /api/projects/status` answers within `SYNC_STATUS_REQUEST_DEADLINE_MS` (default 5 s): projects not ready in time keep the existing `{error:true}` marker, so the response is partial instead of unbounded
- [x] Waiting status requests are capped by `SYNC_STATUS_MAX_WAITERS` (default 100); excess requests answer HTTP 503 `STATUS_QUEUE_FULL`
- [x] Snapshot history is paginated with `limit` (default 50, maximum 200) and a `before` cursor, answering `{snapshots, hasMore, nextBefore}`; invalid input answers HTTP 400
- [x] Snapshot recency is compared as parsed timestamps (epoch milliseconds, so timezone offsets and sub-second precision count), not as strings; an unparsable time sorts as older, and the snapshot id breaks exact ties
- [x] Project deletion takes the project write lock, so it cannot interleave with a synchronization or a secret write; the deletion and its secret cascade remain one transaction, and a request that lost the race answers 404
- [x] The project transport never exposes the synchronized content hash; it is used server-side only

## Visibility

- [x] Admins see all projects
- [x] Regular users only see the projects they have been granted access to
- [x] Admin visibility is resolved from the live database role, not from the session token: a demoted admin immediately loses cross-project access
- [x] Users without access to any project see an empty list
- [x] Project-scoped routes authorize the caller before loading the project: a caller without access receives `403` for both existing and missing project ids (no existence oracle), while admins still receive `404` for a missing project

Last spec review: 2026-12-03
