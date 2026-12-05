import * as childProcess from "child_process";
import * as os from "os";
import { Project } from "../model/Project";
import { ResticSyncError } from "./ResticErrors";
import {
  CONNECTION_TEST_TIMEOUT_MS,
  DEFAULT_RESTIC_TIMEOUTS,
  ResticTimeouts,
} from "./ResticTimeouts";

export interface ResticCommandResult {
  // number for an exit code, string for a spawn error code (e.g. "ENOENT")
  code: number | string;
  stdout: string;
  stderr: string;
  /** True when the invocation was killed after its timeout. */
  timedOut?: boolean;
  /** True when the invocation was killed because the request aborted. */
  aborted?: boolean;
  /** True when the output exceeded its cap and the invocation was stopped. */
  truncated?: boolean;
}

export interface ResticRunOptions {
  /** Kills the restic process after this many milliseconds. */
  timeoutMs?: number;
  /** Delay between SIGTERM and SIGKILL when the process must be stopped. */
  killGraceMs?: number;
  /** Aborts (SIGTERM then SIGKILL) the invocation when the signal fires. */
  signal?: AbortSignal;
  /** Maximum bytes buffered per output stream before the run is stopped. */
  maxOutputBytes?: number;
}

export type ResticRunner = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
  options?: ResticRunOptions,
) => Promise<ResticCommandResult>;

// Per-stream cap: stdout and stderr can buffer ~100 MB worst case together,
// which together with the 256 Mi memory-backed /tmp stays inside the 500Mi
// container limit of the deployment. Exceeding a cap stops the process and
// surfaces an explicit error; snapshot listings use the lower
// MAX_SNAPSHOTS_OUTPUT_BYTES.
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
const DEFAULT_KILL_GRACE_MS = 5_000;

/**
 * Variables a restic process may inherit from the server environment:
 * process basics, proxy and CA configuration. Every `AWS_*` and `RESTIC_*`
 * variable is also kept so cache, proxy and credential settings configured
 * at the image level keep working. Everything else (JWT key, database and
 * notification credentials, ...) must never reach a restic child.
 */
const RESTIC_ENV_ALLOWLIST = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);

const DEFAULT_PATH =
  "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/**
 * Minimal environment for restic invocations: an allowlist of process,
 * proxy and CA variables plus the configured `AWS_*`/`RESTIC_*` settings,
 * overwritten by the project credentials. The server environment is never
 * spread wholesale, so unrelated secrets cannot leak to a child process.
 */
export function buildResticEnv(
  project: Project,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) {
      continue;
    }
    if (
      RESTIC_ENV_ALLOWLIST.has(key) ||
      key.startsWith("AWS_") ||
      key.startsWith("RESTIC_")
    ) {
      env[key] = value;
    }
  }
  if (!env.PATH) {
    env.PATH = DEFAULT_PATH;
  }
  if (!env.HOME) {
    env.HOME = os.tmpdir();
  }
  env.AWS_ACCESS_KEY_ID = project.s3AccessKeyId;
  env.AWS_SECRET_ACCESS_KEY = project.s3SecretAccessKey;
  env.RESTIC_PASSWORD = project.resticPassword;
  env.RESTIC_REPOSITORY = project.repositoryUrl();
  return env;
}

/**
 * Snapshot listings are parsed as a whole and served by the history and
 * status hot paths: their output is capped lower than other operations so a
 * huge repository cannot pressure the container's 500Mi memory limit.
 * Exceeding the cap is reported as an error, never as truncated data.
 */
export const MAX_SNAPSHOTS_OUTPUT_BYTES = 10 * 1024 * 1024;

const SNAPSHOT_OUTPUT_LIMIT_MESSAGE =
  `restic snapshot listing output exceeded the ${
    MAX_SNAPSHOTS_OUTPUT_BYTES / (1024 * 1024)
  } MB limit; reduce the repository history or raise MAX_SNAPSHOTS_OUTPUT_BYTES`;

function snapshotOutputLimitError(): Error {
  return new Error(SNAPSHOT_OUTPUT_LIMIT_MESSAGE);
}

