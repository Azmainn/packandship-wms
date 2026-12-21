import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, testBaseUrl, type TestDatabase } from "@pns/db/testing";
import { runSeed } from "@pns/db";
import { decryptFile, generateBackupKeyPair, parsePublicKey } from "./backup-crypto";
import { backupKey, pgEnvFor, runBackup } from "./backup";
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

describe("backup naming and libpq env", () => {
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
    });
    expect(result.key).toMatch(/^staging\/.*-abc1234\.dump\.enc$/);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);

    const keyFile = join(dir, "owner.pem");
    await writeFile(keyFile, pair.privatePem, { mode: 0o600 });
    const dump = join(dir, "restored.dump");
    await decryptFile(store.files.get(result.key) ?? "", dump, pair.privatePem);
    const list = execFileSync("pg_restore", ["--list", dump], { encoding: "utf8" });
    expect(list).toContain("TABLE public organizations");

    // Restore into a fresh database and find the seeded org.
    const target = new URL(tdb.url);
    target.pathname = `/${target.pathname.slice(1)}_restore`;
    const admin = new Client({ connectionString: baseUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${target.pathname.slice(1)}`);
    try {
      execFileSync("pg_restore", ["--no-owner", "--dbname", target.toString(), dump], {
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
      }),
    ).rejects.toThrow(/did not read back intact/);
  });

  it("stops when pg_dump fails, and never prints the password", async () => {
    const bad = new URL(tdb.url);
    bad.password = "definitely-wrong-password";
    bad.pathname = "/pns_no_such_database";
    const error = await runBackup({
      migratorUrl: bad.toString(),
      publicKey: parsePublicKey(pair.publicKeyEnv),
      store: new MemoryStore(dir),
      deployEnv: "staging",
      commit: null,
    }).then(
      () => new Error("expected a failure"),
      (e: unknown) => e as Error,
    );
    expect(error.message).toMatch(/pg_dump exited/);
    expect(error.message).not.toContain("definitely-wrong-password");
  });
});
