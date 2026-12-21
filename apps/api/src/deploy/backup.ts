import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { KeyObject } from "node:crypto";
import type { DeployEnv } from "@pns/shared";
import { encryptStream } from "./backup-crypto";
import type { ObjectStore } from "./object-store";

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
  const dir = await mkdtemp(join(tmpdir(), "pns-backup-"));
  const file = join(dir, "backup.dump.enc");
  try {
    const dump = spawn(options.pgDump ?? "pg_dump", ["--format=custom", "--no-password"], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...pgEnvFor(options.migratorUrl) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    dump.stderr.setEncoding("utf8").on("data", (d: string) => {
      stderr = (stderr + d).slice(-2000);
    });
    const exited = new Promise<number>((resolve, reject) => {
      dump.once("error", reject);
      dump.once("close", (code) => resolve(code ?? 1));
    });
    const hash = createHash("sha256");
    const counter = { bytes: 0 };
    await pipeline(
      dump.stdout,
      encryptStream(options.publicKey),
      hashing(hash, counter),
      createWriteStream(file, { mode: 0o600 }),
    );
    const code = await exited;
    if (code !== 0) {
      // pg_dump's own message names the problem; it never prints the password.
      throw new Error(`pg_dump exited ${code}: ${stderr.trim().split("\n").pop() ?? ""}`);
    }
    const sha256 = hash.digest("hex");
    const { size } = await stat(file);
    if (size !== counter.bytes || size === 0) throw new Error("backup file size mismatch");

    await options.store.put(key, file, size);

    const back = createHash("sha256");
    const backCounter = { bytes: 0 };
    await pipeline(
      await options.store.get(key),
      hashing(back, backCounter),
      new Writable({ write: (_chunk, _enc, done) => done() }),
    );
    if (backCounter.bytes !== size || back.digest("hex") !== sha256) {
      throw new Error(`backup ${key} did not read back intact`);
    }
    return { key, size, sha256 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
