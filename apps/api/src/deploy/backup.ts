import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { KeyObject } from "node:crypto";
import type { DeployEnv } from "@pns/shared";
import { Client } from "pg";
import { encryptStream } from "./backup-crypto";
import type { ObjectStore } from "./object-store";

const execFileP = promisify(execFile);

export interface BackupResult {
  key: string;
  size: number;
  sha256: string;
}

export interface BackupOptions {
  migratorUrl: string;
  publicKey: KeyObject;
  store: ObjectStore;
  deployEnv: DeployEnv;
  commit: string | null;
  now?: Date;
  /** The `pg_dump` binary; the API image ships PostgreSQL 16's client. */
  pgDump?: string;
  /** Whole backup deadline; the pre deploy step itself is cut off by Render at 30 minutes. */
  timeoutMs?: number;
}

const CHECK_TIMEOUT_MS = 30_000;
const DEADLINE_MESSAGE = "backup deadline passed while checking the database";
const DEFAULT_TIMEOUT_MS = 20 * 60_000;

/** Major version of a `pg_dump --version` line, e.g. "pg_dump (PostgreSQL) 16.15 (...)" → 16. */
export function pgDumpMajor(versionLine: string): number | null {
  const m = /\(PostgreSQL\)\s+(\d+)/.exec(versionLine);
  return m?.[1] ? Number(m[1]) : null;
}

/**
 * A dump restores cleanly only into the major version it came from (a newer pg_dump
 * writes settings an older server rejects), so pg_dump must match the server.
 */
async function assertMatchingPgDump(
  pgDump: string,
  url: string,
  signal: AbortSignal,
): Promise<void> {
  // `withDeadline` here too, or a deadline in this step reads "The operation was aborted".
  const { stdout } = await withDeadline(execFileP(pgDump, ["--version"], { signal }), signal);
  const dump = pgDumpMajor(stdout);
  const server = await withDeadline(serverMajor(url), signal);
  if (dump !== server) {
    throw new Error(
      `pg_dump ${dump ?? "unknown"} does not match the database's PostgreSQL ${server}`,
    );
  }
}

/** The server's major version, with pg's own connect and query timeouts. */
async function serverMajor(url: string): Promise<number> {
  const client = new Client({
    connectionString: url,
    application_name: "pns-backup-check",
    connectionTimeoutMillis: CHECK_TIMEOUT_MS,
    query_timeout: CHECK_TIMEOUT_MS,
  });
  try {
    await client.connect();
    const { rows } = await client.query<{ v: string }>(
      "select current_setting('server_version_num') as v",
    );
    return Math.floor(Number(rows[0]?.v ?? 0) / 10_000);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * Rejects as soon as `signal` aborts. A database that takes the TCP connection but
 * never answers must not outlive the backup deadline (pg's `end()` waits on a pending
 * connect, so the deadline cannot simply close the client).
 */
function withDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error(DEADLINE_MESSAGE));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(DEADLINE_MESSAGE));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** `<env>/<UTC time>-<commit>.dump.enc`, sortable by time (spec 0007, AC-6). */
export function backupKey(deployEnv: DeployEnv, commit: string | null, now: Date): string {
  const time = now.toISOString().replace(/[:.]/g, "-");
  return `${deployEnv}/${time}-${commit ?? "nocommit"}.dump.enc`;
}

/**
 * libpq env for `pg_dump`, so the password never appears in the process list.
 * Query parameters such as `sslmode` carry over.
 */
export function pgEnvFor(url: string): Record<string, string> {
  const u = new URL(url);
  const env: Record<string, string> = {
    PGHOST: decodeURIComponent(u.hostname),
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
  const sslmode = u.searchParams.get("sslmode");
  if (sslmode) env.PGSSLMODE = sslmode;
  return env;
}

function hashing(hash: ReturnType<typeof createHash>, counter: { bytes: number }): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      counter.bytes += chunk.length;
      done(null, chunk);
    },
  });
}

/**
 * Dump, encrypt, upload, then download and compare (spec 0007, AC-6). Throws on any
 * failure, which stops the pre deploy step before a migration runs. The plain dump
 * never touches disk: only the encrypted file is written, in a private temp folder
 * that is removed afterwards.
 */
export async function runBackup(options: BackupOptions): Promise<BackupResult> {
  const key = backupKey(options.deployEnv, options.commit, options.now ?? new Date());
  const pgDump = options.pgDump ?? "pg_dump";
  const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  await assertMatchingPgDump(pgDump, options.migratorUrl, signal);
  const dir = await mkdtemp(join(tmpdir(), "pns-backup-"));
  const file = join(dir, "backup.dump.enc");
  try {
    // `signal` kills pg_dump on the deadline; a failed pipeline kills it below.
    const dump = spawn(pgDump, ["--format=custom", "--no-password"], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...pgEnvFor(options.migratorUrl) },
      stdio: ["ignore", "pipe", "pipe"],
      signal,
    });
    let stderr = "";
    dump.stderr.setEncoding("utf8").on("data", (d: string) => {
      stderr = (stderr + d).slice(-2000);
    });
    const exited = new Promise<number>((resolve, reject) => {
      dump.once("error", reject);
      dump.once("close", (code) => resolve(code ?? 1));
    });
    // On the deadline this rejects while the pipeline below is what we await. Without a
    // handler Node would end the process before the clean up; `await exited` still throws.
    exited.catch(() => undefined);
    const hash = createHash("sha256");
    const counter = { bytes: 0 };
    try {
      await pipeline(
        dump.stdout,
        encryptStream(options.publicKey),
        hashing(hash, counter),
        createWriteStream(file, { mode: 0o600 }),
        { signal },
      );
    } catch (error) {
      dump.kill("SIGKILL");
      if (signal.aborted) {
        throw new Error("backup deadline passed while dumping the database", { cause: error });
      }
      throw error;
    }
    const code = await exited;
    if (code !== 0) {
      // pg_dump's own message names the problem; it never prints the password.
      throw new Error(`pg_dump exited ${code}: ${stderr.trim().split("\n").pop() ?? ""}`);
    }
    const sha256 = hash.digest("hex");
    const { size } = await stat(file);
    if (size !== counter.bytes || size === 0) throw new Error("backup file size mismatch");

    await options.store.put(key, file, size, signal);

    const back = createHash("sha256");
    const backCounter = { bytes: 0 };
    await pipeline(
      await options.store.get(key, signal),
      hashing(back, backCounter),
      new Writable({ write: (_chunk, _enc, done) => done() }),
      { signal },
    );
    if (backCounter.bytes !== size || back.digest("hex") !== sha256) {
      throw new Error(`backup ${key} did not read back intact`);
    }
    return { key, size, sha256 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