/**
 * Default runner: spawns the restic binary and bounds it in time. On timeout
 * or abort the process receives SIGTERM and, if it has not exited after the
 * kill grace, SIGKILL: no restic process is left behind. When signalling is
 * not permitted by the runtime (kill answers EACCES), the run still settles
 * with its timeout/abort outcome instead of hanging or throwing.
 */
export function defaultResticRunner(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
  options: ResticRunOptions = {},
): Promise<ResticCommandResult> {
  return new Promise((resolve) => {
    // Never spawn for an already-aborted request: there is no consumer left
    // and the process could not even be signalled on restricted runtimes.
    if (options.signal?.aborted) {
      resolve({ code: 1, stdout: "", stderr: "", aborted: true });
      return;
    }

    const child = childProcess.spawn(command, args, {
      env,
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let aborted = false;
    let truncated = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const maxOutputBytes =
      options.maxOutputBytes && options.maxOutputBytes > 0
        ? options.maxOutputBytes
        : MAX_OUTPUT_BYTES;

    const clearTimers = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (killTimer) {
        clearTimeout(killTimer);
      }
    };

    const settle = (code: number | string) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimers();
      options.signal?.removeEventListener("abort", onAbort);
      // A child we gave up signalling must not keep buffering into this run.
      if (child.exitCode === null && child.signalCode === null) {
        child.stdout?.removeAllListeners();
        child.stderr?.removeAllListeners();
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      }
      resolve({ code, stdout, stderr, timedOut, aborted, truncated });
    };

    const signalChild = (signal: NodeJS.Signals): boolean => {
      try {
        return child.kill(signal);
      } catch {
        // Some sandboxed runtimes deny signalling child processes.
        return false;
      }
    };

    // Returns false when the process cannot be signalled at all.
    const terminate = (): boolean => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return true;
      }
      if (!signalChild("SIGTERM")) {
        // None of the signals will be permitted: give the caller its outcome
        // instead of waiting forever for a process we cannot stop.
        return signalChild("SIGKILL");
      }
      if (!killTimer) {
        killTimer = setTimeout(
          () => {
            if (child.exitCode === null && child.signalCode === null) {
              signalChild("SIGKILL");
            }
          },
          options.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
        );
        killTimer.unref?.();
      }
      return true;
    };

    // Stops the child for the given outcome, settling immediately when the
    // process cannot be signalled.
    const stopFor = (mark: () => void) => {
      if (settled) {
        return;
      }
      mark();
      if (!terminate()) {
        settle(1);
      }
    };

    const onAbort = () => {
      stopFor(() => {
        aborted = true;
      });
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const timeoutTimer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            stopFor(() => {
              timedOut = true;
            });
          }, options.timeoutMs)
        : undefined;
    timeoutTimer?.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (truncated || settled) {
        return;
      }
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxOutputBytes) {
        // Never hand truncated output to a parser: stop the process and let
        // the caller surface an explicit error.
        stopFor(() => {
          truncated = true;
        });
        return;
      }
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (truncated || settled) {
        return;
      }
      stderrBytes += chunk.length;
      if (stderrBytes > maxOutputBytes) {
        stopFor(() => {
          truncated = true;
        });
        return;
      }
      stderr += chunk.toString();
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      settle(error.code ?? 1);
    });
    child.on("close", (code, signal) => {
      settle(code ?? (signal ? 1 : 0));
    });
  });
}

export interface ResticSnapshot {
  id: string;
  time: string;
  [key: string]: any;
}

export interface ResticConnectionTestResult {
  status: "empty" | "ok" | "error";
  snapshotCount?: number;
  latestSnapshotTime?: string;
  /** Sanitized error message when the status is "error". */
  message?: string;
}

export { CONNECTION_TEST_TIMEOUT_MS };

/**
 * Orders two snapshots by instant: the RFC 3339 time is parsed to epoch
 * milliseconds so mixed UTC offsets and sub-second precision are compared
 * numerically, not lexicographically. A missing/unparsable time is older
 * than any valid time; identical instants are tie-broken by snapshot id
 * (ascending) so the order is deterministic and the greatest id wins.
 */
