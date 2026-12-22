import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATIONS_FOLDER, runMigrations } from "./migrate";
import { testBaseUrl } from "./testing";

const baseUrl = testBaseUrl();

type Journal = { entries: { idx: number; tag: string }[] };

/** The migrations folder cut off after `lastIdx`, so a database can stop there. */
function foldersUpTo(lastIdx: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pns-migrations-"));
  cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
  const file = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(file, "utf8")) as Journal;
  journal.entries = journal.entries.filter((e) => e.idx <= lastIdx);
  writeFileSync(file, JSON.stringify(journal));
  return dir;
}

async function migrateTo(url: string, folder: string): Promise<void> {
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
  }
}

describe.skipIf(!baseUrl && !process.env.CI)("migrations on a database that holds rows", () => {
  const cleanup: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  });

  /** A database stopped at a migration, holding the given client codes. */
  async function stoppedAt(
    lastIdx: number,
    codes: string[] = [],
  ): Promise<{ url: string; pg: Client }> {
    const name = `pns_test_${randomBytes(6).toString("hex")}`;
    const admin = new Client({ connectionString: baseUrl! });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    cleanup.push(async () => {
      const c = new Client({ connectionString: baseUrl! });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    });
    const url = new URL(baseUrl!);
    url.pathname = `/${name}`;
    const folder = foldersUpTo(lastIdx);
    cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
    await migrateTo(url.toString(), folder);
    const pg = new Client({ connectionString: url.toString() });
    await pg.connect();
    cleanup.push(() => pg.end());
    const [org] = (
      await pg.query<{ id: string }>(
        "insert into organizations (name, slug) values ('O', 'o') returning id",
      )
    ).rows;
    const [wh] = (
      await pg.query<{ id: string }>(
        "insert into warehouses (org_id, code, name, timezone, is_default) values ($1, 'W', 'W', 'UTC', true) returning id",
        [org!.id],
      )
    ).rows;
    for (const code of codes) {
      await pg.query(
        "insert into clients (org_id, warehouse_id, code, name) values ($1, $2, $3, $4)",
        [org!.id, wh!.id, code, code],
      );
    }
    return { url: url.toString(), pg };
  }

  const codes = async (pg: Client) =>
    (
      await pg.query<{ code: string }>("select code::text as code from clients order by 1")
    ).rows.map((r) => r.code);

  // Migration 0007: existing codes in capitals, ASCII letters only.
  it("raises ASCII letters, keeps capitals, then refuses a small letter code", async () => {
    const { url, pg } = await stoppedAt(6, ["acme-1", "BOLT", "mIx9"]);
    await migrateTo(url, MIGRATIONS_FOLDER);
    expect(await codes(pg)).toEqual(["ACME-1", "BOLT", "MIX9"]);
    await expect(
      pg.query(
        "insert into clients (org_id, warehouse_id, code, name) select org_id, warehouse_id, 'low', 'L' from clients limit 1",
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("a code outside the rule stops the migration and applies nothing", async () => {
    // upper() would quietly make `ıd` into `ID` (and could collide with a stored
    // `ID`); the ASCII only raise leaves `ıD`, which fails the rule, so a person
    // fixes it first.
    const { url, pg } = await stoppedAt(6, ["ıd", "acme"]);
    await expect(migrateTo(url, MIGRATIONS_FOLDER)).rejects.toBeDefined();
    expect(await codes(pg)).toEqual(["acme", "ıd"].sort());
    const check = await pg.query(
      "select 1 from pg_constraint where conname = 'clients_code_format_check'",
    );
    expect(check.rowCount).toBe(0);
  });

  it("0008 applies after pg_restore --no-owner, and forgets trusted devices", async () => {
    const { url, pg } = await stoppedAt(7);
    for (const fn of ["set_credential(uuid, text)", "reset_credentials(uuid)"])
      await pg.query(`alter function app.auth_${fn} owner to current_user`);
    await pg.query(
      `insert into auth.verification (identifier, value, expires_at)
       values ('trust-device-old', 'u', now() + interval '30 days'),
              ('reset-password:x', 'u', now() + interval '30 minutes')`,
    );
    await runMigrations(url);
    const { rows: owners } = await pg.query(
      `select distinct pg_get_userbyid(proowner) as owner from pg_proc
        where pronamespace = 'app'::regnamespace and proname like 'auth\\_%'`,
    );
    expect(owners).toEqual([{ owner: "pns_auth_fn" }]);
    const { rows } = await pg.query("select identifier from auth.verification");
    expect(rows).toEqual([{ identifier: "reset-password:x" }]);
  });
});
