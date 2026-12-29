import { randomUUID } from "node:crypto";
import { type ClientRequest, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { Logger } from "@nestjs/common";
import { csvSourceId, Database, importOrder } from "@pns/db";
import { testBaseUrl } from "@pns/db/testing";
import { IMPORT_FIELD_LABELS, IMPORT_FIELDS, type Role, ROLES } from "@pns/domain";
import {
  IMPORT_FILE_BYTES_MAX,
  type ImportJob,
  importJobSchema,
  type ImportRows,
  importRowsSchema,
} from "@pns/shared";
import { Client } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DATA_PROTECTION } from "../infra.module";
import {
  api,
  type Harness,
  makeAdmin,
  makeOrg,
  makeRoles,
  ORIGIN,
  startHarness,
} from "../testing/harness";
import { CsvUploadInterceptor } from "./upload.interceptor";

// Integration (spec 0025, PR 1): an order file over HTTP, on a real database as the app login.
// Made up people and shops only.
const baseUrl = testBaseUrl();
type Org = Awaited<ReturnType<typeof makeOrg>>;
interface Res {
  status: number;
  body: Record<string, unknown>;
  text: string;
  headers: Record<string, string>;
}

const HEADER = "Order,Name,Address 1,City,State,ZIP,Country,SKU,Quantity";
const line = (reference: string, change: Partial<Record<string, string>> = {}) =>
  [
    reference,
    change.name ?? "Jane Smith",
    change.address ?? "1 Main St",
    change.city ?? "Austin",
    change.state ?? "TX",
    change.zip ?? "78701",
    change.country ?? "",
    change.sku ?? "TEE",
    change.quantity ?? "2",
  ].join(",");
const csv = (...lines: string[]) => [HEADER, ...lines].join("\r\n");
const NOT_FOUND = { code: "NOT_FOUND", message: "Import not found" };