export function compareSnapshots(a: ResticSnapshot, b: ResticSnapshot): number {
  const timeA = parseSnapshotTime(a.time);
  const timeB = parseSnapshotTime(b.time);
  if (timeA === null && timeB === null) {
    return compareIds(a.id, b.id);
  }
  if (timeA === null) {
    return -1;
  }
  if (timeB === null) {
    return 1;
  }
  if (timeA !== timeB) {
    return timeA < timeB ? -1 : 1;
  }
  return compareIds(a.id, b.id);
}

function parseSnapshotTime(time: unknown): number | null {
  if (typeof time !== "string" || time.length === 0) {
    return null;
  }
  const parsed = Date.parse(time);
  return Number.isNaN(parsed) ? null : parsed;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Returns the most recent snapshot of the list (by snapshot instant, with a
 * deterministic id tie-break), or null when the list is empty.
 */
export function latestSnapshot(
  snapshots: ResticSnapshot[],
): ResticSnapshot | null {
  if (snapshots.length === 0) {
    return null;
  }
  return snapshots.reduce((latest, current) =>
    compareSnapshots(current, latest) > 0 ? current : latest,
  );
}

/**
 * Snapshot id reported by the summary line of `restic backup --json`, when
 * present. Status lines are ignored.
 */
export function parseBackupSnapshotId(stdout: string): string | null {
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
      continue;
    }
    let message: any;
    try {
      message = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (
      message?.message_type === "summary" &&
      typeof message.snapshot_id === "string" &&
      message.snapshot_id.length > 0
    ) {
      return message.snapshot_id;
    }
  }
  return null;
}

/**
 * Thin wrapper around the restic CLI for one project repository.
 * Every operation is bounded by its configured timeout; timeouts are mapped
 * to a 504 and client disconnects to a 499. Credentials are passed via
 * environment variables and are never logged.
 */
export class ResticClient {
  private project: Project;
  private runner: ResticRunner;
  private timeouts: ResticTimeouts;
  private signal?: AbortSignal;

  constructor(
    project: Project,
    runner: ResticRunner = defaultResticRunner,
    timeouts: ResticTimeouts = DEFAULT_RESTIC_TIMEOUTS,
    signal?: AbortSignal,
  ) {
    this.project = project;
    this.runner = runner;
    this.timeouts = timeouts;
    this.signal = signal;
  }

  /** Environment for restic invocations (credentials never logged). */
  public env(): NodeJS.ProcessEnv {
    return buildResticEnv(this.project);
  }

  /** Base arguments shared by all restic invocations. */
  public baseArgs(): string[] {
    const args = ["-r", this.project.repositoryUrl()];
    args.push("-o", `s3.bucket-lookup=${this.project.s3BucketLookup || "dns"}`);
    if (this.project.s3Region && this.project.s3Region.trim().length > 0) {
      args.push("-o", `s3.region=${this.project.s3Region.trim()}`);
    }
    return args;
  }

  public async run(
    args: string[],
    cwd?: string,
    options?: ResticRunOptions,
  ): Promise<ResticCommandResult> {
    return this.runner("restic", args, this.env(), cwd, options);
  }

  /**
   * Runs an operation with its timeout, kill grace and abort signal, and
   * maps timeouts (504) and client disconnects (499) to sync errors.
   */
  private async runOperation(
    args: string[],
    timeoutMs: number,
    label: string,
    cwd?: string,
    maxOutputBytes?: number,
  ): Promise<ResticCommandResult> {
    const result = await this.run(args, cwd, {
      timeoutMs,
      killGraceMs: this.timeouts.killGraceMs,
      signal: this.signal,
      ...(maxOutputBytes ? { maxOutputBytes } : {}),
    });
    if (result.timedOut) {
      throw new ResticSyncError(
        `The restic ${label} timed out after ${Math.round(timeoutMs / 1000)} seconds: the repository endpoint may be unreachable`,
        504,
      );
    }
    if (result.aborted) {
      throw new ResticSyncError(
        `The restic ${label} was cancelled because the client disconnected`,
        499,
      );
    }
    return result;
  }

