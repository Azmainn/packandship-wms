import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { MigratorDatabase } from "./database";
import { MIGRATIONS_FOLDER, runMigrations } from "./migrate";
import { applyOrderCommand } from "./orders/index";
import { testBaseUrl } from "./testing";

const baseUrl = testBaseUrl();

type Journal = { entries: { idx: number; tag: string }[] };

/** The position of the migration whose file name ends in `name`; its number may still change. */
function indexOf(name: string): number {
  const file = path.join(MIGRATIONS_FOLDER, "meta", "_journal.json");
  const { entries } = JSON.parse(readFileSync(file, "utf8")) as Journal;
  const entry = entries.find((e) => e.tag.endsWith(name));
  if (!entry) throw new Error(`no migration named ${name}`);
  return entry.idx;
}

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
    // The first test of this file starts with every other database file, and each of them makes
    // and migrates a database of its own, so it waits for them: 18 to 26 seconds on a computer
    // with 8 GB, against the 20 of every test.
  }, 60_000);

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

  /** One product per barcode (null for none) on the first client, before the catalog migration. */
  async function withProducts(barcodes: (string | null)[]) {
    const db = await stoppedAt(indexOf("_sku_catalog") - 1, ["ACME"]);
    for (const [i, barcode] of barcodes.entries()) {
      await db.pg.query(
        `insert into skus (org_id, client_id, sku, name, barcode)
         select org_id, id, 'S' || $1::text, 'Product', $2 from clients`,
        [i, barcode],
      );
    }
    return db;
  }
  const hasBarcodeColumn = async (pg: Client) =>
    (
      await pg.query(
        "select 1 from information_schema.columns where table_name = 'skus' and column_name = 'barcode'",
      )
    ).rowCount === 1;

  // The product catalog (spec 0014 AC-10).
  it("moves each barcode to sku_barcodes, trimmed, and drops the column", async () => {
    const { url, pg } = await withProducts([" 012345 ", null, "", "  ", "abc"]);
    await migrateTo(url, MIGRATIONS_FOLDER);
    const { rows } = await pg.query(
      `select k.sku::text as sku, b.barcode, b.removed_at, b.client_id = k.client_id as same_client
         from sku_barcodes b join skus k on k.id = b.sku_id order by 1`,
    );
    expect(rows).toEqual([
      { sku: "S0", barcode: "012345", removed_at: null, same_client: true },
      { sku: "S4", barcode: "abc", removed_at: null, same_client: true },
    ]);
    expect(await hasBarcodeColumn(pg)).toBe(false);
    const { rows: fresh } = await pg.query(
      "select distinct handling_flags, reorder_level, safety_stock from skus",
    );
    expect(fresh).toEqual([{ handling_flags: [], reorder_level: null, safety_stock: 0 }]);
  });

  it("a barcode over 255 characters stops the catalog migration and applies nothing", async () => {
    const { url, pg } = await withProducts(["9".repeat(300)]);
    await expect(migrateTo(url, MIGRATIONS_FOLDER)).rejects.toBeDefined();
    expect(await hasBarcodeColumn(pg)).toBe(true);
    const { rows } = await pg.query("select to_regclass('public.sku_barcodes') as t");
    expect(rows).toEqual([{ t: null }]);
  });

  // Spec 0017 AC-1.
  it("gives every existing warehouse one default stock location, in its own org", async () => {
    const { url, pg } = await stoppedAt(indexOf("stock_ledger") - 1);
    await pg.query(
      `with b as (insert into organizations (name, slug) values ('B', 'b') returning id)
       insert into warehouses (org_id, code, name) select id, 'W', 'Second org' from b`,
    );
    await pg.query(
      "insert into warehouses (org_id, code, name) select id, 'W2', 'W2' from organizations where slug = 'o'",
    );
    await migrateTo(url, MIGRATIONS_FOLDER);
    const { rows } = await pg.query(
      `select l.code::text as code, l.name, l.type, l.is_default, l.org_id = w.org_id as same_org
         from warehouses w left join locations l on l.warehouse_id = w.id`,
    );
    expect(rows).toEqual(
      Array(3).fill({
        code: "GENERAL",
        name: "General stock",
        type: "sellable",
        is_default: true,
        same_org: true,
      }),
    );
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

  // Spec 0013 AC-9: rows made by hand before the order lifecycle existed.
  it("0009 brings old orders in line, and an unchecked address never becomes Ready", async () => {
    const { url, pg } = await stoppedAt(8, ["ACME"]);
    const { rows: stores } = await pg.query<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name)
       select org_id, id, 'manual', 'Manual' from clients returning id`,
    );
    const statuses = ["NEW", "READY_TO_SHIP", "AWAITING_STOCK", "ON_HOLD", "SHIPPED", "CANCELLED"];
    for (const [i, status] of statuses.entries()) {
      // No address at all, and one order whose version already moved.
      await pg.query(
        `insert into orders (org_id, client_id, store_id, warehouse_id, source, source_id,
                             number, status, order_version, placed_at, updated_at)
         select c.org_id, c.id, $1, c.warehouse_id, 'manual', $2, $2, $2, $3, now(), '2026-01-02Z'
           from clients c`,
        [stores[0]!.id, status, i + 1],
      );
    }
    // Everything else passes, so only the address can hold these orders back.
    await pg.query("update clients set status = 'active', shipping_only = true");
    await pg.query(
      `insert into skus (org_id, client_id, sku, name) select org_id, id, 'TEE', 'Tee' from clients`,
    );
    await pg.query(
      `insert into order_lines (org_id, client_id, order_id, line_no, title, quantity, sku_id)
       select o.org_id, o.client_id, o.id, 1, 'Tee', 1, k.id from orders o, skus k`,
    );
    await migrateTo(url, MIGRATIONS_FOLDER);

    const { rows } = await pg.query(
      `select o.number, o.status, o.readiness_blockers as blockers, o.address_problems as address,
              o.hold_reason, o.held_at = '2026-01-02Z' as held_then, e.command, e.from_status,
              e.to_status = o.status as same, e.order_version = o.order_version as version,
              e.actor_kind
         from orders o left join order_events e on e.order_id = o.id order by o.order_version`,
    );
    const row = (number: string, status: string, blockers: string[], held = false) => ({
      number,
      status,
      blockers,
      address: ["not_checked"],
      hold_reason: held ? "other" : null,
      held_then: held ? true : null,
      command: "import",
      from_status: null,
      same: true,
      version: true,
      actor_kind: "system",
    });
    expect(rows).toEqual([
      row("NEW", "NEW", ["address_incomplete"]),
      row("READY_TO_SHIP", "NEW", ["address_incomplete"]),
      row("AWAITING_STOCK", "NEW", ["address_incomplete"]),
      row("ON_HOLD", "ON_HOLD", [], true),
      row("SHIPPED", "SHIPPED", []),
      row("CANCELLED", "CANCELLED", []),
    ]);

    const db = new MigratorDatabase({ connectionString: url, poolMax: 1, applicationName: "t" });
    try {
      const { rows: early } = await pg.query<{ id: string }>(
        "select id from orders where status = 'NEW'",
      );
      expect(early).toHaveLength(3);
      for (const { id } of early) {
        const after = await db.transaction((tx) =>
          applyOrderCommand(tx, {
            orderId: id,
            command: { type: "recheck", cause: "client_change" },
          }),
        );
        expect(after).toMatchObject({
          event: null,
          order: { status: "NEW", readinessBlockers: ["address_incomplete"] },
        });
      }
    } finally {
      await db.close();
    }
  });

  // Spec 0018 AC-2: holds and cancels from before notes existed.
  it("the order notes migration changes no order or event, and old ones need no note", async () => {
    const { url, pg } = await stoppedAt(indexOf("_order_notes") - 1, ["ACME"]);
    await pg.query(
      `insert into stores (org_id, client_id, channel, name)
       select org_id, id, 'manual', 'Manual' from clients`,
    );
    await pg.query(
      `insert into orders (org_id, client_id, store_id, warehouse_id, source, source_id, number,
                           status, hold_reason, held_at, order_version, placed_at)
       select c.org_id, c.id, st.id, c.warehouse_id, 'manual', x.n, x.n, x.status, x.reason,
              case when x.reason is not null then now() end, 2, now()
         from clients c join stores st on st.client_id = c.id,
              (values ('HELD', 'ON_HOLD', 'other'), ('GONE', 'CANCELLED', null)) x (n, status, reason)`,
    );
    await pg.query(
      `insert into order_events (org_id, client_id, order_id, order_version, command, from_status,
                                 to_status, reason_code)
       select org_id, client_id, id, 1, 'import', null, 'NEW', null from orders
       union all
       select org_id, client_id, id, 2, case status when 'ON_HOLD' then 'hold' else 'cancel' end,
              'NEW', status, hold_reason from orders`,
    );
    const rows = async () => ({
      orders: (await pg.query("select * from orders order by id")).rows as unknown[],
      events: (await pg.query("select * from order_events order by id")).rows as unknown[],
    });
    const before = await rows();
    expect([before.orders.length, before.events.length]).toEqual([2, 4]);
    await migrateTo(url, MIGRATIONS_FOLDER);
    // Later migrations add columns, so what was there is compared.
    expect(await rows()).toMatchObject(before);
    expect((await pg.query("select 1 from order_notes")).rowCount).toBe(0);
  });

  // Every writer locks its order first and its history after it. The migration must take them
  // in the same order, or it and a write in flight wait for each other (40P01).
  describe("the order notes migration and a write in flight", () => {
    const SHIPPED_TIMEOUT = "SET LOCAL lock_timeout = '10s';";

    /** Stopped just before it, with one order and its import event. */
    async function withOrder() {
      const db = await stoppedAt(indexOf("_order_notes") - 1, ["ACME"]);
      await db.pg.query(
        `with st as (insert into stores (org_id, client_id, channel, name)
                     select org_id, id, 'manual', 'Manual' from clients returning *),
              o as (insert into orders (org_id, client_id, store_id, warehouse_id, source,
                                        source_id, number, placed_at)
                    select st.org_id, st.client_id, st.id, c.warehouse_id, 'manual', 'A', 'A', now()
                      from st join clients c on c.id = st.client_id returning *)
         insert into order_events (org_id, client_id, order_id, order_version, command, to_status)
         select org_id, client_id, id, 1, 'import', 'NEW' from o`,
      );
      return db;
    }
    /** Applies the rest; the answer is "applied" or the code of what stopped it. */
    const apply = (url: string, folder: string) =>
      migrateTo(url, folder).then(
        () => "applied",
        (e: Error & { cause?: { code?: string } }) => e.cause?.code ?? e.message,
      );
    /** Rows waiting for a lock, asked on a connection of its own. */
    async function waiting(url: string): Promise<number | null> {
      const c = new Client({ connectionString: url });
      await c.connect();
      try {
        const { rowCount } = await c.query(
          `select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return rowCount;
      } finally {
        await c.end();
      }
    }
    /** The migrations, changed, in a folder of their own. */
    function changed(change: (dir: string, file: string) => void): string {
      const last = indexOf("_order_notes");
      const dir = foldersUpTo(last);
      cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
      const journal = JSON.parse(
        readFileSync(path.join(dir, "meta", "_journal.json"), "utf8"),
      ) as Journal;
      change(dir, path.join(dir, `${journal.entries.at(-1)!.tag}.sql`));
      return dir;
    }

    it.each([
      ["changed its order", "update orders set tags = '{x}'"],
      [
        "locked its order and read its history",
        "select 1 from orders o where exists (select 1 from order_events where order_id = o.id) for update",
      ],
    ])("waits for a write that has %s, and both go through", async (_, first) => {
      const { url, pg } = await withOrder();
      await pg.query("begin");
      await pg.query(first);
      const migrating = apply(url, MIGRATIONS_FOLDER);
      await expect.poll(() => waiting(url), { timeout: 9_000 }).toBe(1);
      const write = (async () => {
        try {
          await pg.query("update orders set order_version = 2");
          await pg.query(
            `insert into order_events (org_id, client_id, order_id, order_version, command, cause,
                                       from_status, to_status)
             select org_id, client_id, id, 2, 'recheck', 'edited', 'NEW', 'NEW' from orders`,
          );
          await pg.query("commit");
          return "written";
        } catch (e) {
          await pg.query("rollback");
          return (e as { code?: string }).code;
        }
      })();
      expect(await Promise.all([write, migrating])).toEqual(["written", "applied"]);
    });

    it("gives up on a stuck session, applies nothing, and goes through the next time", async () => {
      const { url, pg } = await withOrder();
      // The same file with a shorter wait, so the test does not take the real ten seconds.
      const quick = changed((_, file) => {
        const text = readFileSync(file, "utf8");
        expect(text).toContain(SHIPPED_TIMEOUT);
        writeFileSync(file, text.replace(SHIPPED_TIMEOUT, "SET LOCAL lock_timeout = '200ms';"));
      });
      await pg.query("begin");
      await pg.query("select 1 from orders for update");
      expect(await apply(url, quick)).toBe("55P03");
      const notes = "select to_regclass('public.order_notes')::text as t";
      expect((await pg.query(notes)).rows).toEqual([{ t: null }]);
      await pg.query("rollback");
      expect(await apply(url, MIGRATIONS_FOLDER)).toBe("applied");
      expect((await pg.query(notes)).rows).toEqual([{ t: "order_notes" }]);
    });

    it("leaves later migrations of the same batch without its limit", async () => {
      const { url, pg } = await withOrder();
      const folder = changed((dir) => {
        const file = path.join(dir, "meta", "_journal.json");
        const journal = JSON.parse(readFileSync(file, "utf8")) as {
          entries: { idx: number; when: number; tag: string }[];
        };
        const last = journal.entries.at(-1)!;
        journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag: "next" });
        writeFileSync(file, JSON.stringify(journal));
        writeFileSync(
          path.join(dir, "next.sql"),
          "create table seen as select current_setting('lock_timeout') as wait",
        );
      });
      expect(await apply(url, folder)).toBe("applied");
      expect((await pg.query("select wait from seen")).rows).toEqual([{ wait: "0" }]);
    });
  });

  // It drops an index, which needs the strongest lock: with a weaker one first, it and a
  // session that has read an order and then locks it wait for each other (40P01).
  it("the queue migration waits for a session that has read an order, and both go through", async () => {
    const { url, pg } = await stoppedAt(indexOf("_orders_queue") - 1, ["ACME"]);
    await pg.query("begin");
    await pg.query("select 1 from orders");
    const migrating = migrateTo(url, MIGRATIONS_FOLDER).then(() => "applied", String);
    const other = new Client({ connectionString: url });
    await other.connect();
    try {
      const waiting = async () =>
        (
          await other.query(
            `select 1 from pg_locks where not granted and relation = 'orders'::regclass
                and mode = 'AccessExclusiveLock'`,
          )
        ).rowCount;
      await expect.poll(waiting, { timeout: 9_000 }).toBe(1);
    } finally {
      await other.end();
    }
    await pg.query("select 1 from orders for update");
    await pg.query("commit");
    expect(await migrating).toBe("applied");
  });

  // Spec 0022 AC-7: orders for another country, from before the area rule.
  it("the connect migration marks an order for another country, and changes no other", async () => {
    const { url, pg } = await stoppedAt(indexOf("_shopify_connect") - 1, ["ACME"]);
    await pg.query(
      `insert into stores (org_id, client_id, channel, name)
       select org_id, id, 'manual', 'Manual' from clients`,
    );
    await pg.query(
      `insert into orders (org_id, client_id, store_id, warehouse_id, source, source_id, number,
                           status, hold_reason, held_at, ship_to_country, address_problems,
                           readiness_blockers, order_version, placed_at)
       select c.org_id, c.id, st.id, c.warehouse_id, 'manual', x.n, x.n, x.status, x.reason,
              case when x.reason is not null then now() end, x.country, x.problems::text[],
              x.blockers::text[], 3, now()
         from clients c join stores st on st.client_id = c.id,
              (values
                ('ABROAD', 'NEW', null, 'CA', '{region_invalid,country_not_us}',
                  '{address_incomplete,sku_unmapped,stock_pending}'),
                ('ABROAD HELD', 'ON_HOLD', 'other', 'CA', '{country_not_us}',
                  '{unpaid,address_incomplete}'),
                ('ABROAD GONE', 'CANCELLED', null, 'MX', '{country_not_us}', '{}'),
                ('HOME BAD', 'NEW', null, 'US', '{city_missing}', '{address_incomplete}'),
                ('HOME GOOD', 'READY_TO_SHIP', null, 'US', '{}', '{}')
              ) x (n, status, reason, country, problems, blockers)`,
    );
    await migrateTo(url, MIGRATIONS_FOLDER);
    const { rows } = await pg.query(
      `select number, status, address_problems, readiness_blockers, order_version, channel_hold
         from orders order by number`,
    );
    expect(
      rows.map((r: Record<string, unknown>) => [
        r["number"],
        r["status"],
        r["address_problems"],
        r["readiness_blockers"],
      ]),
    ).toEqual([
      ["ABROAD", "NEW", [], ["outside_area", "sku_unmapped", "stock_pending"]],
      ["ABROAD GONE", "CANCELLED", [], []],
      ["ABROAD HELD", "ON_HOLD", [], ["outside_area", "unpaid"]],
      ["HOME BAD", "NEW", ["city_missing"], ["address_incomplete"]],
      ["HOME GOOD", "READY_TO_SHIP", [], []],
    ]);
    for (const row of rows) expect(row).toMatchObject({ order_version: 3, channel_hold: false });
    // AC-1: every warehouse is in the US until someone says otherwise, in two capitals.
    expect((await pg.query("select country from warehouses")).rows).toEqual([{ country: "US" }]);
    await expect(pg.query("update warehouses set country = 'us'")).rejects.toMatchObject({
      code: "23514",
    });
  });

  // Spec 0025: two new tables, beside rows that exist and a session that reads them.
  it("the import migration changes no order and waits for no reader", async () => {
    const { url, pg } = await stoppedAt(indexOf("_csv_import") - 1, ["ACME"]);
    await pg.query(
      `insert into stores (org_id, client_id, channel, name)
       select org_id, id, 'manual', 'Manual' from clients`,
    );
    await pg.query(
      `insert into orders (org_id, client_id, store_id, warehouse_id, source, source_id, number,
                           placed_at)
       select c.org_id, c.id, st.id, c.warehouse_id, 'csv', 'csv:1001', 'PS-000001', now()
         from clients c join stores st on st.client_id = c.id`,
    );
    const read = async () =>
      (await pg.query<Record<string, unknown>>("select o.* from orders o")).rows;
    const before = await read();
    // This migration alone: 0020 adds a column to `orders`, so that one does wait for a reader.
    const upToIt = foldersUpTo(indexOf("_csv_import"));
    cleanup.push(() => rmSync(upToIt, { recursive: true, force: true }));
    await pg.query("begin");
    await read();
    await migrateTo(url, upToIt);
    await pg.query("commit");
    expect(before).toHaveLength(1);
    expect(await read()).toEqual(before);

    await pg.query(
      `insert into users (org_id, email, name, role)
       select id, 'person@example.com', 'Person', 'admin' from organizations`,
    );
    const add = (columns: string, values: string) =>
      pg.query(
        `insert into import_jobs (org_id, client_id, store_id, file_name, file_sha256, header,
                                  mapping, created_by, ${columns})
         select st.org_id, st.client_id, st.id, 'f.csv', 'x', '["a"]', '{}', u.id, ${values}
           from stores st, users u
         returning id, status, purge_after - created_at = interval '30 days' as month`,
        [],
      );
    expect((await add("row_count, ready_count", "2, 2")).rows).toEqual([
      { id: expect.any(String) as string, status: "previewed", month: true },
    ]);
    // The four counts always add up to the rows.
    await expect(add("row_count, ready_count", "2, 1")).rejects.toMatchObject({ code: "23514" });
  });

  it("the import migration gives up on a stuck order write, and goes through the next time", async () => {
    const { url, pg } = await stoppedAt(indexOf("_csv_import") - 1, ["ACME"]);
    // The same file with a shorter wait, so the test does not take the real ten seconds.
    const quick = foldersUpTo(indexOf("_csv_import"));
    cleanup.push(() => rmSync(quick, { recursive: true, force: true }));
    const file = path.join(quick, "0018_csv_import.sql");
    const text = readFileSync(file, "utf8");
    expect(text).toContain("SET LOCAL lock_timeout = '10s';");
    writeFileSync(file, text.replace("lock_timeout = '10s'", "lock_timeout = '200ms'"));
    await pg.query("begin");
    await pg.query("lock table orders in row exclusive mode");
    await expect(migrateTo(url, quick)).rejects.toMatchObject({
      cause: { code: "55P03" },
    });
    expect((await pg.query("select to_regclass('import_jobs') as t")).rows).toEqual([{ t: null }]);
    await pg.query("commit");
    await migrateTo(url, MIGRATIONS_FOLDER);
    expect((await pg.query("select count(*)::int as n from import_jobs")).rows).toEqual([{ n: 0 }]);
  });

  // Spec 0026: a table, four empty columns and one more cause.
  it("the webhook migration changes no order, event or connection", async () => {
    const { url, pg } = await stoppedAt(indexOf("_shopify_webhooks") - 1, ["ACME"]);
    await pg.query(
      `insert into stores (org_id, client_id, channel, name, shop_domain)
       select org_id, id, 'shopify', 'Shop', 'old-rows.myshopify.com' from clients`,
    );
    await pg.query(
      `insert into store_connections (store_id, org_id, client_id, app_client_id, app_secret_enc)
       select id, org_id, client_id, 'key', 'ciphertext' from stores`,
    );
    await pg.query(
      `insert into orders (org_id, client_id, store_id, warehouse_id, source, source_id, number,
                           placed_at)
       select c.org_id, c.id, st.id, c.warehouse_id, 'shopify', '1', '#1', now()
         from clients c join stores st on st.client_id = c.id`,
    );
    const addEvent = (cause: string) =>
      pg.query(
        `insert into order_events (org_id, client_id, order_id, order_version, command, cause,
                                   from_status, to_status, request_key)
         select org_id, client_id, id, 2, 'recheck', $1, 'NEW', 'NEW', $1 from orders`,
        [cause],
      );
    await addEvent("payment");
    const read = async (table: string) =>
      (await pg.query<Record<string, unknown>>(`select * from ${table}`)).rows;
    const before = [await read("orders"), await read("order_events")] as const;
    const [connection] = await read("store_connections");
    expect(before.map((rows) => rows.length)).toEqual([1, 1]);

    // A cause this migration adds is refused before it.
    await expect(addEvent("store_change")).rejects.toMatchObject({ code: "23514" });
    await migrateTo(url, MIGRATIONS_FOLDER);
    expect(await read("orders")).toEqual([{ ...before[0][0], channel_updated_at: null }]);
    expect(await read("order_events")).toEqual(before[1]);
    expect(await read("store_connections")).toEqual([
      { ...connection, synced_through: null, last_poll_at: null, webhooks_checked_at: null },
    ]);
    await pg.query("delete from order_events");
    await addEvent("store_change");
  });

  // Spec 0015 AC-12: rows made before the client and store rules.
  describe("the client and store rules", () => {
    /** Stopped just before them, with one client per code. */
    const before = (codes: string[]) => stoppedAt(indexOf("_client_store_rules") - 1, codes);
    const addStore = (pg: Client, code: string, fields: Record<string, unknown>) => {
      const row = { channel: "shopify", name: "Shop", ...fields };
      const names = Object.keys(row);
      return pg.query(
        `insert into stores (org_id, client_id, ${names.join(", ")})
         select org_id, id, ${names.map((_, i) => `$${i + 2}`).join(", ")}
           from clients where code = $1`,
        [code, ...Object.values(row)],
      );
    };
    const hasRules = async (pg: Client) =>
      (
        await pg.query(
          "select 1 from pg_constraint where conname in ('clients_archived_agree', 'stores_manual_fixed')",
        )
      ).rowCount === 2;

    it("adds the missing manual stores, makes the marks agree and lowers the domains", async () => {
      const { url, pg } = await before(["NONE", "HAS", "PAUSED", "HALF", "MARKED"]);
      await addStore(pg, "HAS", { channel: "manual", name: "Kept name" });
      await addStore(pg, "PAUSED", {
        channel: "manual",
        name: "M",
        status: "archived",
        archived_at: new Date(),
      });
      await addStore(pg, "HAS", { shop_domain: "Acme-Tees.MyShopify.com" });
      await addStore(pg, "HAS", { shop_domain: "half.myshopify.com", status: "archived" });
      await addStore(pg, "HAS", { shop_domain: "marked.myshopify.com", archived_at: new Date() });
      await pg.query("update clients set status = 'archived' where code = 'HALF'");
      await pg.query("update clients set archived_at = '2026-01-02Z' where code = 'MARKED'");
      await migrateTo(url, MIGRATIONS_FOLDER);

      const { rows: manual } = await pg.query(
        `select c.code::text as code, s.name, s.status, s.archived_at, s.org_id = c.org_id as org
           from clients c join stores s on s.client_id = c.id and s.channel = 'manual' order by 1`,
      );
      const active = { status: "active", archived_at: null, org: true };
      expect(manual).toEqual([
        { code: "HALF", name: "Manual and CSV", ...active },
        { code: "HAS", name: "Kept name", ...active },
        { code: "MARKED", name: "Manual and CSV", ...active },
        { code: "NONE", name: "Manual and CSV", ...active },
        { code: "PAUSED", name: "M", ...active },
      ]);
      const { rows: shops } = await pg.query(
        `select shop_domain::text as domain, status, archived_at is not null as marked
           from stores where channel = 'shopify' order by 1`,
      );
      expect(shops).toEqual([
        { domain: "acme-tees.myshopify.com", status: "active", marked: false },
        { domain: "half.myshopify.com", status: "archived", marked: true },
        { domain: "marked.myshopify.com", status: "archived", marked: true },
      ]);
      const { rows: clients } = await pg.query(
        `select code::text as code, status, archived_at = '2026-01-02Z' as kept
           from clients where archived_at is not null order by 1`,
      );
      expect(clients).toEqual([
        { code: "HALF", status: "archived", kept: false },
        { code: "MARKED", status: "archived", kept: true },
      ]);
    });

    // The check of the deploy runbook ("Before the client and store rules migration").
    const FINDS = `select id, channel, shop_domain from stores
       where (channel = 'manual' and shop_domain is not null)
          or (channel = 'shopify'
              and lower(shop_domain::text) !~ '^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$')`;

    it.each([
      ["a manual store with a domain", { channel: "manual", shop_domain: "a.myshopify.com" }],
      ["a domain that is not Shopify's", { shop_domain: "acme.com" }],
    ])("%s stops it, applies nothing, and the runbook's query finds it", async (_, fields) => {
      const { url, pg } = await before(["ACME", "BOLT"]);
      await addStore(pg, "ACME", fields);
      expect((await pg.query(FINDS)).rowCount).toBe(1);
      await expect(migrateTo(url, MIGRATIONS_FOLDER)).rejects.toBeDefined();
      expect(await hasRules(pg)).toBe(false);
      expect((await pg.query("select 1 from stores")).rowCount).toBe(1);
    });
  });
});
