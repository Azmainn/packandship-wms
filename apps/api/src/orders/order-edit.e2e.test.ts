import { Logger } from "@nestjs/common";
import type { DataProtection } from "@pns/db";
import { createTestOrder, testBaseUrl } from "@pns/db/testing";
import { ROLES, type Role } from "@pns/domain";
import {
  type OrderDetail,
  orderDetailSchema,
  orderHistoryPageSchema,
  orderListSchema,
} from "@pns/shared";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  api,
  type Harness,
  invitePerson,
  makeAdmin,
  makeOrg,
  makeRoles,
  startHarness,
} from "../testing/harness";

// Integration (specs 0019 and 0028): the three routes that edit an order, for all six roles
// and across the wall between clients. The rules themselves are tested in `@pns/db`. Every made
// up customer detail holds one of the words of PRIVATE, so a leak is easy to find.
const baseUrl = testBaseUrl();

type Org = Awaited<ReturnType<typeof makeOrg>>;
type Res = { status: number; body: Record<string, unknown> };

const NOT_FOUND = { code: "NOT_FOUND", message: "Order not found" };
const NO_ZIP = {
  name: "Jane Quillfeather",
  address1: "1 Zebulon St",
  city: "Austin",
  region: "TX",
  phone: "512-555-0142",
};
const COMPLETE = { ...NO_ZIP, postalCode: "78701" };
const TYPED = { title: "Blue mug", quantity: 3 };
const PRIVATE = /quillfeather|zebulon|555-0142/i;
const EDITORS = ["admin", "supervisor", "client_admin"] as const;
const OTHERS = ["finance", "operator", "client_viewer"] as const;

