import { Database, schema as s, type TenantScope, type Tx } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { ROLES, type Role } from "@pns/domain";
import { type Sku, skuListSchema, skuSchema } from "@pns/shared";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  api,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  ORIGIN,
  startHarness,
} from "../testing/harness";

// Integration (spec 0014 AC-1 to AC-9, AC-11, AC-12, AC-17, AC-18): the products API, the
// wall between clients for all six roles, and the database rules as `pns_app`.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };

const PRODUCT_NOT_FOUND = { code: "NOT_FOUND", message: "Product not found" };
const CLIENT_NOT_FOUND = { code: "NOT_FOUND", message: "Client not found" };

/** The error behind a query (drizzle wraps pg's error in `cause`). */
async function failure(p: Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { cause?: { code?: string; message?: string } };
    return err.cause ?? (e as Error);
  }
  throw new Error("expected the statement to fail");
}

describe.skipIf(!baseUrl && !process.env.CI)("products API and isolation (spec 0014)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let app: Database;
  let pg: Client; // the owner login, unfiltered, for checks and fixtures
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let adminB: string;
  let n = 0;

  const sql1 = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  const count = async (text: string, params: unknown[] = []) =>
    Number((await sql1<{ n: number }>(`select count(*)::int as n from ${text}`, params))[0]!.n);

  const create = (cookie: string, body: object) =>
    api(h, cookie).post("/api/v1/skus", body) as unknown as Promise<Res>;
  const list = (cookie: string, query = "") =>
    api(h, cookie).get(`/api/v1/skus${query}`) as unknown as Promise<Res>;
  const getOne = (cookie: string, id: string) =>
    api(h, cookie).get(`/api/v1/skus/${id}`) as unknown as Promise<Res>;
  const edit = (cookie: string, id: string, body: object) =>
    request(h.app.getHttpServer())
      .patch(`/api/v1/skus/${id}`)
      .set({ origin: ORIGIN, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}) })
      .send(body) as unknown as Promise<Res>;

  const code = () => `SKU-${++n}`;
  /** A product made over the API by org A's admin. */
  const make = async (extra: object = {}): Promise<Sku> => {
    const res = await create(cookies.admin, {
      clientId: a.c1.id,
      sku: code(),
      name: "Product",
      ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return skuSchema.parse(res.body);
  };
  const listed = async (cookie: string, query = "") => {
    const res = await list(cookie, `?limit=100${query}`);
    expect(res.status).toBe(200);
    return skuListSchema.parse(res.body).items.map((x) => x.id);
  };
  /** Every row a write could leave, so "writes nothing" is one comparison. */
  const written = async () => ({
    skus: await count("skus"),
    barcodes: await count("sku_barcodes"),
    live: await count("sku_barcodes where removed_at is null"),
    audit: await count("audit_log"),
    events: await count("outbox"),
  });
  const auditOf = (id: string, action: string) =>
    sql1(
      `select org_id, client_id, actor_user_id, target_type, changed_fields, details
         from audit_log where target_id = $1 and action = $2`,
      [id, action],
    );
  const eventsOf = (id: string, type: string) =>
    sql1<{ id: string; org_id: string; client_id: string; payload: unknown }>(
      "select id, org_id, client_id, payload from outbox where type = $2 and payload->>'skuId' = $1",
      [id, type],
    );
  const newClient = async (status: string) =>
    (
      await sql1<{ id: string }>(
        `insert into clients (org_id, warehouse_id, code, name, status, archived_at)
         values ($1, $2, $3, 'Extra', $4, $5) returning id`,
        [a.org.id, a.w1.id, `X${++n}`, status, status === "archived" ? new Date() : null],
      )
    )[0]!.id;

  beforeAll(async () => {
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "sku-a");
    b = await makeOrg(h, "sku-b");
    app = new Database({ connectionString: h.tdb.appUrl, poolMax: 2, applicationName: "t" });
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@sku-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c2.id] },
    }));
    adminB = (await makeAdmin(h, b.org.id, "admin@sku-b.test")).cookie;
  }, 180_000);

  afterAll(async () => {
    await pg?.end();
    await app?.close();
    await h?.close();
  });

  // The role table in spec 0014, Security model. Runs first, on exactly three products.
  describe("AC-18: the role table", () => {
    let p1: Sku;
    let p2: Sku;
    let pB: Sku;
    const visible = (): Record<Role, string[]> => ({
      admin: [p1.id, p2.id],
      finance: [p1.id, p2.id],
      supervisor: [p1.id],
      operator: [p1.id],
      client_admin: [p1.id],
      client_viewer: [p2.id],
    });

    beforeAll(async () => {
      p1 = await make({ barcodes: ["111"] });
      p2 = await make({ clientId: a.c2.id, barcodes: ["111"] });
      const res = await create(adminB, { clientId: b.c1.id, sku: "B-1", name: "Org B" });
      pB = skuSchema.parse(res.body);
    });

    it("GET /skus lists exactly the products in each role's scope", async () => {
      for (const role of ROLES) {
        expect((await listed(cookies[role])).sort(), role).toEqual(visible()[role].sort());
        // A client outside the scope is an empty list, not an error; one inside narrows it.
        for (const [clientId, id] of [
          [a.c1.id, p1.id],
          [a.c2.id, p2.id],
          [b.c1.id, pB.id],
        ] as const) {
          expect(await listed(cookies[role], `&clientId=${clientId}`), role).toEqual(
            visible()[role].filter((v) => v === id),
          );
        }
        // Nor does a search reach across: both clients hold barcode 111.
        expect((await listed(cookies[role], "&q=111")).sort(), role).toEqual(
          visible()[role].sort(),
        );
      }
      expect(await listed(adminB)).toEqual([pB.id]);
    });

    it("GET /skus/:id: in scope 200; hidden, other org and missing the same 404, no audit row", async () => {
      const before = await count("audit_log");
      for (const role of ROLES) {
        for (const id of [p1.id, p2.id, pB.id, crypto.randomUUID()]) {
          const res = await getOne(cookies[role], id);
          if (visible()[role].includes(id)) {
            expect(res.status, role).toBe(200);
            expect(skuSchema.parse(res.body).id).toBe(id);
          } else {
            expect([res.status, res.body], role).toEqual([404, PRODUCT_NOT_FOUND]);
          }
        }
      }
      expect(await count("audit_log")).toBe(before);
    });

    it("writes: admin and supervisor only; the others get 403, an authz.denied row and nothing else", async () => {
      for (const role of ["finance", "operator", "client_admin", "client_viewer"] as const) {
        const before = await written();
        const own = visible()[role][0]!;
        const clientId = role === "client_viewer" ? a.c2.id : a.c1.id;
        const made = await create(cookies[role], { clientId, sku: "NOPE", name: "Nope" });
        const changed = await edit(cookies[role], own, { name: "Nope" });
        for (const res of [made, changed]) {
          expect([res.status, res.body.code], role).toEqual([403, "FORBIDDEN"]);
        }
        expect(await written(), role).toEqual({ ...before, audit: before.audit + 2 });
        const rows = await sql1<{ details: unknown }>(
          "select details from audit_log where action = 'authz.denied' and actor_user_id = $1",
          [ids[role]],
        );
        expect(rows.map((r) => r.details)).toEqual(
          expect.arrayContaining([
            { action: "catalog.manage", route: "POST /api/v1/skus" },
            { action: "catalog.manage", route: "PATCH /api/v1/skus/:id" },
          ]),
        );
      }
    });

    it("a supervisor writes for the clients of its warehouse and no other", async () => {
      const made = await create(cookies.supervisor, {
        clientId: a.c1.id,
        sku: "SUP-1",
        name: "By the supervisor",
        barcodes: ["sup-1"],
      });
      expect(made.status).toBe(201);
      const id = skuSchema.parse(made.body).id;
      const changed = await edit(cookies.supervisor, id, { weightOz: 3, barcodes: ["sup-2"] });
      expect(changed.status).toBe(200);
      expect(changed.body).toMatchObject({ weightOz: 3, barcodes: ["sup-2"] });
      const before = await written();
      for (const clientId of [a.c2.id, b.c1.id]) {
        const res = await create(cookies.supervisor, { clientId, sku: "SUP-2", name: "x" });
        expect([res.status, res.body]).toEqual([404, CLIENT_NOT_FOUND]);
      }
      for (const hidden of [p2.id, pB.id, crypto.randomUUID()]) {
        const res = await edit(cookies.supervisor, hidden, { name: "x" });
        expect([res.status, res.body]).toEqual([404, PRODUCT_NOT_FOUND]);
      }
      expect(await written()).toEqual(before);
    });

    it("a forged key is refused, on create and on edit", async () => {
      const before = await written();
      for (const forged of [
        { orgId: b.org.id },
        { status: "archived" },
        { imageUrl: "https://example.com/x.png" },
      ]) {
        const body = { clientId: a.c1.id, sku: "FORGED", name: "x", ...forged };
        expect((await create(cookies.admin, body)).status).toBe(422);
        expect((await edit(cookies.admin, p1.id, { name: "x", ...forged })).status).toBe(422);
      }
      expect((await edit(cookies.admin, p1.id, { clientId: a.c2.id })).status).toBe(422);
      expect(await written()).toEqual(before);
    });

    it("signed out gets 401 on all four; an admin without two factor gets 403", async () => {
      const body = { clientId: a.c1.id, sku: "X", name: "x" };
      const all = async (cookie: string) => [
        await list(cookie),
        await getOne(cookie, p1.id),
        await create(cookie, body),
        await edit(cookie, p1.id, { name: "x" }),
      ];
      expect((await all("")).map((r) => r.status)).toEqual([401, 401, 401, 401]);
      const { cookie } = await invitePerson(h, cookies.admin, { role: "admin" });
      expect((await all(cookie)).map((r) => r.body.code)).toEqual(
        Array(4).fill("MFA_ENROLLMENT_REQUIRED"),
      );
    });

    it("GET /me lists catalog.manage for admin and supervisor only (AC-9)", async () => {
      for (const role of ROLES) {
        const me = (await api(h, cookies[role]).get("/api/v1/me")) as unknown as Res;
        expect((me.body.permissions as string[]).includes("catalog.manage"), role).toBe(
          role === "admin" || role === "supervisor",
        );
      }
    });
  });

  describe("AC-1: create", () => {
    it("writes the product, its barcodes, one audit row and one event; the relay sends no job", async () => {
      const res = await create(cookies.admin, {
        clientId: a.c1.id,
        sku: " Tee-Full ",
        name: " Black tee ",
        barcodes: ["b-2", " a-1 "],
        weightOz: 5.25,
        lengthIn: 10,
        widthIn: 8.5,
        heightIn: 0.29,
        handlingFlags: ["hazmat", "fragile"],
        reorderLevel: 12,
        safetyStock: 3,
      });
      expect(res.status).toBe(201);
      const id = String(res.body.id);
      expect(res.body).toEqual({
        id,
        client: { id: a.c1.id, code: "C1", name: "C1" },
        sku: "Tee-Full",
        name: "Black tee",
        imageUrl: null,
        barcodes: ["a-1", "b-2"],
        weightOz: 5.25,
        lengthIn: 10,
        widthIn: 8.5,
        heightIn: 0.29,
        handlingFlags: ["fragile", "hazmat"],
        reorderLevel: 12,
        safetyStock: 3,
        status: "active",
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      expect(
        await sql1(
          "select org_id, client_id, status, image_url, archived_at from skus where id = $1",
          [id],
        ),
      ).toEqual([
        {
          org_id: a.org.id,
          client_id: a.c1.id,
          status: "active",
          image_url: null,
          archived_at: null,
        },
      ]);
      const audit = await auditOf(id, "sku.created");
      expect(audit).toEqual([
        {
          org_id: a.org.id,
          client_id: a.c1.id,
          actor_user_id: ids.admin,
          target_type: "sku",
          changed_fields: [],
          details: { barcodeCount: 2 },
        },
      ]);
      const events = await eventsOf(id, "sku.created");
      expect(events).toEqual([
        {
          id: expect.any(String) as string,
          org_id: a.org.id,
          client_id: a.c1.id,
          payload: { skuId: id },
        },
      ]);
      // No code, name or barcode in either (AC-17). Ids are taken out first: a random one can
      // hold "a-1" by chance.
      const written = JSON.stringify([audit, events]).replace(
        /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
        "id",
      );
      expect(written).not.toMatch(/tee|a-1|b-2/i);
      await expect
        .poll(() => count("outbox where id = $1 and sent_at is not null", [events[0]!.id]), {
          timeout: 15_000,
          interval: 200,
        })
        .toBe(1);
      expect(await count("pgboss.job where data->>'eventId' = $1", [events[0]!.id])).toBe(0);
      // It reads back the same by id, and comes first in the list.
      expect((await getOne(cookies.client_admin, id)).body).toEqual(res.body);
      expect((await listed(cookies.admin))[0]).toBe(id);
    });

    it("needs only a client, a code and a name", async () => {
      const p = await make();
      expect(p).toMatchObject({
        barcodes: [],
        weightOz: null,
        lengthIn: null,
        handlingFlags: [],
        reorderLevel: null,
        safetyStock: 0,
      });
    });

    it("writes nothing when the last write fails", async () => {
      await sql1(`
        create function test_fail_sku_event() returns trigger language plpgsql as $f$
        begin raise exception 'forced failure'; end $f$;
        create trigger test_fail_sku_event before insert on outbox
          for each row when (new.type like 'sku.%') execute function test_fail_sku_event();`);
      try {
        const before = await written();
        const body = { clientId: a.c1.id, sku: "ROLLBACK", name: "x", barcodes: ["rb"] };
        expect((await create(cookies.admin, body)).status).toBe(500);
        expect(await written()).toEqual(before);
      } finally {
        await sql1(`drop trigger test_fail_sku_event on outbox;
                    drop function test_fail_sku_event();`);
      }
    });
  });

  // Every rule has its own unit test (packages/domain/src/skus); this pins the API's answer.
  it("AC-2, AC-8: a broken rule answers 422 naming the field, never its value, and writes nothing", async () => {
    const p = await make();
    const before = await written();
    const cases: [object, string][] = [
      [{ sku: "secret\nvalue" }, "sku"],
      [{ name: "" }, "name"],
      [{ barcodes: ["secret", "secret"] }, "barcodes.1"],
      [{ barcodes: Array.from({ length: 21 }, (_, i) => `b${i}`) }, "barcodes"],
      [{ weightOz: 1.005 }, "weightOz"],
      [{ lengthIn: 1, widthIn: 2 }, "heightIn"],
      [{ handlingFlags: ["secret"] }, "handlingFlags.0"],
      [{ reorderLevel: -1 }, "reorderLevel"],
      [{ safetyStock: null }, "safetyStock"],
    ];
    for (const [fields, path] of cases) {
      for (const res of [
        await create(cookies.admin, { clientId: a.c1.id, sku: "OK", name: "ok", ...fields }),
        await edit(cookies.admin, p.id, fields),
      ]) {
        expect([res.status, res.body.code], path).toEqual([422, "VALIDATION_FAILED"]);
        const { issues } = res.body.details as { issues: { path: string }[] };
        expect(issues.map((i) => i.path)).toContain(path);
        expect(JSON.stringify(res.body)).not.toContain("secret");
      }
    }
    expect((await edit(cookies.admin, p.id, {})).status).toBe(422);
    expect(await written()).toEqual(before);
  });

  describe("AC-3: the code is unique per client", () => {
    it("in any letter case and whatever the status; free for another client", async () => {
      const p = await make({ sku: "Dup-1" });
      await sql1("update skus set status = 'archived', archived_at = now() where id = $1", [p.id]);
      const before = await written();
      const res = await create(cookies.admin, { clientId: a.c1.id, sku: "dUP-1", name: "x" });
      expect([res.status, res.body]).toEqual([
        409,
        {
          code: "SKU_CODE_TAKEN",
          message: "This SKU is already used for this client",
          details: { field: "sku" },
        },
      ]);
      expect(await written()).toEqual(before);
      await make({ clientId: a.c2.id, sku: "dup-1" });
    });

    it("two creates at the same moment give one 201 and one 409", async () => {
      const body = { clientId: a.c1.id, sku: "RACE-1", name: "x", barcodes: ["race-b", "race-a"] };
      const both = await Promise.all([
        create(cookies.admin, body),
        create(cookies.supervisor, { ...body, sku: "race-1" }),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await count("skus where sku = 'RACE-1'")).toBe(1);
    });
  });

  describe("AC-4: a live barcode belongs to one product of a client", () => {
    it("names the position and the holder, writes nothing, and is free for another client", async () => {
      const holder = await make({ barcodes: ["taken"] });
      const before = await written();
      const body = { clientId: a.c1.id, sku: code(), name: "x", barcodes: ["zz", "free", "taken"] };
      const res = await create(cookies.admin, body);
      expect([res.status, res.body.code, res.body.details]).toEqual([
        409,
        "BARCODE_TAKEN",
        { field: "barcodes", index: 2, skuId: holder.id },
      ]);
      expect(JSON.stringify(res.body)).not.toContain("taken");
      expect(await written()).toEqual(before);
      await make({ clientId: a.c2.id, barcodes: ["taken"] });
      // Compared exactly: another letter case is another barcode.
      await make({ barcodes: ["TAKEN"] });
    });

    it("a removed barcode can be used again, on another product or the same one", async () => {
      const first = await make({ barcodes: ["again"] });
      const second = await make();
      const blocked = await edit(cookies.admin, second.id, { barcodes: ["again"] });
      expect(blocked.body.code).toBe("BARCODE_TAKEN");
      expect((await edit(cookies.admin, first.id, { barcodes: [] })).body.barcodes).toEqual([]);
      const took = await edit(cookies.admin, second.id, { barcodes: ["again"] });
      expect([took.status, took.body.barcodes]).toEqual([200, ["again"]]);
      await edit(cookies.admin, second.id, { barcodes: [] });
      const back = await edit(cookies.admin, first.id, { barcodes: ["again"] });
      expect([back.status, back.body.barcodes]).toEqual([200, ["again"]]);
      // Nothing was deleted: three rows, one live.
      expect(await count("sku_barcodes where barcode = 'again'")).toBe(3);
      expect(await count("sku_barcodes where barcode = 'again' and removed_at is null")).toBe(1);
    });

    it("two products taking the same barcodes at once: one 201, one 409, no deadlock", async () => {
      const body = (barcodes: string[]) => ({
        clientId: a.c1.id,
        sku: code(),
        name: "x",
        barcodes,
      });
      const both = await Promise.all([
        create(cookies.admin, body(["one-1", "one-2", "one-3"])),
        create(cookies.supervisor, body(["one-3", "one-2", "one-1"])),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    });
  });

  it("AC-5: which clients accept products", async () => {
    for (const status of ["onboarding", "active", "paused"]) {
      await make({ clientId: await newClient(status) });
    }
    const before = await written();
    for (const clientId of [b.c1.id, crypto.randomUUID()]) {
      const res = await create(cookies.admin, { clientId, sku: "X", name: "x" });
      expect([res.status, res.body]).toEqual([404, CLIENT_NOT_FOUND]);
    }
    // The database keeps a client's two archive marks together (spec 0015 AC-12).
    const clientId = await newClient("archived");
    const res = await create(cookies.admin, { clientId, sku: "X", name: "x" });
    expect([res.status, res.body.code]).toEqual([409, "CLIENT_ARCHIVED"]);
    expect(await written()).toEqual(before);
  });

  it("a create that crosses an archive is refused and leaves nothing (spec 0015 review)", async () => {
    const clientId = await newClient("active");
    const before = await written();
    const archive = new Client({ connectionString: h.tdb.url });
    await archive.connect();
    try {
      // The archive holds the client row as the real command does, not committed yet.
      await archive.query("begin");
      await archive.query("select id from clients where id = $1 for update", [clientId]);
      await archive.query(
        "update clients set status = 'archived', archived_at = now() where id = $1",
        [clientId],
      );
      const sent = Promise.resolve(
        create(cookies.admin, { clientId, sku: "LATE", name: "Late", barcodes: ["late-1"] }),
      );
      // Past its first read, the create waits for the archive on the foreign key.
      await expect
        .poll(() =>
          count(
            "pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0",
          ),
        )
        .toBe(1);
      await archive.query("commit");
      const res = await sent;
      expect([res.status, res.body.code]).toEqual([409, "CLIENT_ARCHIVED"]);
    } finally {
      await archive.end();
    }
    expect(await written()).toEqual(before);
  });

  describe("AC-6: list and search", () => {
    let clientId: string;
    const search = (q: string) =>
      listed(cookies.admin, `&clientId=${clientId}&q=${encodeURIComponent(q)}`);

    beforeAll(async () => {
      clientId = await newClient("active");
    });

    it("finds by part of the code or name in any letter case, or by a whole live barcode", async () => {
      const p = await make({ clientId, sku: "Mug-RED", name: "Red mug", barcodes: ["00012345"] });
      const odd = await make({ clientId, sku: "100%_\\x", name: "Odd" });
      expect(await search("ug-r")).toEqual([p.id]);
      expect(await search("RED M")).toEqual([p.id]);
      expect(await search("  00012345 ")).toEqual([p.id]);
      expect(await search("0001234")).toEqual([]); // part of a barcode is not a match
      // The pattern signs are plain characters.
      for (const q of ["%", "_", "\\", "100%_\\"]) expect(await search(q), q).toEqual([odd.id]);
      expect((await search("   ")).sort()).toEqual([p.id, odd.id].sort());
      await edit(cookies.admin, p.id, { barcodes: [] });
      expect(await search("00012345")).toEqual([]);
    });

    it("leaves out archived products and the products of archived clients; by id they still read", async () => {
      const gone = await make({ clientId, sku: "GONE" });
      await sql1("update skus set status = 'archived', archived_at = now() where id = $1", [
        gone.id,
      ]);
      const otherClient = await newClient("active");
      const orphan = await make({ clientId: otherClient });
      await sql1("update clients set status = 'archived', archived_at = now() where id = $1", [
        otherClient,
      ]);
      const all = await listed(cookies.admin);
      expect(all).not.toContain(gone.id);
      expect(all).not.toContain(orphan.id);
      expect((await getOne(cookies.admin, gone.id)).body.status).toBe("archived");
      expect((await getOne(cookies.admin, orphan.id)).status).toBe(200);
    });

    it("pages newest first over rows that share a timestamp, none skipped or repeated", async () => {
      const paged = await newClient("active");
      await sql1(
        `insert into skus (org_id, client_id, sku, name, created_at)
         select $1, $2, 'P' || g, 'Paged', '2026-01-01T00:00:00.123456Z' from generate_series(1, 5) g`,
        [a.org.id, paged],
      );
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const res = await list(
          cookies.admin,
          `?limit=2&clientId=${paged}${cursor ? `&cursor=${cursor}` : ""}`,
        );
        const page = skuListSchema.parse(res.body);
        seen.push(...page.items.map((x) => x.id));
        cursor = page.nextCursor;
      } while (cursor);
      const expected = await sql1<{ id: string }>(
        "select id from skus where client_id = $1 order by created_at desc, id desc",
        [paged],
      );
      expect(seen).toEqual(expected.map((r) => r.id));
    });

    it("refuses a bad query with 422", async () => {
      for (const query of [
        "?clientId=x",
        "?limit=0",
        "?limit=101",
        "?cursor=x",
        `?q=${"x".repeat(101)}`,
        "?q=%00",
      ]) {
        expect((await list(cookies.admin, query)).status, query).toBe(422);
      }
      expect((await getOne(cookies.admin, "not-a-uuid")).status).toBe(400);
    });
  });

  describe("AC-8: edit", () => {
    it("changes only what was sent, with one audit row and one event naming the fields", async () => {
      const p = await make({ barcodes: ["e-1", "e-2"], weightOz: 5, reorderLevel: 4 });
      const res = await edit(cookies.admin, p.id, {
        name: "Renamed",
        weightOz: null,
        lengthIn: 1,
        widthIn: 2,
        heightIn: 3.5,
        handlingFlags: ["liquid"],
        safetyStock: 2,
        reorderLevel: 4, // the same value: not a change
        barcodes: ["e-3", "e-2"],
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        ...p,
        name: "Renamed",
        weightOz: null,
        lengthIn: 1,
        widthIn: 2,
        heightIn: 3.5,
        handlingFlags: ["liquid"],
        safetyStock: 2,
        barcodes: ["e-2", "e-3"], // the one that stayed is older
        updatedAt: expect.any(String) as string,
      });
      const fields = [
        "name",
        "weight_oz",
        "length_in",
        "width_in",
        "height_in",
        "handling_flags",
        "safety_stock",
        "barcodes",
      ];
      const audit = await auditOf(p.id, "sku.updated");
      expect(audit).toEqual([
        {
          org_id: a.org.id,
          client_id: a.c1.id,
          actor_user_id: ids.admin,
          target_type: "sku",
          changed_fields: fields,
          details: { barcodesAdded: 1, barcodesRemoved: 1 },
        },
      ]);
      const events = await eventsOf(p.id, "sku.updated");
      expect(events.map((e) => [e.client_id, e.payload])).toEqual([
        [a.c1.id, { skuId: p.id, changedFields: fields }],
      ]);
      expect(JSON.stringify([audit, events])).not.toMatch(/Renamed|e-\d"/);
    });

    it("an edit that changes nothing answers 200 and writes nothing", async () => {
      const p = await make({
        barcodes: ["same-1", "same-2"],
        weightOz: 1.1,
        handlingFlags: ["fragile", "liquid"],
      });
      const before = await written();
      const res = await edit(cookies.admin, p.id, {
        sku: p.sku,
        name: p.name,
        weightOz: 1.1,
        lengthIn: null,
        widthIn: null,
        heightIn: null,
        handlingFlags: ["liquid", "fragile"],
        reorderLevel: null,
        safetyStock: 0,
        barcodes: ["same-2", "same-1"],
      });
      expect([res.status, res.body]).toEqual([200, p]);
      expect(await written()).toEqual(before);
    });

    it("a barcode only edit names barcodes and moves updatedAt", async () => {
      const p = await make();
      const res = await edit(cookies.admin, p.id, { barcodes: ["only"] });
      expect(Date.parse(String(res.body.updatedAt))).toBeGreaterThan(Date.parse(p.updatedAt));
      expect((await auditOf(p.id, "sku.updated"))[0]).toMatchObject({
        changed_fields: ["barcodes"],
        details: { barcodesAdded: 1, barcodesRemoved: 0 },
      });
    });

    it("the code may change, also only in letter case, but not to a taken one", async () => {
      const taken = await make();
      const p = await make({ sku: "case-1" });
      expect((await edit(cookies.admin, p.id, { sku: "CASE-1" })).body.sku).toBe("CASE-1");
      const before = await written();
      const res = await edit(cookies.admin, p.id, {
        sku: taken.sku.toLowerCase(),
        barcodes: ["never"],
      });
      expect([res.status, res.body.code, res.body.details]).toEqual([
        409,
        "SKU_CODE_TAKEN",
        { field: "sku" },
      ]);
      expect(await written()).toEqual(before);
    });

    it("a taken barcode undoes the whole edit", async () => {
      const holder = await make({ barcodes: ["held"] });
      const p = await make({ barcodes: ["mine"] });
      const before = await written();
      const res = await edit(cookies.admin, p.id, { name: "Lost", barcodes: ["held"] });
      expect([res.status, res.body.details]).toEqual([
        409,
        { field: "barcodes", index: 0, skuId: holder.id },
      ]);
      expect(await written()).toEqual(before);
      expect((await getOne(cookies.admin, p.id)).body).toEqual(p);
    });

    it("two edits at once run one after the other and both count", async () => {
      const p = await make();
      const both = await Promise.all([
        edit(cookies.admin, p.id, { barcodes: ["w-1"], weightOz: 2 }),
        edit(cookies.supervisor, p.id, { barcodes: ["w-2"], safetyStock: 9 }),
      ]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      const now = skuSchema.parse((await getOne(cookies.admin, p.id)).body);
      expect(now).toMatchObject({ weightOz: 2, safetyStock: 9 });
      // The later full list won: one live barcode, never both.
      expect(now.barcodes).toHaveLength(1);
      expect(await auditOf(p.id, "sku.updated")).toHaveLength(2);
    });

    /**
     * Makes two requests deadlock, every time: `first` is held just before it adds `held`;
     * `second` then runs until it waits for `first`; let go, `first` waits for `second`.
     * Fails unless Postgres counted a deadlock.
     */
    async function crossing(held: string, first: () => Promise<Res>, second: () => Promise<Res>) {
      const deadlocks = async () =>
        Number(
          (
            await sql1<{ n: string }>(
              "select deadlocks as n from pg_stat_database where datname = current_database()",
            )
          )[0]!.n,
        );
      const waiting = (locktype: string) =>
        expect
          .poll(() =>
            count(
              `pg_locks where locktype = $1 and not granted and pid in
                 (select pid from pg_stat_activity where datname = current_database())`,
              [locktype],
            ),
          )
          .toBe(1);
      const before = await deadlocks();
      await sql1(`
        create function test_hold_barcode() returns trigger language plpgsql as $f$
        begin perform pg_advisory_xact_lock_shared(4014); return new; end $f$;
        create trigger test_hold_barcode before insert on sku_barcodes
          for each row when (new.barcode = '${held}') execute function test_hold_barcode();`);
      try {
        await sql1("select pg_advisory_lock(4014)");
        const one = first().then((r) => r); // a supertest request starts at its `then`
        await waiting("advisory");
        const two = second().then((r) => r);
        await waiting("transactionid");
        await sql1("select pg_advisory_unlock(4014)");
        const answers = await Promise.all([one, two]);
        await expect.poll(deadlocks, { timeout: 10_000 }).toBeGreaterThan(before);
        return answers;
      } finally {
        await sql1("select pg_advisory_unlock_all()");
        await sql1(`drop trigger test_hold_barcode on sku_barcodes;
                    drop function test_hold_barcode();`);
      }
    }

    it("two edits that trade barcodes at once are refused as taken, never a 500", async () => {
      const p1 = await make({ barcodes: ["trade-x"] });
      const p2 = await make({ barcodes: ["trade-y"] });
      const both = await crossing(
        "trade-y",
        () => edit(cookies.admin, p1.id, { barcodes: ["trade-y"] }),
        () => edit(cookies.supervisor, p2.id, { barcodes: ["trade-x"] }),
      );
      // As one after the other: each finds its barcode still on the other product.
      expect(both.map((r) => [r.status, r.body.code])).toEqual([
        [409, "BARCODE_TAKEN"],
        [409, "BARCODE_TAKEN"],
      ]);
      expect((await getOne(cookies.admin, p1.id)).body).toEqual(p1);
      expect((await getOne(cookies.admin, p2.id)).body).toEqual(p2);
    }, 30_000);

    it("a create and an edit that cross: the edit is saved once, the create is refused", async () => {
      const p = await make({ barcodes: ["cross-x"] });
      const both = await crossing(
        "cross-x",
        () =>
          create(cookies.supervisor, {
            clientId: a.c1.id,
            sku: code(),
            name: "x",
            barcodes: ["cross-w", "cross-x"],
          }),
        () => edit(cookies.admin, p.id, { barcodes: ["cross-w"] }),
      );
      expect(both.map((r) => r.status)).toEqual([409, 200]);
      expect(await auditOf(p.id, "sku.updated")).toHaveLength(1);
      expect(await eventsOf(p.id, "sku.updated")).toHaveLength(1);
    }, 30_000);

    it("refuses an archived product and a product of an archived client", async () => {
      const p = await make();
      await sql1("update skus set status = 'archived', archived_at = now() where id = $1", [p.id]);
      const clientId = await newClient("active");
      const orphan = await make({ clientId });
      await sql1("update clients set status = 'archived', archived_at = now() where id = $1", [
        clientId,
      ]);
      const before = await written();
      const first = await edit(cookies.admin, p.id, { name: "x" });
      expect([first.status, first.body.code]).toEqual([409, "SKU_ARCHIVED"]);
      // Either mark counts, and the answer says so too, so no Edit shows on it.
      await sql1("update skus set status = 'active' where id = $1", [p.id]);
      expect((await edit(cookies.admin, p.id, { name: "x" })).body.code).toBe("SKU_ARCHIVED");
      expect((await getOne(cookies.admin, p.id)).body.status).toBe("archived");
      const second = await edit(cookies.admin, orphan.id, { name: "x" });
      expect([second.status, second.body.code]).toEqual([409, "CLIENT_ARCHIVED"]);
      expect(await written()).toEqual(before);
    });
  });

  it("AC-12: an answer carries the stored photo link", async () => {
    const p = await make();
    expect(p.imageUrl).toBeNull();
    await sql1("update skus set image_url = 'https://img.example/1.png' where id = $1", [p.id]);
    expect((await getOne(cookies.admin, p.id)).body.imageUrl).toBe("https://img.example/1.png");
  });

  it("AC-11: the database holds the rules by itself, as pns_app", async () => {
    const mine = await make({ barcodes: ["db-1"] });
    const theirs = await make({ clientId: a.c2.id, barcodes: ["db-2"] });
    const c1: TenantScope = { orgId: a.org.id, clientIds: [a.c1.id], userId: null };
    const all: TenantScope = { ...c1, clientIds: "all" };
    const row = { orgId: a.org.id, clientId: a.c1.id, skuId: mine.id, barcode: "db-3" };
    const run = (scope: TenantScope, fn: (tx: Tx) => Promise<unknown>) =>
      failure(app.withScope(scope, fn));

    for (const denied of [
      (tx: Tx) => tx.update(s.skus).set({ clientId: a.c2.id }).where(eq(s.skus.id, mine.id)),
      (tx: Tx) => tx.update(s.skus).set({ orgId: b.org.id }).where(eq(s.skus.id, mine.id)),
      (tx: Tx) => tx.delete(s.skuBarcodes),
      (tx: Tx) => tx.update(s.skuBarcodes).set({ barcode: "x" }),
    ]) {
      expect((await run(all, denied)).message).toMatch(/permission denied/);
    }
    expect(
      await run(all, (tx) => tx.insert(s.skuBarcodes).values({ ...row, skuId: theirs.id })),
    ).toMatchObject({ code: "23503" });
    expect(
      await run(all, (tx) => tx.insert(s.skuBarcodes).values({ ...row, barcode: "db-1" })),
    ).toMatchObject({ code: "23505" });
    // From client C1's scope, C2's product and barcode do not exist.
    await app.withScope(c1, async (tx) => {
      expect(await tx.select().from(s.skus).where(eq(s.skus.id, theirs.id))).toEqual([]);
      expect(
        await tx.select().from(s.skuBarcodes).where(eq(s.skuBarcodes.skuId, theirs.id)),
      ).toEqual([]);
    });
  });
});