  /**
   * Read-only check of the repository settings: runs `snapshots --json`
   * with a time limit and classifies the outcome as an empty repository,
   * a reachable repository (with its snapshot count) or a failure.
   */
  public async testConnection(): Promise<ResticConnectionTestResult> {
    const timeoutMs = this.timeouts.connectionTestMs;
    const result = await this.run(
      [...this.baseArgs(), "snapshots", "--json"],
      undefined,
      {
        timeoutMs,
        killGraceMs: this.timeouts.killGraceMs,
        signal: this.signal,
        maxOutputBytes: MAX_SNAPSHOTS_OUTPUT_BYTES,
      },
    );
    if (result.truncated) {
      return {
        status: "error",
        message: SNAPSHOT_OUTPUT_LIMIT_MESSAGE,
      };
    }
    if (result.timedOut) {
      return {
        status: "error",
        message: `The connection test timed out after ${timeoutMs / 1000} seconds: the endpoint may be unreachable`,
      };
    }
    if (result.aborted) {
      return {
        status: "error",
        message: "The connection test was cancelled because the client disconnected",
      };
    }
    if (result.code === 0) {
      let snapshots: ResticSnapshot[];
      try {
        snapshots = JSON.parse(result.stdout) as ResticSnapshot[];
      } catch {
        return {
          status: "error",
          message: "Unable to parse restic snapshots output",
        };
      }
      const latest = latestSnapshot(snapshots);
      return {
        status: "ok",
        snapshotCount: snapshots.length,
        latestSnapshotTime: latest ? latest.time : undefined,
      };
    }
    if (isRepoNotInitialized(result)) {
      return { status: "empty" };
    }
    return { status: "error", message: sanitizeResticError(result) };
  }

  /** True when the repository is initialized (has a config). */
  public async repoInitialized(): Promise<boolean> {
    const result = await this.runOperation(
      [...this.baseArgs(), "snapshots", "--json"],
      this.timeouts.snapshotsMs,
      "repository check",
      undefined,
      MAX_SNAPSHOTS_OUTPUT_BYTES,
    );
    if (result.truncated) {
      throw snapshotOutputLimitError();
    }
    if (result.code === 0) {
      return true;
    }
    if (isRepoNotInitialized(result)) {
      return false;
    }
    throw new Error(
      `Unable to access the restic repository: ${sanitizeResticError(result)}`,
    );
  }

  public async init(): Promise<void> {
    const result = await this.runOperation(
      [...this.baseArgs(), "init"],
      this.timeouts.initMs,
      "repository initialization",
    );
    if (result.code !== 0 && !isRepoAlreadyInitialized(result)) {
      throw new Error(
        `Unable to initialize the restic repository: ${sanitizeResticError(result)}`,
      );
    }
  }

  /** List all snapshots of the repository ([] when the repo is not initialized). */
  public async snapshots(): Promise<ResticSnapshot[]> {
    const result = await this.runOperation(
      [...this.baseArgs(), "snapshots", "--json"],
      this.timeouts.snapshotsMs,
      "snapshot listing",
      undefined,
      MAX_SNAPSHOTS_OUTPUT_BYTES,
    );
    if (result.truncated) {
      throw snapshotOutputLimitError();
    }
    if (result.code !== 0) {
      if (isRepoNotInitialized(result)) {
        return [];
      }
      throw new Error(
        `Unable to list restic snapshots: ${sanitizeResticError(result)}`,
      );
    }
    return parseSnapshotsOutput(result.stdout);
  }

  /**
   * Look up one exact snapshot (full id) of the repository.
   * Returns null when restic does not know the id.
   */
  public async snapshot(id: string): Promise<ResticSnapshot | null> {
    const result = await this.runOperation(
      [...this.baseArgs(), "snapshots", id, "--json"],
      this.timeouts.snapshotsMs,
      "snapshot lookup",
      undefined,
      MAX_SNAPSHOTS_OUTPUT_BYTES,
    );
    if (result.truncated) {
      throw snapshotOutputLimitError();
    }
    if (result.code !== 0) {
      return null;
    }
    const snapshots = parseSnapshotsOutput(result.stdout);
    return snapshots.find((snapshot) => snapshot.id === id) || null;
  }