describe.skipIf(!baseUrl && !process.env.CI)("order files over HTTP (spec 0025)", () => {
  let h: Harness;
  let a: Org;
  let b: Org;
  let app: Database;
  let pg: Client;
  let cookies: Record<Role, string>;
  let ids: Record<Role, string>;
  let otherAdmin: string;
  const logged: unknown[] = [];

  const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;

  beforeAll(async () => {
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    h = await startHarness(baseUrl ?? "");
    a = await makeOrg(h, "imp-a");
    b = await makeOrg(h, "imp-b");
    app = new Database({ connectionString: h.tdb.appUrl, poolMax: 2, applicationName: "t" });
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    await rows("update clients set status = 'active'");
    await rows(
      `insert into stores (org_id, client_id, channel, name)
       select org_id, id, 'manual', 'Manual and CSV' from clients`,
    );
    await rows(
      `insert into skus (org_id, client_id, sku, name, status, archived_at)
       select c.org_id, c.id, k.sku, k.name, k.status,
              case when k.status = 'archived' then now() end
         from clients c, (values ('TEE', 'Black tee', 'active'), ('MUG', 'Mug', 'active'),
                                 ('OLD', 'Old mug', 'archived')) k (sku, name, status)`,
    );
    ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@imp-a.test"), {
      supervisor: { warehouseIds: [a.w1.id] },
      operator: { warehouseIds: [a.w1.id] },
      client_admin: { clientIds: [a.c1.id] },
      client_viewer: { clientIds: [a.c1.id] },
    }));
    otherAdmin = (await makeAdmin(h, b.org.id, "admin@imp-b.test")).cookie;
  }, 180_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await pg?.end();
    await app?.close();
    await h?.close();
  });

  /** The harness sends JSON only. */
  const multipart = (cookie: string) =>
    request(h.app.getHttpServer())
      .post("/api/v1/imports")
      .set({ cookie, origin: ORIGIN, "sec-fetch-site": "same-origin" });
  let files = 0;
  /** A text gets some empty lines at its end, so each is another file; `same` sends it as it is. */
  const upload = async (
    file: string | Buffer,
    { cookie = cookies.admin, clientId = a.c1.id, name = "orders.csv", same = false } = {},
  ) => {
    const bytes = typeof file === "string" && !same ? file + "\n".repeat(++files) : file;
    return (await multipart(cookie)
      .field("clientId", clientId)
      .attach("file", Buffer.from(bytes as string), name)) as unknown as Res;
  };
  const uploaded = async (file: string | Buffer, options?: Parameters<typeof upload>[1]) => {
    const res = await upload(file, options);
    expect(res.status, res.text).toBe(201);
    return importJobSchema.parse(res.body);
  };
  const get = (path: string, cookie = cookies.admin) =>
    api(h, cookie).get(`/api/v1/imports/${path}`) as unknown as Promise<Res>;
  const remap = (id: string, mapping: object, cookie = cookies.admin) =>
    api(h, cookie).put(`/api/v1/imports/${id}/mapping`, { mapping }) as unknown as Promise<Res>;
  const start = (id: string, cookie = cookies.admin, key: string | null = randomUUID()) =>
    request(h.app.getHttpServer())
      .post(`/api/v1/imports/${id}/start`)
      .set({ cookie, origin: ORIGIN, "sec-fetch-site": "same-origin" })
      .set(key === null ? {} : { "idempotency-key": key }) as unknown as Promise<Res>;
  /** The worker runs in the API here, so a started import ends by itself. */
  const ended = async (id: string) => {
    await vi.waitFor(async () => expect((await get(id)).body.status).toMatch(/^(done|failed)$/), {
      timeout: 30_000,
      interval: 200,
    });
    return importJobSchema.parse((await get(id)).body);
  };
  const rowsOf = async (id: string, query = ""): Promise<ImportRows["items"]> => {
    const res = await get(`${id}/rows?limit=100${query}`);
    expect(res.status, res.text).toBe(200);
    return importRowsSchema.parse(res.body).items;
  };
  const sum = ({ counts }: ImportJob) =>
    counts.ready + counts.willWait + counts.alreadyImported + counts.error;
  /** All an upload could leave behind. */
  const written = async () =>
    (
      await rows(
        `select (select count(*)::int from import_jobs) as jobs,
                (select count(*)::int from import_rows) as rows,
                (select count(*)::int from orders) as orders,
                (select count(*)::int from audit_log where action like 'import.%') as audit`,
      )
    )[0];

  /** An order that is there already, as the import of PR 2 will make it. */
  async function placeOrder(reference: string) {
    const [store] = await rows<{ id: string }>(
      "select id from stores where client_id = $1 and channel = 'manual'",
      [a.c1.id],
    );
    const storeId = store!.id;
    const { order } = await app.withScope(
      { orgId: a.org.id, clientIds: "all", userId: null },
      (tx) =>
        importOrder(tx, h.app.get(DATA_PROTECTION), {
          storeId,
          source: "csv",
          sourceId: csvSourceId(storeId, { orderId: reference, content: {} }),
          placedAt: new Date(),
          shipTo: { name: "Jane Smith" },
          lines: [{ title: "Tee", quantity: 1 }],
        }),
    );
    return order;
  }

  describe("AC-11: who may do it", () => {
    const calls = (id: string): [string, (cookie: string) => Promise<Res>][] => [
      ["upload", (cookie) => upload(csv(line("1")), { cookie })],
      ["read", (c) => get(id, c)],
      ["rows", (c) => get(`${id}/rows`, c)],
      ["mapping", (c) => remap(id, {}, c)],
      ["errors", (c) => get(`${id}/errors.csv`, c)],
      ["template", (c) => get("template.csv", c)],
      ["start", (c) => start(id, c)],
    ];

    it("signed out is 401; operators, finance and client viewers get 403", async () => {
      const { id } = await uploaded(csv(line("1")));
      const before = await written();
      for (const [name, call] of calls(id)) {
        expect((await call("")).status, name).toBe(401);
        for (const role of ["operator", "finance", "client_viewer"] as const) {
          expect((await call(cookies[role])).status, `${name} ${role}`).toBe(403);
        }
      }
      expect(await written()).toEqual(before);
    });

    it("admins, supervisors and client admins may do all of it for their client", async () => {
      const allowed = ROLES.filter((r) => !["operator", "finance", "client_viewer"].includes(r));
      expect(allowed).toHaveLength(3);
      for (const role of allowed) {
        const { id, mapping } = await uploaded(csv(line(`ROLE-${role}`)), {
          cookie: cookies[role],
        });
        for (const [name, call] of calls(id)) {
          // The change of the columns above took them all away.
          if (name === "start") await remap(id, mapping, cookies[role]);
          expect((await call(cookies[role])).status, `${name} ${role}`).toBeLessThan(300);
        }
        await ended(id);
      }
    });

    it("another client's or org's import, and a client outside the scope, is 404", async () => {
      const far = await uploaded(csv(line("1")), { clientId: a.c2.id });
      const own = await uploaded(csv(line("1")));
      const foreign = await uploaded(csv(line("1")), { cookie: otherAdmin, clientId: b.c1.id });
      const before = await written();
      const stored = () => rows("select * from import_jobs order by id");
      const jobs = await stored();
      for (const [id, cookie] of [
        [far.id, cookies.client_admin],
        [far.id, cookies.supervisor],
        [foreign.id, cookies.admin],
        [own.id, otherAdmin],
        [randomUUID(), cookies.admin],
      ] as const) {
        for (const [name, call] of calls(id)) {
          if (name === "upload" || name === "template") continue;
          const res = await call(cookie);
          expect(res.status, name).toBe(404);
          expect(JSON.parse(res.text), name).toEqual(NOT_FOUND);
        }
      }
      for (const [clientId, cookie] of [
        [a.c2.id, cookies.client_admin],
        [a.c2.id, cookies.supervisor],
        [b.c1.id, cookies.admin],
        [randomUUID(), cookies.admin],
      ] as const) {
        const res = await upload(csv(line("1")), { clientId, cookie });
        expect([res.status, res.body]).toEqual([
          404,
          { code: "NOT_FOUND", message: "Client not found" },
        ]);
      }
      expect(await written()).toEqual(before);
      expect(await stored()).toEqual(jobs);
    });
  });

  describe("AC-1: the upload", () => {
    it("reads the file, keeps its rows encrypted and says who did it", async () => {
      const job = await uploaded(`\ufeff${csv(line("A-1"), line("A-2"))}`, {
        cookie: cookies.client_admin,
        name: "décembre\u202e.csv",
      });
      expect(job).toMatchObject({
        clientId: a.c1.id,
        fileName: "décembre.csv",
        status: "previewed",
        rowCount: 2,
        counts: { ready: 2, willWait: 0, alreadyImported: 0, error: 0 },
        outcomes: { pending: 2, created: 0, alreadyImported: 0, error: 0 },
        header: HEADER.split(","),
        missingFields: [],
        errorCode: null,
        startedAt: null,
        purged: false,
      });
      expect(Date.parse(job.purgeAfter) - Date.parse(job.createdAt)).toBe(30 * 86_400_000);
      const stored = JSON.stringify([
        await rows("select * from import_jobs where id = $1", [job.id]),
        await rows("select * from import_rows where job_id = $1", [job.id]),
      ]);
      expect(stored).toMatch(/"cells_enc":"v1:[^:]+:/);
      expect(stored).not.toMatch(/Jane|Main St|Austin|78701/);
      expect(
        await rows(
          `select action, actor_user_id, client_id, details, changed_fields from audit_log
            where target_id = $1`,
          [job.id],
        ),
      ).toEqual([
        {
          action: "import.created",
          actor_user_id: ids.client_admin,
          client_id: a.c1.id,
          details: { rowCount: 2 },
          changed_fields: [],
        },
      ]);
    });

    it("refuses a wrong file whole and stores nothing", async () => {
      const before = await written();
      const cases: [string | Buffer, number, string][] = [
        [`${HEADER}\n${`${line("1")}\n`.repeat(5_001)}`, 422, "TOO_MANY_ROWS"],
        [Buffer.from(csv(line("1", { name: "Renée" })), "latin1"), 422, "NOT_UTF8"],
        [line("1"), 422, "NO_HEADER"],
        ["", 422, "NO_HEADER"],
        [Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), 422, "NOT_CSV"],
        [csv(line("1")).replaceAll(",", ";"), 422, "WRONG_SEPARATOR"],
        ["a".repeat(IMPORT_FILE_BYTES_MAX + 1), 413, "FILE_TOO_LARGE"],
      ];
      for (const [file, status, code] of cases) {
        const res = await upload(file);
        expect([res.status, res.body.code]).toEqual([status, code]);
      }
      expect((await upload("a".repeat(IMPORT_FILE_BYTES_MAX + 1))).body.message).toContain("5 MB");
      expect(await written()).toEqual(before);
    });

    it("a file of exactly 5 MB and one of 5,000 rows are read", async () => {
      const text = csv(line("1"));
      const padded = `${text}\n${"\n".repeat(IMPORT_FILE_BYTES_MAX - text.length - 1)}`;
      expect(Buffer.byteLength(padded)).toBe(IMPORT_FILE_BYTES_MAX);
      expect((await uploaded(padded, { same: true })).rowCount).toBe(1);
      const many = Array.from({ length: 5_000 }, (_, i) => line(`N-${i}`));
      const job = await uploaded(csv(...many));
      expect(job.counts.ready).toBe(5_000);
      expect((await remap(job.id, job.mapping)).status).toBe(200);
    }, 60_000);

    it("the same file again answers the import that is there, until it is purged", async () => {
      const file = csv(line("SAME-1"));
      const first = await uploaded(file, { same: true });
      const before = await written();
      for (const cookie of [cookies.admin, cookies.client_admin]) {
        const res = await upload(file, { same: true, cookie, name: "other-name.csv" });
        expect([res.status, importJobSchema.parse(res.body)]).toEqual([200, first]);
      }
      expect(await written()).toEqual(before);
      const other = await uploaded(file, { same: true, clientId: a.c2.id });
      expect(other.id).not.toBe(first.id);
      await rows("update import_jobs set purged_at = now() where id = $1", [first.id]);
      expect((await uploaded(file, { same: true })).id).not.toBe(first.id);
    });

    it("two uploads at a time; one that is cut off frees its place and is no error of ours", async () => {
      const server = await h.app.listen(0, "127.0.0.1").then(() => h.app.getHttpServer());
      const open: ClientRequest[] = [];
      const from = logged.length;
      // The gate counts an upload in the same step that enters it, so once both held uploads are
      // here, both places are taken.
      const gate = vi.spyOn(CsvUploadInterceptor.prototype, "intercept");
      const hold = () => {
        const req = httpRequest({
          host: "127.0.0.1",
          port: (server.address() as AddressInfo).port,
          method: "POST",
          path: "/api/v1/imports",
          headers: {
            cookie: cookies.admin,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "multipart/form-data; boundary=b",
          },
        });
        req.on("error", () => undefined);
        req.write(
          '--b\r\ncontent-disposition: form-data; name="file"; filename="a.csv"\r\n\r\nOrder,',
        );
        open.push(req);
      };
      try {
        for (let i = 1; i <= 2; i++) {
          hold();
          await vi.waitFor(() => expect(gate).toHaveBeenCalledTimes(i), 10_000);
        }
        const refused = await upload(csv(line("GATE-1")));
        expect([refused.status, refused.body.code]).toEqual([429, "TOO_MANY_UPLOADS"]);
        // One is cut off: its place is free as soon as the gate has ended it, and only its place.
        open[0]!.destroy();
        await expect(gate.mock.results[0]!.value).rejects.toMatchObject({
          response: { code: "UPLOAD_ABORTED" },
        });
        expect((await upload(csv(line("GATE-2")))).status).toBe(201);
        hold();
        await vi.waitFor(() => expect(gate).toHaveBeenCalledTimes(5), 10_000);
        expect((await upload(csv(line("GATE-3")))).status).toBe(429);
        for (const req of open) req.destroy();
        for (const held of [1, 4]) {
          await expect(gate.mock.results[held]!.value).rejects.toMatchObject({
            response: { code: "UPLOAD_ABORTED" },
          });
        }
      } finally {
        // One left open would keep the server from closing.
        for (const req of open) req.destroy();
        gate.mockRestore();
      }
      expect(inspect(logged.slice(from), { depth: 6 })).not.toMatch(/abort|unexpected|Error/i);
    }, 30_000);

    it("needs a file and a client id, and nothing else", async () => {
      const post = () => multipart(cookies.admin);
      const before = await written();
      const file = Buffer.from(csv(line("1")));
      for (const res of [
        await post().field("clientId", a.c1.id),
        await post().attach("file", file, "a.csv"),
        await post().field("clientId", "x").attach("file", file, "a.csv"),
        await post()
          .field("clientId", a.c1.id)
          .field("orgId", b.org.id)
          .attach("file", file, "a.csv"),
        await api(h, cookies.admin).post("/api/v1/imports", { clientId: a.c1.id }),
      ]) {
        expect([res.status, (res.body as { code: string }).code]).toEqual([
          422,
          "VALIDATION_FAILED",
        ]);
      }
      expect((await post().field("clientId", a.c1.id).attach("other", file, "a.csv")).status).toBe(
        400,
      );
      expect(await written()).toEqual(before);
    });

    it("an archived client is 409", async () => {
      const set = (status: string) =>
        rows(
          `update clients set status = $2::text,
                  archived_at = case when $2 = 'archived' then now() end where id = $1`,
          [a.c2.id, status],
        );
      await set("archived");
      try {
        const res = await upload(csv(line("1")), { clientId: a.c2.id });
        expect([res.status, res.body.code]).toEqual([409, "CLIENT_ARCHIVED"]);
      } finally {
        await set("active");
      }
    });
  });

  describe("AC-2: the columns", () => {
    it("the template route is not taken for an import, and reads back whole", async () => {
      const res = await get("template.csv");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
      expect(res.headers["content-disposition"]).toContain("orders-template.csv");
      const job = await uploaded(res.text);
      expect(job.header).toEqual(IMPORT_FIELDS.map((field) => IMPORT_FIELD_LABELS[field]));
      expect(job.mapping).toEqual(Object.fromEntries(IMPORT_FIELDS.map((field, i) => [field, i])));
      expect(job).toMatchObject({ rowCount: 0, missingFields: [] });
    });

    it("a new choice works the preview out again, is remembered and is audited once", async () => {
      const file = "Ref,Code,Count,Who\nB-1,TEE,1,Jane Smith\nB-2,NOPE,1,Jane Smith";
      const first = await uploaded(file);
      expect(first).toMatchObject({
        mapping: { reference: 0, sku: null, quantity: null, name: null },
        missingFields: ["sku", "quantity"],
        counts: { error: 2 },
      });
      expect((await rowsOf(first.id))[0]!.reasons).toEqual(["SKU_MISSING", "QUANTITY_MISSING"]);

      const mapping = { reference: 0, sku: 1, quantity: 2, name: 3, city: null };
      for (let i = 0; i < 2; i++) {
        const res = await remap(first.id, mapping);
        expect(res.status, res.text).toBe(200);
        expect(importJobSchema.parse(res.body)).toMatchObject({
          mapping: { reference: 0, sku: 1, quantity: 2, name: 3, city: null },
          missingFields: [],
          counts: { ready: 0, willWait: 2, error: 0 },
        });
      }
      expect((await get(first.id)).body).toMatchObject({ counts: { willWait: 2 } });
      expect((await rowsOf(first.id)).map((row) => row.reasons)).toEqual([
        ["address_incomplete"],
        ["address_incomplete", "sku_unmapped"],
      ]);
      expect(
        await rows(
          `select details, changed_fields from audit_log
            where target_id = $1 and action = 'import.mapping_changed'`,
          [first.id],
        ),
      ).toEqual([{ details: {}, changed_fields: [] }]);

      // The client's next file with this header, and another client's.
      expect((await uploaded(file)).mapping).toMatchObject({ sku: 1, quantity: 2, name: 3 });
      expect((await uploaded(file, { clientId: a.c2.id })).mapping).toMatchObject({ sku: null });
      // The last import had another header.
      await uploaded(csv(line("1")));
      expect((await uploaded(file)).mapping).toMatchObject({ sku: null });
    });

    it("refuses a wrong mapping, and any once the import has started", async () => {
      const { id, mapping } = await uploaded(csv(line("1")));
      for (const bad of [{ sku: 9 }, { sku: -1 }, { sku: 1.5 }, { sku: "7" }, { price: 1 }]) {
        expect((await remap(id, bad)).status, JSON.stringify(bad)).toBe(422);
      }
      expect((await get("not-an-id")).status).toBe(400);
      for (const status of ["importing", "done", "failed"]) {
        await rows("update import_jobs set status = $2 where id = $1", [id, status]);
        const res = await remap(id, mapping);
        expect([res.status, res.body.code]).toEqual([409, "IMPORT_STARTED"]);
      }
    });
  });

  describe("AC-3 to AC-5: what each row will do", () => {
    it("gives every row of a mixed file one outcome, and the counts add up", async () => {
      const there = await placeOrder("C-HERE");
      const orders = (await written())!.orders;
      const lines = [
        line("C-1"), // 2
        line("C-1", { sku: "mug" }), // 3, the same order; a code ignores letter case
        line("C-GAP", { address: "" }), // 4
        line("C-CODE", { sku: "NOPE" }), // 5
        line("C-OLD", { sku: "OLD" }), // 6
        line("C-CA", { country: "Canada", state: "ON", zip: "K1A 0B1" }), // 7
        line("C-HERE"), // 8
        line("C-QTY", { quantity: "" }), // 9
        line("C-QTY"), // 10, waits with the row above
        line("C-ZERO", { quantity: "0" }), // 11
        line("C-MANY", { quantity: "100001" }), // 12
        line("C-TWO"), // 13
        line("C-TWO", { city: "Dallas" }), // 14
        line("C-WHERE", { country: "Untied States" }), // 15
        line("r".repeat(197)), // 16
        line("r".repeat(196)), // 17
        line("C-LONG", { name: "n".repeat(1_001) }), // 18
        line(""), // 19
        `${line("C-MORE")},2`, // 20
      ];
      const job = await uploaded(csv(...lines));
      expect(job.counts).toEqual({ ready: 3, willWait: 4, alreadyImported: 1, error: 11 });
      expect(sum(job)).toBe(job.rowCount);
      expect(job.rowCount).toBe(lines.length);
      const got = await rowsOf(job.id);
      expect(got.map((r) => [r.rowNo, r.preview, r.reasons.join()])).toEqual([
        [2, "ready", ""],
        [3, "ready", ""],
        [4, "will_wait", "address_incomplete"],
        [5, "will_wait", "sku_unmapped"],
        [6, "will_wait", "sku_unmapped"],
        [7, "will_wait", "outside_area"],
        [8, "already_imported", ""],
        [9, "error", "QUANTITY_MISSING"],
        [10, "error", "ORDER_HAS_ERRORS"],
        [11, "error", "QUANTITY_INVALID"],
        [12, "error", "QUANTITY_INVALID"],
        [13, "error", "ROWS_DISAGREE"],
        [14, "error", "ROWS_DISAGREE"],
        [15, "error", "COUNTRY_UNKNOWN"],
        [16, "error", "VALUE_TOO_LONG"],
        [17, "ready", ""],
        [18, "error", "VALUE_TOO_LONG"],
        [19, "error", "REFERENCE_MISSING"],
        [20, "error", "TOO_MANY_CELLS"],
      ]);
      expect(got.every((r) => r.outcome === "pending")).toBe(true);
      expect(got[6]!.order).toEqual({ id: there.id, number: there.number });
      expect(got.filter((r) => r.order)).toHaveLength(1);
      expect([got[14]!.reference, got[15]!.reference]).toEqual([null, "r".repeat(196)]);
      // A preview makes no order.
      expect((await written())!.orders).toBe(orders);
    });

    it("an order of 500 lines is read, one of 501 is not", async () => {
      const job = await uploaded(
        csv(
          ...Array.from({ length: 500 }, () => line("D-500")),
          ...Array.from({ length: 501 }, () => line("D-501")),
        ),
      );
      expect(job.counts).toMatchObject({ ready: 500, error: 501 });
      const [last] = (await rowsOf(job.id, "&cursor=1001")).slice(-1);
      expect(last).toMatchObject({ reference: "D-501", reasons: ["TOO_MANY_LINES"] });
    });

    it("a client that is not active waits, and an unreadable date is an error", async () => {
      await rows("update clients set status = 'paused' where id = $1", [a.c2.id]);
      try {
        const text = `${HEADER},Order date\n${line("E-1")},12/05/2026\n${line("E-2")},soon`;
        const job = await uploaded(text, { clientId: a.c2.id });
        expect((await rowsOf(job.id)).map((r) => r.reasons)).toEqual([
          ["client_inactive"],
          ["DATE_INVALID"],
        ]);
      } finally {
        await rows("update clients set status = 'active' where id = $1", [a.c2.id]);
      }
    });

    it("pages in the file's order, and shows one outcome alone", async () => {
      const lines = Array.from({ length: 5 }, (_, i) => line(i % 2 ? "" : `F-${i}`));
      const { id } = await uploaded(csv(...lines));
      const seen: number[] = [];
      let cursor: string | null = null;
      do {
        const next: string = cursor === null ? "" : `&cursor=${cursor}`;
        const page = importRowsSchema.parse((await get(`${id}/rows?limit=2${next}`)).body);
        seen.push(...page.items.map((r) => r.rowNo));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(seen).toEqual([2, 3, 4, 5, 6]);
      expect((await rowsOf(id, "&preview=error")).map((r) => r.rowNo)).toEqual([3, 5]);
      for (const query of ["limit=101", "cursor=x", "preview=good"]) {
        expect((await get(`${id}/rows?${query}`)).status, query).toBe(422);
      }
    });
  });

  describe("AC-6, AC-7, AC-10: the start", () => {
    const auditOf = (id: string) =>
      rows(
        `select actor_user_id, client_id, details from audit_log
          where target_id = $1 and action = 'import.started'`,
        [id],
      );

    it("sends the job once, makes the orders, and says what came of each row", async () => {
      const text = csv(line("S-1"), line("S-2", { address: "" }), line("S-3", { quantity: "" }));
      const { id } = await uploaded(text, { cookie: cookies.client_admin });
      const res = await start(id, cookies.client_admin);
      expect(res.status, res.text).toBe(200);
      const job = importJobSchema.parse(res.body);
      expect(job).toMatchObject({ status: "importing", finishedAt: null });
      expect(job.startedAt).not.toBeNull();

      const done = await ended(id);
      expect(done).toMatchObject({
        status: "done",
        errorCode: null,
        counts: { ready: 1, willWait: 1, alreadyImported: 0, error: 1 },
        outcomes: { pending: 0, created: 2, alreadyImported: 0, error: 1 },
      });
      const got = await rowsOf(id);
      expect(got.map((r) => [r.outcome, r.order?.number.startsWith("PS-") ?? null])).toEqual([
        ["created", true],
        ["created", true],
        ["error", null],
      ]);
      expect((await get(`${id}/errors.csv`)).text).toContain("S-3,");

      // Done: answered as it is, by whoever asks and with any key, and nothing is written.
      const before = await written();
      for (const cookie of [cookies.admin, cookies.client_admin]) {
        const again = await start(id, cookie);
        expect([again.status, again.body]).toEqual([200, JSON.parse(JSON.stringify(done))]);
      }
      expect(await written()).toEqual(before);
      expect(await auditOf(id)).toEqual([
        { actor_user_id: ids.client_admin, client_id: a.c1.id, details: { rowCount: 3 } },
      ]);
      expect(
        await rows(
          "select payload from outbox where type = 'import.started' and payload->>'importId' = $1",
          [id],
        ),
      ).toHaveLength(1);
    }, 40_000);

    it("needs a key of the right shape, a column for each required field, and rows", async () => {
      const { id } = await uploaded("Ref,Code\nT-1,TEE");
      const { id: ready } = await uploaded(csv(line("T-2")));
      const before = await written();
      for (const key of [null, "", "abc"]) {
        const res = await start(ready, cookies.admin, key);
        expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
      }
      const answerOf = async (importId: string) => {
        const res = await start(importId);
        return [res.status, res.body.code];
      };
      expect(await answerOf(id)).toEqual([409, "MAPPING_INCOMPLETE"]);
      await rows("update import_jobs set status = 'importing' where id = $1", [ready]);
      expect(await answerOf(ready)).toEqual([409, "IMPORT_RUNNING"]);
      for (const status of ["previewed", "importing", "done", "failed"]) {
        await rows("update import_jobs set status = $2, purged_at = now() where id = $1", [
          ready,
          status,
        ]);
        expect(await answerOf(ready)).toEqual([410, "ROWS_PURGED"]);
      }
      expect(await written()).toEqual(before);
    });

    it("one that failed starts again and finishes", async () => {
      const { id } = await uploaded(csv(line("U-1")));
      await rows(
        "update import_jobs set status = 'failed', error_code = 'INTERNAL_ERROR', finished_at = now() where id = $1",
        [id],
      );
      expect((await get(id)).body).toMatchObject({ status: "failed", errorCode: "INTERNAL_ERROR" });
      expect((await start(id)).body).toMatchObject({ status: "importing", errorCode: null });
      expect(await ended(id)).toMatchObject({ status: "done", outcomes: { created: 1 } });
    }, 40_000);
  });

  describe("AC-8: the error file", () => {
    it("holds exactly the rows that can't be read, defused, and reads back", async () => {
      const text = [
        `${HEADER},Email,Note`,
        `${line("G-1")},,fine`,
        `${line("=1+1", { quantity: "two" })},@jane,"-2, or +3"`,
        `${line("G-3", { address: '"1 ""B"" St"', sku: "" })},,a,b`,
      ].join("\n");
      const { id } = await uploaded(text);
      const res = await get(`${id}/errors.csv`);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
      expect(res.headers["content-disposition"]).toBe('attachment; filename="import-errors.csv"');
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.text).toBe(
        [
          `\ufeff${HEADER},Email,Note,,Error`,
          `'=1+1,Jane Smith,1 Main St,Austin,TX,78701,,TEE,two,'@jane,"'-2, or +3",,"The quantity is not a whole number from 1 to 100,000"`,
          `G-3,Jane Smith,"1 ""B"" St",Austin,TX,78701,,,2,,a,b,The SKU code is missing; The row has more cells than the header (put a value that holds a comma in quotes)`,
          "",
        ].join("\r\n"),
      );
      // Corrected and sent again: our apostrophe is no part of the reference.
      const again = await uploaded(res.text.replace("two", "2"));
      expect((await rowsOf(again.id))[0]).toMatchObject({ reference: "=1+1", preview: "ready" });
    });

    it("is only the header when every row can be read", async () => {
      const { id } = await uploaded(csv(line("H-1")));
      expect((await get(`${id}/errors.csv`)).text).toBe(`\ufeff${HEADER},Error\r\n`);
    });
  });

  it("AC-9: after the purge the counts stay and the rows are gone (410)", async () => {
    const { id, mapping } = await uploaded(csv(line("I-1"), line("")));
    await rows("update import_rows set cells_enc = null where job_id = $1", [id]);
    await rows("update import_jobs set purged_at = now() where id = $1", [id]);
    expect((await get(id)).body).toMatchObject({ purged: true, counts: { ready: 1, error: 1 } });
    for (const res of [
      await get(`${id}/rows`),
      await get(`${id}/errors.csv`),
      await remap(id, mapping),
    ]) {
      expect(res.status).toBe(410);
      expect((JSON.parse(res.text) as { code: string }).code).toBe("ROWS_PURGED");
      expect(res.headers["content-disposition"]).toBeUndefined();
    }
  });

  it("AC-9: no log line holds a cell, a column name or a file name", async () => {
    const before = logged.length;
    const { id } = await uploaded("Order,Secretcolumn,SKU,Qty\nZ-77,Jane Smith,TEE,1", {
      name: "private-name.csv",
    });
    await get(`${id}/errors.csv`);
    expect(logged.length).toBeGreaterThan(before);
    const all = JSON.stringify(logged);
    expect(all).toContain("import.created");
    expect(all).not.toMatch(/Jane|Z-77|Secretcolumn|private-name|Main St/);
  });
});