describe.skipIf(!baseUrl && !process.env.CI)(
  "edit an order over the API (specs 0019 and 0028)",
  () => {
    let h: Harness;
    let a: Org;
    let b: Org;
    let pg: Client; // the owner login, unfiltered, for checks and fixtures
    let dp: DataProtection;
    let cookies: Record<Role, string>;
    let ids: Record<Role, string>;
    let adminB: string;
    const stores: Record<string, string> = {};
    const shops: Record<string, string> = {};
    const products: Record<string, string> = {};
    /** A second product of the client a.c1. */
    let cap: string;
    let archived: string;

    const sql1 = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
      (await pg.query<T>(text, params)).rows;

    const put = (cookie: string, path: string, body: object, key: string | null) => {
      const req = api(h, cookie).put(`/api/v1/orders/${path}`, body);
      return (key === null ? req : req.set("idempotency-key", key)) as unknown as Promise<Res>;
    };
    const save = (
      cookie: string,
      orderId: string,
      over: object = {},
      key: string | null = crypto.randomUUID(),
    ) => put(cookie, `${orderId}/ship-to`, { expectedVersion: 1, shipTo: COMPLETE, ...over }, key);
    const match = (
      cookie: string,
      { id, lineId }: { id: string; lineId: string },
      over: object = {},
      key: string | null = crypto.randomUUID(),
    ) =>
      put(
        cookie,
        `${id}/lines/${lineId}/sku`,
        { expectedVersion: 1, skuId: products[a.c1.id], ...over },
        key,
      );
    /** The items of the order: `lines` is the full list. */
    const setLines = (
      cookie: string,
      orderId: string,
      lines: unknown,
      over: object = {},
      key: string | null = crypto.randomUUID(),
    ) => put(cookie, `${orderId}/lines`, { expectedVersion: 1, lines, ...over }, key);
    const issues = (res: Res) =>
      (res.body.details as { issues: { path: string; code: string }[] }).issues;

    type Fixture = Parameters<typeof createTestOrder>[2];
    const make = async (clientId: string, options: Partial<Fixture> = {}) => {
      const { id } = await h.owner.transaction((tx) =>
        createTestOrder(tx, dp, { storeId: stores[clientId]!, ...options }),
      );
      const [line] = await sql1<{ id: string }>(
        "select id from order_lines where order_id = $1 order by line_no desc limit 1",
        [id],
      );
      return { id, lineId: line!.id };
    };
    /** Only its address is missing. */
    const noZip = (clientId = a.c1.id) =>
      make(clientId, {
        order: {
          shipTo: NO_ZIP,
          lines: [{ title: "Tee", quantity: 1, skuId: products[clientId] }],
        },
      });
    /** Only its product is missing. */
    const unmatched = (clientId = a.c1.id) => make(clientId, { order: { lines: [TYPED] } });
    /** Everything a save could touch, so "writes nothing" is one comparison. */
    const written = async (orderId: string) => ({
      order: await sql1("select * from orders where id = $1", [orderId]),
      lines: await sql1("select * from order_lines where order_id = $1 order by id", [orderId]),
      events: await sql1("select * from order_events where order_id = $1 order by id", [orderId]),
      audit: await sql1("select * from audit_log where target_id = $1 order by id", [orderId]),
      outbox: await sql1("select count(*)::int as n from outbox"),
    });

    /** One after the other: they share one connection. */
    const writtenOf = async (orders: readonly { id: string }[]) => {
      const all: Awaited<ReturnType<typeof written>>[] = [];
      for (const { id } of orders) all.push(await written(id));
      return all;
    };

    beforeAll(async () => {
      h = await startHarness(baseUrl ?? "");
      a = await makeOrg(h, "edit-a");
      b = await makeOrg(h, "edit-b");
      pg = new Client({ connectionString: h.tdb.url });
      await pg.connect();
      const { DATA_PROTECTION } = await import("../infra.module.js");
      dp = h.app.get<DataProtection>(DATA_PROTECTION);
      for (const [org, client] of [
        [a, a.c1],
        [a, a.c2],
        [b, b.c1],
      ] as const) {
        await sql1("update clients set status = 'active', shipping_only = true where id = $1", [
          client.id,
        ]);
        const [manual, shop] = await sql1<{ id: string }>(
          `insert into stores (org_id, client_id, channel, name, shop_domain)
         values ($1, $2, 'manual', 'Manual and CSV', null), ($1, $2, 'shopify', 'Shop', $3)
         returning id`,
          [org.org.id, client.id, `${crypto.randomUUID()}.myshopify.com`],
        );
        stores[client.id] = manual!.id;
        shops[client.id] = shop!.id;
        const [sku] = await sql1<{ id: string }>(
          `insert into skus (org_id, client_id, sku, name) values ($1, $2, 'MUG', 'Mug') returning id`,
          [org.org.id, client.id],
        );
        products[client.id] = sku!.id;
      }
      cap = (
        await sql1<{ id: string }>(
          `insert into skus (org_id, client_id, sku, name) values ($1, $2, 'CAP', 'Cap') returning id`,
          [a.org.id, a.c1.id],
        )
      )[0]!.id;
      archived = (
        await sql1<{ id: string }>(
          `insert into skus (org_id, client_id, sku, name, status, archived_at)
         values ($1, $2, 'OLD', 'Old', 'archived', now()) returning id`,
          [a.org.id, a.c1.id],
        )
      )[0]!.id;
      ({ cookies, ids } = await makeRoles(h, await makeAdmin(h, a.org.id, "admin@edit-a.test"), {
        supervisor: { warehouseIds: [a.w1.id] },
        operator: { warehouseIds: [a.w1.id] },
        client_admin: { clientIds: [a.c1.id] },
        client_viewer: { clientIds: [a.c1.id] },
      }));
      adminB = (await makeAdmin(h, b.org.id, "admin@edit-b.test")).cookie;
    }, 180_000);

    afterAll(async () => {
      await pg?.end();
      await h?.close();
    });

    describe("AC-1, AC-11: the role table", () => {
      it("admin, supervisor and client admin complete an order of their client", async () => {
        for (const role of EDITORS) {
          const address = await noZip();
          const typed = await unmatched();
          for (const [order, res, action] of [
            [address, await save(cookies[role], address.id), "order.address_changed"],
            [typed, await match(cookies[role], typed), "order.line_matched"],
          ] as const) {
            expect(res.status, JSON.stringify(res.body)).toBe(200);
            expect(orderDetailSchema.parse(res.body), role).toMatchObject({
              id: order.id,
              status: "READY_TO_SHIP",
              orderVersion: 2,
              blockers: [],
              addressProblems: [],
            });
            const audit = await sql1(
              `select action, actor_user_id, client_id from audit_log
             where target_id = $1 and action <> 'order.imported'`,
              [order.id],
            );
            expect(audit).toEqual([{ action, actor_user_id: ids[role], client_id: a.c1.id }]);
          }
        }
      });

      it("finance, operator and client viewer get 403, an authz.denied row and nothing else", async () => {
        const address = await noZip();
        const typed = await unmatched();
        const before = [await written(address.id), await written(typed.id)];
        for (const role of OTHERS) {
          const answers = [
            await save(cookies[role], address.id),
            await match(cookies[role], typed),
            // Refused before anything about the order or the body is said.
            await save(cookies[role], crypto.randomUUID(), { shipTo: 1 }),
          ];
          for (const res of answers)
            expect([res.status, res.body.code]).toEqual([403, "FORBIDDEN"]);
          const denied = await sql1<{ details: { action: string; route: string } }>(
            "select details from audit_log where action = 'authz.denied' and actor_user_id = $1",
            [ids[role]],
          );
          expect(denied.length, role).toBeGreaterThan(0);
          for (const { details } of denied) expect(details.action).toBe("orders.edit");
        }
        expect([await written(address.id), await written(typed.id)]).toEqual(before);
      });

      it("any other client's order is the same 404 as one that does not exist", async () => {
        const [address2, typed2] = [await noZip(a.c2.id), await unmatched(a.c2.id)];
        const [addressB, typedB] = [await noZip(b.c1.id), await unmatched(b.c1.id)];
        const all = [address2, typed2, addressB, typedB];
        const before = await writtenOf(all);
        const nobody = { id: crypto.randomUUID(), lineId: crypto.randomUUID() };
        for (const [cookie, hidden] of [
          [cookies.admin, [addressB, typedB, nobody]],
          [cookies.supervisor, [...all, nobody]],
          [cookies.client_admin, [...all, nobody]],
          [adminB, [address2, typed2, nobody]],
        ] as const) {
          for (const order of hidden) {
            for (const res of [await save(cookie, order.id), await match(cookie, order)]) {
              expect([res.status, res.body]).toEqual([404, NOT_FOUND]);
            }
          }
        }
        expect(await writtenOf(all)).toEqual(before);
        // The admin holds every client of the org.
        expect((await save(cookies.admin, address2.id)).status).toBe(200);
        const own = { skuId: products[a.c2.id] };
        expect((await match(cookies.admin, typed2, own)).status).toBe(200);
      });

      it("signed out is 401; an admin without two factor is 403", async () => {
        const order = await noZip();
        const before = await written(order.id);
        for (const res of [await save("", order.id), await match("", order)]) {
          expect(res.status).toBe(401);
        }
        const { cookie } = await invitePerson(h, cookies.admin, { role: "admin" });
        for (const res of [await save(cookie, order.id), await match(cookie, order)]) {
          expect(res.body.code).toBe("MFA_ENROLLMENT_REQUIRED");
        }
        expect(await written(order.id)).toEqual(before);
      });
    });

    describe("the items of an order (spec 0028 AC-3, AC-10)", () => {
      const own = () => [{ skuId: cap, quantity: 2 }];

      it("admin, supervisor and client admin edit them; the other roles get 403", async () => {
        for (const role of EDITORS) {
          const order = await unmatched();
          const res = await setLines(cookies[role], order.id, own());
          expect(res.status, JSON.stringify(res.body)).toBe(200);
          expect(orderDetailSchema.parse(res.body), role).toMatchObject({
            id: order.id,
            status: "READY_TO_SHIP",
            orderVersion: 2,
            lines: [{ lineNo: 2, title: "Cap", quantity: 2, sku: { id: cap } }],
          });
          const audit = await sql1(
            `select action, actor_user_id, client_id, details, changed_fields from audit_log
            where target_id = $1 and action <> 'order.imported'`,
            [order.id],
          );
          expect(audit).toEqual([
            {
              action: "order.lines_changed",
              actor_user_id: ids[role],
              client_id: a.c1.id,
              details: { added: 1, removed: 1, quantityChanged: 0 },
              changed_fields: [],
            },
          ]);
        }
        const order = await unmatched();
        const before = await written(order.id);
        for (const role of OTHERS) {
          for (const res of [
            await setLines(cookies[role], order.id, own()),
            await setLines(cookies[role], crypto.randomUUID(), 1),
          ]) {
            expect([res.status, res.body.code]).toEqual([403, "FORBIDDEN"]);
          }
        }
        expect((await setLines("", order.id, own())).status).toBe(401);
        expect(await written(order.id)).toEqual(before);
      });

      it("another client's order is the same 404 as none; another client's product is not found", async () => {
        const [mine, theirs, elsewhere] = [
          await unmatched(),
          await unmatched(a.c2.id),
          await unmatched(b.c1.id),
        ];
        const before = await writtenOf([mine, theirs, elsewhere]);
        for (const [cookie, orderId] of [
          [cookies.admin, elsewhere.id],
          [cookies.supervisor, theirs.id],
          [cookies.client_admin, theirs.id],
          [cookies.client_admin, elsewhere.id],
          [cookies.client_admin, crypto.randomUUID()],
          [adminB, mine.id],
        ] as const) {
          const res = await setLines(cookie, orderId, own());
          expect([res.status, res.body]).toEqual([404, NOT_FOUND]);
        }
        for (const skuId of [products[a.c2.id], products[b.c1.id], crypto.randomUUID()]) {
          const res = await setLines(cookies.client_admin, mine.id, [{ skuId, quantity: 1 }]);
          expect([res.status, res.body.code]).toEqual([404, "SKU_NOT_FOUND"]);
        }
        expect(await writtenOf([mine, theirs, elsewhere])).toEqual(before);
      });

      it("a malformed list is a 422 at its path", async () => {
        const { id, lineId } = await unmatched();
        const before = await written(id);
        const many = Array.from({ length: 501 }, () => ({ id: lineId }));
        for (const [lines, path] of [
          [undefined, "lines"],
          [[], "lines"],
          [many, "lines"],
          [[{ id: lineId, quantity: 0 }], "lines.0.quantity"],
          [[{ id: lineId, quantity: 1.5 }], "lines.0.quantity"],
          [[{ id: lineId, quantity: 100_001 }], "lines.0.quantity"],
          [[{ id: lineId, skuId: cap }], "lines.0.skuId"],
          [[{ quantity: 1 }], "lines.0.skuId"],
          [[{ skuId: cap }], "lines.0.quantity"],
          [[{ id: lineId }, { id: lineId.toUpperCase() }], "lines.1.id"],
          [[{ id: lineId, title: "Free" }], "lines.0"],
        ] as const) {
          const res = await setLines(cookies.client_admin, id, lines);
          expect([res.status, res.body.code], path).toEqual([422, "VALIDATION_FAILED"]);
          expect(issues(res).map((i) => i.path)).toContain(path);
        }
        const forged = await setLines(cookies.client_admin, id, own(), { clientId: b.c1.id });
        expect(forged.status).toBe(422);
        const noKey = await setLines(cookies.client_admin, id, own(), {}, null);
        expect([noKey.status, issues(noKey)[0]!.path]).toEqual([422, "idempotency-key"]);
        expect((await setLines(cookies.client_admin, "nope", own())).status).toBe(400);
        expect(await written(id)).toEqual(before);
      });

      it("every refusal has its answer, and writes nothing", async () => {
        const shop = await make(a.c1.id, {
          order: {
            storeId: shops[a.c1.id]!,
            source: "shopify",
            sourceId: `gid-${crypto.randomUUID()}`,
            number: "#1002",
            channelPaid: true,
            lines: [TYPED],
          },
        });
        const typed = await unmatched();
        const other = await unmatched();
        const one = (skuId: string) => ({ skuId, quantity: 1 });
        for (const [order, lines, status, code] of [
          [shop, own(), 409, "ITEMS_CHANGE_IN_STORE"],
          [typed, [{ id: other.lineId }], 404, "LINE_NOT_FOUND"],
          [typed, [one(archived)], 409, "SKU_NOT_ACTIVE"],
          [typed, [one(cap), one(cap)], 409, "SKU_ON_ORDER"],
        ] as const) {
          const before = await written(order.id);
          const res = await setLines(cookies.admin, order.id, lines);
          expect([res.status, res.body.code]).toEqual([status, code]);
          expect(await written(order.id)).toEqual(before);
        }
        const stale = await setLines(cookies.admin, typed.id, own(), { expectedVersion: 4 });
        expect([stale.status, stale.body.code, stale.body.details]).toEqual([
          409,
          "ORDER_VERSION_CONFLICT",
          { currentVersion: 1 },
        ]);
      });

      it("AC-4: a line that was taken off is gone from the drawer, the list and the Product filter", async () => {
        const mug = products[a.c1.id]!;
        const order = await make(a.c1.id, {
          status: "READY_TO_SHIP",
          order: {
            lines: [
              { title: "Mug", quantity: 4, skuId: mug },
              { title: "Cap", quantity: 2, skuId: cap },
            ],
          },
        });
        const list = async (query: string) => {
          const path = `/api/v1/orders?tab=all&limit=100&clientId=${a.c1.id}${query}`;
          const res = (await api(h, cookies.operator).get(path)) as unknown as Res;
          return orderListSchema.parse(res.body).items.find((item) => item.id === order.id);
        };
        expect(await list(`&skuId=${mug}`)).toMatchObject({ lineCount: 2, unitCount: 6 });
        const [version] = await sql1<{ v: number }>(
          "select order_version as v from orders where id = $1",
          [order.id],
        );
        const res = await setLines(cookies.admin, order.id, [{ id: order.lineId }], {
          expectedVersion: version!.v,
        });
        expect((res.body as unknown as OrderDetail).lines.map((l) => l.title)).toEqual(["Cap"]);
        expect(await list("")).toMatchObject({
          lineCount: 1,
          unitCount: 2,
          firstLine: { title: "Cap", quantity: 2, sku: { id: cap } },
        });
        expect(await list(`&skuId=${mug}`)).toBeUndefined();
        expect(await list(`&skuId=${cap}`)).toBeDefined();
        const kept = await sql1("select id from order_lines where order_id = $1", [order.id]);
        expect(kept).toHaveLength(2);
      });

      it("AC-5: a repeat answers the order as it is; the history says Items changed to everyone", async () => {
        const { id } = await unmatched();
        const key = crypto.randomUUID();
        const first = await setLines(cookies.client_admin, id, own(), {}, key);
        const before = await written(id);
        const again = await setLines(cookies.client_admin, id, own(), {}, key);
        expect([again.status, again.body]).toEqual([200, first.body]);
        expect(await written(id)).toEqual(before);
        await save(cookies.admin, id, { expectedVersion: 2 });
        // Another order of the outbox may come between; this one's edits are named once each.
        const events = await sql1(
          "select payload from outbox where type = 'order.edited' and payload->>'orderId' = $1",
          [id],
        );
        expect(events.map(({ payload }) => payload)).toEqual(
          expect.arrayContaining([
            { orderId: id, version: 2, changedParts: ["lines"] },
            { orderId: id, version: 3, changedParts: ["address"] },
          ]),
        );
        expect(events).toHaveLength(2);
        for (const [role, texts, actors] of [
          [
            "operator",
            ["Address changed.", "Items changed. All checks passed. Ready to ship."],
            ["staff", "client"],
          ],
          [
            "client_viewer",
            ["Address changed.", "Items changed. Ready to ship."],
            ["organization", "client"],
          ],
        ] as const) {
          const res = (await api(h, cookies[role]).get(
            `/api/v1/orders/${id}/history`,
          )) as unknown as Res;
          const { items } = orderHistoryPageSchema.parse(res.body);
          expect(items.slice(0, 2).map(({ text }) => text)).toEqual(texts);
          expect(items.slice(0, 2).map(({ actor }) => actor.kind)).toEqual(actors);
        }
      });
    });

    it("0028 AC-1: an order in work or with a label says why it can't be edited", async () => {
      const { id, lineId } = await noZip();
      for (const [status, code, message] of [
        ["PROCESSING", "ORDER_IN_PROCESS", "This order is being processed, so it can't be changed"],
        ...(["SHIPPED", "PARTIALLY_SHIPPED"] as const).map(
          (s) =>
            [
              s,
              "ORDER_HAS_ACTIVE_LABEL",
              "This order has a label. Void the label first, then edit.",
            ] as const,
        ),
        ...(["DELIVERED", "CANCELLED", "RETURN_IN_PROGRESS"] as const).map(
          (s) => [s, "ORDER_NOT_EDITABLE", "This order can't be changed any more"] as const,
        ),
      ] as const) {
        await sql1("update orders set status = $2 where id = $1", [id, status]);
        const before = await written(id);
        for (const res of [
          await save(cookies.admin, id),
          await setLines(cookies.client_admin, id, [{ id: lineId, quantity: 5 }]),
        ]) {
          expect([res.status, res.body], status).toEqual([409, { code, message }]);
        }
        expect(await written(id)).toEqual(before);
      }
    });

    describe("AC-7, AC-11: what the caller sends", () => {
      it("a forged or malformed field is a 422 at its path, without its value", async () => {
        const order = await noZip();
        const before = await written(order.id);
        const cookie = cookies.client_admin;
        for (const [over, path] of [
          [{ expectedVersion: undefined }, "expectedVersion"],
          [{ expectedVersion: 0 }, "expectedVersion"],
          [{ expectedVersion: 1.5 }, "expectedVersion"],
          [{ expectedVersion: "1" }, "expectedVersion"],
          [{ shipTo: undefined }, "shipTo"],
          [{ shipTo: { ...COMPLETE, country: "CA" } }, "shipTo"],
          [{ shipTo: { ...COMPLETE, name: null } }, "shipTo.name"],
          [{ shipTo: { ...COMPLETE, name: "Quillfeather\u0000" } }, "shipTo.name"],
          [{ shipTo: { ...COMPLETE, city: "x".repeat(1_001) } }, "shipTo.city"],
          [{ status: "READY_TO_SHIP" }, ""],
          [{ clientId: b.c1.id }, ""],
          [{ allowIncomplete: true }, ""],
        ] as const) {
          const res = await save(cookie, order.id, over);
          expect([res.status, res.body.code], JSON.stringify(over)).toEqual([
            422,
            "VALIDATION_FAILED",
          ]);
          expect(issues(res).map((i) => i.path)).toEqual([path]);
          expect(JSON.stringify(res.body)).not.toMatch(PRIVATE);
        }
        for (const [over, path] of [
          [{ expectedVersion: -1 }, "expectedVersion"],
          [{ skuId: "MUG" }, "skuId"],
          [{ skuId: null }, "skuId"],
          [{ quantity: 9 }, ""],
          [{ title: "Free" }, ""],
          [{ clientId: b.c1.id }, ""],
        ] as const) {
          const res = await match(cookie, order, over);
          expect([res.status, res.body.code]).toEqual([422, "VALIDATION_FAILED"]);
          expect(issues(res).map((i) => i.path)).toEqual([path]);
        }
        for (const key of [null, "", "not-a-uuid"]) {
          for (const res of [
            await save(cookie, order.id, {}, key),
            await match(cookie, order, {}, key),
          ]) {
            expect([res.status, issues(res)[0]!.path]).toEqual([422, "idempotency-key"]);
          }
        }
        expect(await written(order.id)).toEqual(before);
      });

      it("an id that is not a UUID is a 400", async () => {
        const { id } = await noZip();
        for (const res of [
          await save(cookies.admin, "nope"),
          await match(cookies.admin, { id: "nope", lineId: crypto.randomUUID() }),
          await match(cookies.admin, { id, lineId: "nope" }),
        ]) {
          expect(res.status).toBe(400);
        }
      });
    });

    it("AC-4, AC-6, AC-7: every refusal has its answer, and writes nothing", async () => {
      const address = await noZip();
      const typed = await unmatched();
      const both = await make(a.c1.id, {
        order: { lines: [{ title: "Mug", quantity: 1, skuId: products[a.c1.id] }, TYPED] },
      });
      const ready = await make(a.c1.id, { status: "READY_TO_SHIP" });
      // The stock answer of the fixture made version 2.
      const seen = { expectedVersion: 2 };
      const shop = await make(a.c1.id, {
        order: {
          storeId: shops[a.c1.id]!,
          source: "shopify",
          sourceId: `gid-${crypto.randomUUID()}`,
          number: "#1001",
          channelPaid: true,
          lines: [TYPED],
        },
      });
      const admin = cookies.admin;
      const sku = (code: string) => ({ issues: [{ path: "skuId", code }] });
      const cases: [string, () => Promise<Res>, number, string, unknown][] = [
        [
          address.id,
          () => save(admin, address.id, { shipTo: NO_ZIP }),
          422,
          "ADDRESS_INCOMPLETE",
          { addressProblems: ["postal_code_missing"] },
        ],
        [
          address.id,
          () => save(admin, address.id, { expectedVersion: 4 }),
          409,
          "ORDER_VERSION_CONFLICT",
          { currentVersion: 1 },
        ],
        [ready.id, () => match(admin, ready, seen), 409, "ORDER_NOT_EDITABLE", undefined],
        [address.id, () => match(admin, address), 409, "LINE_ALREADY_MATCHED", undefined],
        [shop.id, () => match(admin, shop), 409, "LINE_MATCH_NOT_ALLOWED", undefined],
        [
          typed.id,
          () => match(admin, { id: typed.id, lineId: both.lineId }),
          404,
          "NOT_FOUND",
          undefined,
        ],
        ...(
          [
            [typed, products[a.c2.id]!, "sku_not_found"],
            [typed, products[b.c1.id]!, "sku_not_found"],
            [typed, archived, "sku_not_active"],
            [both, products[a.c1.id]!, "sku_on_order"],
          ] as const
        ).map(
          ([order, skuId, code]) =>
            [
              order.id,
              () => match(admin, order, { skuId }),
              422,
              "VALIDATION_FAILED",
              sku(code),
            ] as (typeof cases)[number],
        ),
      ];
      for (const [id, send, status, code, details] of cases) {
        const before = await written(id);
        const res = await send();
        expect([res.status, res.body.code, res.body.details], code).toEqual([
          status,
          code,
          details,
        ]);
        expect(JSON.stringify(res.body)).not.toMatch(PRIVATE);
        expect(await written(id)).toEqual(before);
      }
      const other = await match(admin, { id: typed.id, lineId: both.lineId });
      expect(other.body.message).toBe("Order line not found");
    });

    it("AC-8: a repeat answers 200 with the order as it is, whatever its version says", async () => {
      const { id } = await noZip();
      const key = crypto.randomUUID();
      const first = await save(cookies.admin, id, {}, key);
      const before = await written(id);
      const again = await save(cookies.client_admin, id, {}, key.toUpperCase());
      expect([again.status, again.body]).toEqual([200, first.body]);
      expect(await written(id)).toEqual(before);
      const conflict = await save(cookies.admin, id);
      expect([conflict.status, conflict.body.code]).toEqual([409, "ORDER_VERSION_CONFLICT"]);
    });

    it("AC-10: the history says it in words, and no customer detail is logged or kept", async () => {
      const lines: unknown[] = [];
      const spies = (["log", "warn", "error"] as const).map((level) =>
        vi.spyOn(Logger.prototype, level).mockImplementation((...args) => void lines.push(args)),
      );
      const order = await make(a.c1.id, { order: { shipTo: NO_ZIP, lines: [TYPED] } });
      try {
        await save(cookies.admin, order.id, { shipTo: NO_ZIP });
        expect((await save(cookies.admin, order.id)).status).toBe(200);
        expect((await match(cookies.admin, order, { expectedVersion: 2 })).status).toBe(200);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const texts = async (role: Role) => {
        const res = (await api(h, cookies[role]).get(
          `/api/v1/orders/${order.id}/history`,
        )) as unknown as Res;
        return orderHistoryPageSchema.parse(res.body).items.map(({ text }) => text);
      };
      expect((await texts("operator")).slice(0, 2)).toEqual([
        "Order updated. All checks passed. Ready to ship.",
        "Address changed. Can't ship yet: Product not matched.",
      ]);
      // Spec 0028 AC-5: a client reads the edit too, without the checks.
      expect((await texts("client_viewer")).slice(0, 2)).toEqual([
        "Ready to ship.",
        "Address changed.",
      ]);
      const { events, audit } = await written(order.id);
      expect(JSON.stringify([lines, events, audit])).not.toMatch(PRIVATE);
      const outbox = await sql1("select payload from outbox");
      expect(JSON.stringify(outbox)).not.toMatch(PRIVATE);
    });

    it("every role is in the table above", () => {
      expect([...EDITORS, ...OTHERS].sort()).toEqual([...ROLES].sort());
    });
  },
);