  /**
   * Back up the given directory (must be run with cwd set to it).
   * Returns the id of the snapshot reported by `restic backup --json`
   * (summary line), or null when the output carries no summary id.
   */
  public async backup(dir: string, pushedBy?: string): Promise<string | null> {
    const args = [
      ...this.baseArgs(),
      "backup",
      "--group-by",
      "paths",
      "--tag",
      "restic-secrets-manager",
    ];
    const pusherTag = sanitizePusherTag(pushedBy);
    if (pusherTag) {
      args.push("--tag", `pushed-by:${pusherTag}`);
    }
    args.push("--json", ".");
    const result = await this.runOperation(
      args,
      this.timeouts.backupMs,
      "backup",
      dir,
    );
    if (result.code !== 0) {
      throw new Error(
        `Unable to push secrets to the restic repository: ${sanitizeResticError(result)}`,
      );
    }
    return parseBackupSnapshotId(result.stdout);
  }

  /** Restore a pinned snapshot (exact id) into the target directory. */
  public async restore(snapshotId: string, target: string): Promise<void> {
    const result = await this.runOperation(
      [...this.baseArgs(), "restore", snapshotId, "--target", target],
      this.timeouts.restoreMs,
      "restore",
    );
    if (result.code !== 0) {
      throw new Error(
        `Unable to restore secrets from the restic repository: ${sanitizeResticError(result)}`,
      );
    }
  }
}

function parseSnapshotsOutput(stdout: string): ResticSnapshot[] {
  try {
    return JSON.parse(stdout) as ResticSnapshot[];
  } catch {
    throw new Error("Unable to parse restic snapshots output");
  }
}

/**
 * Detects the "repository does not exist / not initialized" condition,
 * which restic reports with exit code 10 or a config-file error message.
 */
export function isRepoNotInitialized(result: ResticCommandResult): boolean {
  if (result.code === 10) {
    return true;
  }
  const output = `${result.stderr}\n${result.stdout}`.toLowerCase();
  return (
    output.includes("unable to open config file") ||
    output.includes("is there a repository at the following location") ||
    output.includes("does not exist")
  );
}

/** Detects "a repository already exists" during init. */
export function isRepoAlreadyInitialized(result: ResticCommandResult): boolean {
  const output = `${result.stderr}\n${result.stdout}`.toLowerCase();
  return (
    output.includes("already initialized") || output.includes("already exists")
  );
}

/**
 * Extracts a user-safe error message from a restic failure.
 * Restic error output does not contain credentials (they are passed via
 * environment variables), only the last error lines are surfaced.
 */
export function sanitizeResticError(result: ResticCommandResult): string {
  const output = `${result.stderr}\n${result.stdout}`.trim();
  if (output.length === 0) {
    return `restic exited with code ${result.code}`;
  }
  const lines = output.split("\n").filter((l) => l.trim().length > 0);
  return lines.slice(-10).join(" ").substring(0, 1000);
}

/**
 * Restic tags cannot contain commas or whitespace (they are list
 * separators and are normalized away): they are replaced with dashes and
 * the result is trimmed and capped to 100 characters. An empty result
 * means no pusher tag should be added.
 */
export function sanitizePusherTag(pushedBy?: string): string {
  if (!pushedBy) {
    return "";
  }
  const sanitized = pushedBy
    .replace(TAG_SEPARATOR_PATTERN, "-")
    .replace(/^-+|-+$/g, "")
    .substring(0, 100)
    .replace(/^-+|-+$/g, "");
  return sanitized;
}

// Whitespace, commas and control characters cannot be part of a restic tag
// (commas separate tag lists): they are normalized to dashes.
// eslint-disable-next-line no-control-regex
const TAG_SEPARATOR_PATTERN = /[\s,\u0000-\u001f\u007f]+/g;
