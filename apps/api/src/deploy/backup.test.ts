import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, testBaseUrl, type TestDatabase } from "@pns/db/testing";
import { runSeed } from "@pns/db";
import { decryptFile, generateBackupKeyPair, parsePublicKey } from "./backup-crypto";
import { backupKey, pgDumpMajor, pgEnvFor, runBackup } from "./backup";
import type { ObjectStore } from "./object-store";

/** In memory store; `corrupt` flips a byte on read to prove the read back check. */
class MemoryStore implements ObjectStore {
  readonly files = new Map<string, string>();
  corrupt = false;
  constructor(private readonly dir: string) {}
  async put(key: string, filePath: string): Promise<void> {
    const copy = join(this.dir, key.replace(/\//g, "_"));
    await copyFile(filePath, copy);
    this.files.set(key, copy);
  }
  async get(key: string): Promise<Readable> {
    const path = this.files.get(key);
    if (!path) throw new Error("NoSuchKey");
    if (!this.corrupt) return createReadStream(path);
    const chunks: Buffer[] = [];
    for await (const c of createReadStream(path)) chunks.push(c as Buffer);
    const buf = Buffer.concat(chunks);
    buf.writeUInt8(buf.readUInt8(100) ^ 1, 100);
    return Readable.from([buf]);
  }
}

// CI's runner ships a newer client; PG_BIN points at PostgreSQL 16's (ci.yml).
const bin = (name: string) => (process.env.PG_BIN ? join(process.env.PG_BIN, name) : name);

describe("backup naming and libpq env", () => {
  it("reads pg_dump's major version", () => {
    expect(pgDumpMajor("pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)")).toBe(16);
    expect(pgDumpMajor("pg_dump (PostgreSQL) 18.1")).toBe(18);
    expect(pgDumpMajor("nonsense")).toBeNull();
  });

  it("keys sort by time and name the env and commit", () => {
    expect(backupKey("production", "abc1234", new Date("2026-12-21T10:20:30.456Z"))).toBe(
      "production/2026-12-21T10-20-30-456Z-abc1234.dump.enc",
    );
    expect(backupKey("staging", null, new Date(0))).toMatch(/^staging\/.*-nocommit\.dump\.enc$/);
  });
  it("passes the password through env, decoded, with sslmode", () => {
    expect(pgEnvFor("postgresql://u%40x:p%2Fw@h:6543/db?sslmode=require")).toEqual({
      PGHOST: "h",
      PGPORT: "6543",
      PGUSER: "u@x",
      PGPASSWORD: "p/w",
      PGDATABASE: "db",
      PGSSLMODE: "require",
    });
  });
});

// Integration (spec 0007, AC-6, AC-7): a real pg_dump goes through encrypt, upload,
// read back, decrypt and pg_restore. Skipped locally without a database, never in CI.
const baseUrl = testBaseUrl();
describe.skipIf(!baseUrl && !process.env.CI)("runBackup", () => {
  let tdb: TestDatabase;
  let dir: string;
  const pair = generateBackupKeyPair();

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    await runSeed(tdb.url);
    dir = await mkdtemp(join(tmpdir(), "pns-backup-test-"));
  });
  afterAll(async () => {
    await tdb?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("round trips into a database pg_restore can rebuild", async () => {
    const store = new MemoryStore(dir);
    const result = await runBackup({
      migratorUrl: tdb.url,
      publicKey: parsePublicKey(pair.publicKeyEnv),
      store,
      deployEnv: "staging",
      commit: "abc1234",
      pgDump: bin("pg_dump"),
    });
    expect(result.key).toMatch(/^staging\/.*-abc1234\.dump\.enc$/);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);

    const keyFile = join(dir, "owner.pem");
    await writeFile(keyFile, pair.privatePem, { mode: 0o600 });
    const dump = join(dir, "restored.dump");
    await decryptFile(store.files.get(result.key) ?? "", dump, pair.privatePem);
    const list = execFileSync(bin("pg_restore"), ["--list", dump], { encoding: "utf8" });
    expect(list).toContain("TABLE public organizations");

    // Restore into a fresh database and find the seeded org.
    const target = new URL(tdb.url);
    target.pathname = `/${target.pathname.slice(1)}_restore`;
    const admin = new Client({ connectionString: baseUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${target.pathname.slice(1)}`);
    try {
      execFileSync(bin("pg_restore"), ["--no-owner", "--dbname", target.toString(), dump], {
        env: { PATH: process.env.PATH },
        stdio: "pipe",
      });
      const c = new Client({ connectionString: target.toString() });
      await c.connect();
      const { rows } = await c.query<{ slug: string }>("select slug from organizations");
      await c.end();
      expect(rows.map((r) => r.slug)).toContain("pack-and-ship");
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${target.pathname.slice(1)} WITH (FORCE)`);
      await admin.end();
    }
  });

  it("stops when the upload does not read back intact", async () => {
    const store = new MemoryStore(dir);
    store.corrupt = true;
    await expect(
      runBackup({
        migratorUrl: tdb.url,
        publicKey: parsePublicKey(pair.publicKeyEnv),
        store,
        deployEnv: "staging",
        commit: null,
        pgDump: bin("pg_dump"),
      }),
    ).rejects.toThrow(/did not read back intact/);
  });

  it("refuses a pg_dump whose major version differs from the server's", async () => {
    const fake = join(dir, "pg_dump_17");
    await writeFile(fake, '#!/bin/sh\necho "pg_dump (PostgreSQL) 17.2"\n', { mode: 0o755 });
    await expect(
      runBackup({
        migratorUrl: tdb.url,
        publicKey: parsePublicKey(pair.publicKeyEnv),
        store: new MemoryStore(dir),
        deployEnv: "staging",
        commit: null,
        pgDump: fake,
      }),
    ).rejects.toThrow(/pg_dump 17 does not match the database's PostgreSQL 16/);
  });

  it("stops when pg_dump fails, and never prints the password", async () => {
    // Right version, then a failing dump.
    const fake = join(dir, "pg_dump_fails");
    await writeFile(
      fake,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "pg_dump (PostgreSQL) 16.9"; exit 0; fi\n' +
        'echo "pg_dump: error: connection to server failed" >&2\nexit 1\n',
      { mode: 0o755 },
    );
    const error = await runBackup({
      migratorUrl: tdb.url,
      publicKey: parsePublicKey(pair.publicKeyEnv),
      store: new MemoryStore(dir),
      deployEnv: "staging",
      commit: null,
      pgDump: fake,
    }).then(
      () => new Error("expected a failure"),
      (e: unknown) => e as Error,
    );
    expect(error.message).toMatch(/pg_dump exited 1: pg_dump: error: connection to server failed/);
    expect(error.message).not.toContain(new URL(tdb.url).password);
  });

  it("a database that never answers cannot outlive the deadline", async () => {
    // Takes the TCP connection, then says nothing.
    const sockets: Socket[] = [];
    const server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    const fake = join(dir, "pg_dump_ok");
    await writeFile(fake, '#!/bin/sh\necho "pg_dump (PostgreSQL) 16.9"\n', { mode: 0o755 });
    const started = Date.now();
    try {
      await expect(
        runBackup({
          migratorUrl: `postgres://u:p@127.0.0.1:${port}/db`,
          publicKey: parsePublicKey(pair.publicKeyEnv),
          store: new MemoryStore(dir),
          deployEnv: "staging",
          commit: null,
          pgDump: fake,
          timeoutMs: 500,
        }),
      ).rejects.toThrow(/deadline passed while checking the database/);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((done) => server.close(done));
    }
  });

  it("a pg_dump that hangs on its version check fails with the deadline's own message", async () => {
    const fake = join(dir, "pg_dump_slow_version");
    await writeFile(fake, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
    const started = Date.now();
    // A rejection nobody handles would fail the whole run (Vitest reports it).
    await expect(
      runBackup({
        migratorUrl: tdb.url,
        publicKey: parsePublicKey(pair.publicKeyEnv),
        store: new MemoryStore(dir),
        deployEnv: "staging",
        commit: null,
        pgDump: fake,
        timeoutMs: 300,
      }),
    ).rejects.toThrow(/deadline passed while checking the database/);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("a dump that hangs is stopped at the deadline, with nothing left behind", async () => {
    // A temporary folder of its own: other test files make `pns-backup-*` folders in the
    // shared one at the same time.
    const temp = await mkdtemp(join(dir, "temp-"));
    const seen = join(dir, "seen-while-dumping");
    // Answers the version check, lists the folder, then writes a little and hangs.
    const fake = join(dir, "pg_dump_hangs");
    await writeFile(
      fake,
      `#!/bin/sh\n[ "$1" = "--version" ] && { echo "pg_dump (PostgreSQL) 16.9"; exit; }\nls "${temp}" > "${seen}"\necho start\nexec sleep 30\n`,
      { mode: 0o755 },
    );
    // Node ends the process on a rejection nobody handles, so the clean up would not run.
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listen);
    vi.stubEnv("TMPDIR", temp); // what `os.tmpdir()` reads
    try {
      await expect(
        runBackup({
          migratorUrl: tdb.url,
          publicKey: parsePublicKey(pair.publicKeyEnv),
          store: new MemoryStore(dir),
          deployEnv: "staging",
          commit: null,
          pgDump: fake,
          // Covers the checks before the dump too, which are slow on a busy machine.
          timeoutMs: 5_000,
        }),
      ).rejects.toThrow(/deadline passed while dumping the database/);
      await new Promise((done) => setTimeout(done, 100));
      expect(unhandled).toEqual([]);
      // The backup worked in this folder, and cleaned it up.
      expect(await readFile(seen, "utf8")).toMatch(/^pns-backup-\w+\n$/);
      expect(await readdir(temp)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      process.off("unhandledRejection", listen);
    }
  });

  it("refuses a wrong password before dumping, without printing it", async () => {
    const bad = new URL(tdb.url);
    bad.password = "definitely-wrong-password";
    const error = await runBackup({
      migratorUrl: bad.toString(),
      publicKey: parsePublicKey(pair.publicKeyEnv),
      store: new MemoryStore(dir),
      deployEnv: "staging",
      commit: null,
      pgDump: bin("pg_dump"),
    }).then(
      () => new Error("expected a failure"),
      (e: unknown) => e as Error,
    );
    expect(error.message).toMatch(/password authentication failed/);
    expect(error.message).not.toContain("definitely-wrong-password");
  });
});
