import { randomUUID } from "node:crypto";
import {
  HOLD_REASONS,
  NOTE_BODY_MAX,
  type OrderNoteType,
  type Role,
  roleKind,
  ROLES,
} from "@pns/domain";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addOrderNote,
  applyOrderCommand,
  createDataProtection,
  Database,
  latestNotesFor,
  MigratorDatabase,
  readOrderNotes,
  resolveScope,
  schema as s,
  type TenantScope,
  type Tx,
  withBootstrapScope,
} from "../index";
import { createTestDatabase, createTestOrder, testBaseUrl, testKey } from "../testing";

// Integration (spec 0018, slice 1): the notes table as `pns_app` sees it, notes by hand, and
// the note every hold and cancel writes. Skipped locally without a database URL, never in CI.
const baseUrl = testBaseUrl();
const [first, second, indexKey] = [`k1:${testKey()}`, `k2:${testKey()}`, testKey()];
const dp = createDataProtection({ encryptionKeys: first, indexKey });
/** After a rotation: writes with the second key and still reads the first. */
const rotated = createDataProtection({ encryptionKeys: `${second},${first}`, indexKey });

type CommandInput = Parameters<typeof applyOrderCommand>[1];
type Command = CommandInput["command"];
type NoteRow = typeof s.orderNotes.$inferInsert;

/** The Postgres error behind a drizzle error, if any. */
async function pgFailure(
  p: Promise<unknown>,
): Promise<{ code?: string; constraint?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as Error & { cause?: { code?: string; message: string } };
    return err.cause?.code ? err.cause : err;
  }
  throw new Error("expected a failure");
}

describe.skipIf(!baseUrl && !process.env.CI)("order notes (spec 0018)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let t: Awaited<ReturnType<typeof makeOrg>>;
  let other: Awaited<ReturnType<typeof makeOrg>>;

  /** An org with two active, shipping only clients and one user per role; clients hold C1. */
  async function makeOrg() {
    return owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `o-${randomUUID()}`, name: "O" })
        .returning();
      const orgId = org!.id;
      const client = async (code: string) => {
        const [wh] = await tx
          .insert(s.warehouses)
          .values({ orgId, code: `W${code}`, name: code })
          .returning();
        const [c] = await tx
          .insert(s.clients)
          .values({
            orgId,
            warehouseId: wh!.id,
            code,
            name: code,
            status: "active",
            shippingOnly: true,
          })
          .returning();
        const [store] = await tx
          .insert(s.stores)
          .values({ orgId, clientId: c!.id, channel: "manual", name: "Manual and CSV" })
          .returning();
        await tx.insert(s.skus).values({ orgId, clientId: c!.id, sku: "TEE", name: "Tee" });
        return { warehouseId: wh!.id, clientId: c!.id, storeId: store!.id };
      };
      const [c1, c2] = [await client("C1"), await client("C2")];
      const users = {} as Record<Role, string>;
      for (const role of ROLES) {
        const [u] = await tx
          .insert(s.users)
          .values({
            orgId,
            email: `${randomUUID()}@a.test`,
            name: `The ${role}`,
            role,
            status: "active",
          })
          .returning();
        users[role] = u!.id;
        const target = {
          staff: null,
          warehouse: { warehouseId: c1.warehouseId },
          client: { clientId: c1.clientId },
        }[roleKind(role)];
        if (target) await tx.insert(s.userScopes).values({ orgId, userId: u!.id, ...target });
      }
      const all: TenantScope = { orgId, clientIds: "all", userId: users.admin };
      return { orgId, c1, c2, users, all, system: { ...all, userId: null } };
    });
  }
  type Org = typeof t;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 4, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 6, applicationName: "t" });
    t = await makeOrg();
    other = await makeOrg();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  /** The scope a signed in person of this role gets. */
  const scopeOf = (role: Role, org: Org = t) =>
    withBootstrapScope(app, org.orgId, (tx) => resolveScope(tx, org.users[role]));
  const newOrder = (
    options: Partial<Parameters<typeof createTestOrder>[2]> = {},
    scope: TenantScope = t.all,
    storeId = t.c1.storeId,
  ) => app.withScope(scope, (tx) => createTestOrder(tx, dp, { storeId, ...options }));

  type NoteInput = Omit<Parameters<typeof addOrderNote>[2], "orderId">;
  const add = (scope: TenantScope, orderId: string, over: Partial<NoteInput> = {}) =>
    app.withScope(scope, (tx) =>
      addOrderNote(tx, dp, { orderId, type: "customer_issue", body: "Wrong size", ...over }),
    );
  const read = (
    scope: TenantScope,
    orderId: string,
    audience: "staff" | "client" = "staff",
    keys = dp,
  ) => app.withScope(scope, (tx) => readOrderNotes(tx, keys, { orderId, audience, limit: 100 }));
  /** Sends a command as the app does; a release names the version of now. */
  const apply = async (
    scope: TenantScope,
    orderId: string,
    command: Command,
    rest: Pick<CommandInput, "note" | "requestKey"> = {},
    keys: typeof dp | undefined = dp,
  ) => {
    const [row] = await owner.transaction((tx) =>
      tx.select({ v: s.orders.orderVersion }).from(s.orders).where(eq(s.orders.id, orderId)),
    );
    const input = {
      orderId,
      command,
      ...(command.type === "release" && { expectedVersion: row!.v }),
      ...rest,
    } as CommandInput;
    return app.withScope(scope, (tx) => applyOrderCommand(tx, input, keys));
  };
  const hold = (reason: (typeof HOLD_REASONS)[number]) => ({ type: "hold", reason }) as const;
  const cancel = { type: "cancel" } as const;
  const release = { type: "release" } as const;

  /** Everything about one order, read as the owner, so nothing is hidden. */
  const stored = (orderId: string) =>
    owner.transaction(async (tx) => ({
      order: (await tx.select().from(s.orders).where(eq(s.orders.id, orderId)))[0]!,
      events: await tx
        .select()
        .from(s.orderEvents)
        .where(eq(s.orderEvents.orderId, orderId))
        .orderBy(asc(s.orderEvents.orderVersion)),
      notes: await tx
        .select()
        .from(s.orderNotes)
        .where(eq(s.orderNotes.orderId, orderId))
        .orderBy(asc(s.orderNotes.createdAt), asc(s.orderNotes.id)),
      audit: await tx.select().from(s.auditLog).where(eq(s.auditLog.targetId, orderId)),
      outbox: await tx
        .select()
        .from(s.outbox)
        .where(sql`${s.outbox.payload}->>'orderId' = ${orderId}`),
    }));
  /** Overwrites a stored text, as nobody but the owner login can. */
  const damage = (noteId: string, bodyEnc: string) =>
    owner.transaction((tx) =>
      tx.update(s.orderNotes).set({ bodyEnc }).where(eq(s.orderNotes.id, noteId)),
    );

  /** A row that breaks no rule, by a staff user. */
  const good = (order: { id: string }, over: Partial<NoteRow> = {}): NoteRow => ({
    id: randomUUID(),
    orgId: t.orgId,
    clientId: t.c1.clientId,
    orderId: order.id,
    type: "customer_issue",
    bodyEnc: "x",
    visibleToClient: false,
    authorKind: "staff",
    authorUserId: t.users.admin,
    ...over,
  });

  describe("the table", () => {
    it("AC-2: is append only for the app", async () => {
      const order = await newOrder();
      await add(t.all, order.id);
      for (const change of [
        (tx: Tx) => tx.update(s.orderNotes).set({ visibleToClient: true }),
        (tx: Tx) => tx.update(s.orderNotes).set({ bodyEnc: "x" }),
        (tx: Tx) => tx.delete(s.orderNotes),
        (tx: Tx) => tx.execute(sql`truncate order_notes`),
      ]) {
        expect((await pgFailure(app.withScope(t.all, change))).code).toBe("42501");
      }
      expect((await stored(order.id)).notes).toHaveLength(1);
    });

    it("AC-2, AC-7: every rule of the data model is a check or a key with its own name", async () => {
      const order = await newOrder({ status: "ON_HOLD" });
      const elsewhere = await newOrder({ status: "ON_HOLD" });
      // Two events with no note yet, one of each order.
      const free = (await apply(t.all, order.id, release)).event!.id;
      const foreign = (await apply(t.all, elsewhere.id, release)).event!.id;
      const [taken] = (await stored(order.id)).notes;
      const system = { authorKind: "system", authorUserId: null } as const;
      const cases: [code: string, name: string, over: Partial<NoteRow>][] = [
        ["23514", "order_notes_type_check", { type: "general" as "internal" }],
        ["23514", "order_notes_has_text_or_event", { bodyEnc: null }],
        [
          "23514",
          "order_notes_cancellation_has_text",
          { type: "cancellation", bodyEnc: null, orderEventId: free },
        ],
        ["23514", "order_notes_internal_is_hidden", { type: "internal", visibleToClient: true }],
        [
          "23514",
          "order_notes_cancellation_request_is_visible",
          { type: "cancellation_request", orderEventId: free },
        ],
        ["23514", "order_notes_client_note_is_visible", { authorKind: "client" }],
        ["23514", "order_notes_author_kind_check", { authorKind: "robot" as "staff" }],
        ["23514", "order_notes_author_check", { authorUserId: null }],
        ["23514", "order_notes_author_check", { ...system, authorUserId: t.users.admin }],
        ["23514", "order_notes_command_type_has_event", { type: "hold_reason" }],
        ["23514", "order_notes_command_type_has_event", { type: "cancellation" }],
        [
          "23514",
          "order_notes_command_type_has_event",
          { type: "cancellation_request", visibleToClient: true },
        ],
        ["23514", "order_notes_hand_type_has_no_event", { orderEventId: free }],
        ["23514", "order_notes_hand_type_has_no_event", { type: "internal", orderEventId: free }],
        [
          "23514",
          "order_notes_one_key_check",
          { type: "ok_to_dispatch", orderEventId: free, requestKey: "k" },
        ],
        ["23503", "order_notes_order_fk", { clientId: t.c2.clientId }],
        ["23503", "order_notes_author_fk", { authorUserId: other.users.admin }],
        ["23503", "order_notes_event_fk", { type: "ok_to_dispatch", orderEventId: foreign }],
        [
          "23505",
          "order_notes_order_event_id_key",
          { type: "hold_reason", orderEventId: taken!.orderEventId },
        ],
      ];
      for (const [code, constraint, over] of cases) {
        const err = await pgFailure(
          owner.transaction((tx) => tx.insert(s.orderNotes).values(good(order, over))),
        );
        expect(err, `${constraint} ${JSON.stringify(over)}`).toMatchObject({ code, constraint });
      }
      const keyed = good(order, { requestKey: "k" });
      await owner.transaction((tx) => tx.insert(s.orderNotes).values(keyed));
      const again = owner.transaction((tx) =>
        tx.insert(s.orderNotes).values({ ...keyed, id: randomUUID() }),
      );
      expect(await pgFailure(again)).toMatchObject({
        code: "23505",
        constraint: "order_notes_order_id_request_key_key",
      });
      // The rows the rules leave free.
      for (const over of [
        system,
        { type: "ok_to_dispatch" },
        { type: "ok_to_dispatch", orderEventId: free },
        { authorKind: "client", authorUserId: t.users.client_admin, visibleToClient: true },
      ] as Partial<NoteRow>[]) {
        await owner.transaction((tx) => tx.insert(s.orderNotes).values(good(order, over)));
      }
    });

    it("AC-2: the app can forge no author, side, client or org", async () => {
      const order = await newOrder();
      const hidden = await newOrder({}, t.all, t.c2.storeId);
      const foreign = await newOrder({}, other.all, other.c1.storeId);
      const [staff, client] = [await scopeOf("operator"), await scopeOf("client_admin")];
      const insert = (scope: TenantScope, values: NoteRow) =>
        app.withScope(scope, (tx) => tx.insert(s.orderNotes).values(values));
      const byStaff = { authorUserId: t.users.operator };
      const byClient = {
        authorKind: "client",
        authorUserId: t.users.client_admin,
        visibleToClient: true,
      } as const;
      for (const [scope, values] of [
        [staff, good(order)], // another person
        [staff, good(order, { authorKind: "system", authorUserId: null })],
        [staff, good(order, { ...byStaff, authorKind: "client", visibleToClient: true })],
        [client, good(order, { ...byClient, authorKind: "staff" })],
        [t.system, good(order)],
        [staff, good(hidden, { ...byStaff, clientId: t.c2.clientId })],
        [staff, good(foreign, { ...byStaff, orgId: other.orgId, clientId: other.c1.clientId })],
      ] as const) {
        expect((await pgFailure(insert(scope, values))).code).toBe("42501");
      }
      await insert(staff, good(order, byStaff));
      await insert(client, good(order, byClient));
      expect((await stored(order.id)).notes).toHaveLength(2);
    });

    it("AC-3: the side of an author is known for every role, and for a job", async () => {
      const side = async (scope: TenantScope) => {
        const { rows } = await app.withScope(scope, (tx) =>
          tx.execute<{ side: string | null }>(sql`select app.author_side() as side`),
        );
        return rows[0]!.side;
      };
      for (const role of ROLES) {
        expect(await side(await scopeOf(role)), role).toBe(
          roleKind(role) === "client" ? "client" : "staff",
        );
      }
      expect(await side(t.system)).toBe("system");
      expect(await side({ ...t.all, userId: randomUUID() })).toBeNull();
      expect(await side({ ...t.all, userId: other.users.admin })).toBeNull();
    });

    it("AC-3: the function calls a client exactly who roleKind calls a client", async () => {
      const isClient = async (scope: TenantScope) => {
        const { rows } = await app.withScope(scope, (tx) =>
          tx.execute<{ is: boolean }>(sql`select app.viewer_is_client() as is`),
        );
        return rows[0]!.is;
      };
      for (const role of ROLES) {
        expect(await isClient(await scopeOf(role)), role).toBe(roleKind(role) === "client");
      }
      expect(await isClient(t.system)).toBe(false);
    });

    it("AC-3: a user it cannot find counts as a client, and reads nothing hidden", async () => {
      const order = await newOrder();
      await add(t.all, order.id, { body: "hidden" });
      const { note: shown } = await add(t.all, order.id, { visibleToClient: true });
      for (const userId of [randomUUID(), other.users.admin, other.users.client_admin]) {
        const scope = { ...t.all, userId };
        const { rows } = await app.withScope(scope, (tx) =>
          tx.execute(sql`select app.viewer_is_client() as is`),
        );
        expect(rows).toEqual([{ is: true }]);
        expect((await read(scope, order.id)).map((n) => n.id)).toEqual([shown.id]);
      }
    });

    describe("an author whose side is unknown writes no note", () => {
      const asOwner = (text: string) => owner.transaction((tx) => tx.execute(sql.raw(text)));
      /** By hand, with a hold, and by a raw insert as either side: all refused, nothing kept. */
      async function writesNothing(userId: string, first?: () => Promise<unknown>) {
        const order = await newOrder();
        const { note: shown } = await add(t.all, order.id, { visibleToClient: true });
        await add(t.all, order.id, { body: "hidden" });
        const before = await stored(order.id);
        await first?.();
        const scope = { ...t.all, userId };
        await expect(add(scope, order.id)).rejects.toThrow("author is unknown");
        await app.withScope(scope, async (tx) => {
          await expect(
            applyOrderCommand(tx, { orderId: order.id, command: hold("stock_problem") }),
          ).rejects.toThrow("author is unknown");
        }); // and the caller commits
        for (const authorKind of ["staff", "client", "system"] as const) {
          const values = good(order, { authorKind, authorUserId: userId, visibleToClient: true });
          const err = await pgFailure(
            app.withScope(scope, (tx) => tx.insert(s.orderNotes).values(values)),
          );
          expect(err.code, authorKind).toBe("42501");
        }
        expect(await stored(order.id)).toEqual(before);
        // Reading fails closed.
        expect((await read(scope, order.id)).map((n) => n.id)).toEqual([shown.id]);
      }

      it("a user it cannot find, or of another org", async () => {
        await writesNothing(randomUUID());
        await writesNothing(other.users.admin);
      });

      it("a role that is not listed", async () => {
        const id = t.users.operator;
        await asOwner("alter table users drop constraint users_role_check");
        try {
          await asOwner(`update users set role = 'packer' where id = '${id}'`);
          await writesNothing(id);
        } finally {
          await asOwner(`update users set role = 'operator' where id = '${id}'`);
          await asOwner(
            `alter table users add constraint users_role_check
               check (role in (${ROLES.map((role) => `'${role}'`).join(", ")}))`,
          );
        }
        expect((await add(await scopeOf("operator"), (await newOrder()).id)).created).toBe(true);
      });

      it("a function that finds nobody", async () => {
        const { rows } = await owner.transaction((tx) =>
          tx.execute<{ def: string }>(
            sql`select pg_get_functiondef('app.author_side()'::regprocedure) as def`,
          ),
        );
        const findNobody = () =>
          asOwner(
            `create or replace function app.author_side() returns text
               language sql stable parallel safe security definer
               set search_path = pg_catalog, pg_temp as 'select null::text'`,
          );
        try {
          await writesNothing(t.users.operator, findNobody);
        } finally {
          await asOwner(rows[0]!.def);
        }
        expect((await add(await scopeOf("operator"), (await newOrder()).id)).note).toMatchObject({
          authorKind: "staff",
          visibleToClient: false,
        });
      });
    });

    it("AC-3: the function answers the same from a parallel worker", async () => {
      await newOrder();
      const query = sql`select bool_or(app.viewer_is_client()) as is from orders`;
      for (const [scope, is] of [
        [t.all, false],
        [await scopeOf("client_viewer"), true],
        [t.system, false],
      ] as const) {
        await app.withScope(scope, async (tx) => {
          await tx.execute(sql`set local debug_parallel_query = on`);
          const plan = await tx.execute(sql`explain ${query}`);
          expect(JSON.stringify(plan.rows)).toContain("Gather");
          expect((await tx.execute(query)).rows).toEqual([{ is }]);
        });
      }
    });

    it("AC-3: a plain select shows a client visible notes of its own clients only", async () => {
      const own = await newOrder();
      const far = await newOrder({}, t.all, t.c2.storeId);
      const outside = await newOrder({}, other.all, other.c1.storeId);
      const ids = async (scope: TenantScope, orderId: string, body: string) => ({
        hidden: (await add(scope, orderId, { body })).note.id,
        shown: (await add(scope, orderId, { body, visibleToClient: true })).note.id,
      });
      const [mine, theirs, foreign] = [
        await ids(t.all, own.id, "mine"),
        await ids(t.all, far.id, "far"),
        await ids(other.all, outside.id, "outside"),
      ];
      const made = new Set([mine, theirs, foreign].flatMap((n) => Object.values(n)));
      const seen = async (scope: TenantScope) => {
        const { rows } = await app.withScope(scope, (tx) =>
          tx.execute<{ id: string }>(sql`select * from order_notes`),
        );
        return rows
          .map((r) => r.id)
          .filter((id) => made.has(id))
          .sort();
      };
      const inOrg = [...Object.values(mine), ...Object.values(theirs)].sort();
      const expected: Record<Role, string[]> = {
        admin: inOrg,
        finance: inOrg,
        supervisor: Object.values(mine).sort(),
        operator: Object.values(mine).sort(),
        client_admin: [mine.shown],
        client_viewer: [mine.shown],
      };
      for (const role of ROLES)
        expect(await seen(await scopeOf(role)), role).toEqual(expected[role]);
      expect(await seen(t.system)).toEqual(inOrg);
      expect(await seen({ ...t.all, clientIds: [] })).toEqual([]);
    });
  });

  describe("AC-13: the guard on a hold and a cancel", () => {
    /** The order update and its event, as a writer that forgot the note would leave them. */
    const forgetful =
      (
        order: { id: string; orderVersion: number },
        command: "hold" | "cancel",
        holdReason: (typeof HOLD_REASONS)[number] = "stock_problem",
      ) =>
      async (tx: Tx) => {
        const held = command === "hold";
        await tx
          .update(s.orders)
          .set({
            status: held ? "ON_HOLD" : "CANCELLED",
            ...(held && { holdReason, heldAt: new Date() }),
            orderVersion: order.orderVersion + 1,
          })
          .where(eq(s.orders.id, order.id));
        const [event] = await tx
          .insert(s.orderEvents)
          .values({
            orgId: t.orgId,
            clientId: t.c1.clientId,
            orderId: order.id,
            orderVersion: order.orderVersion + 1,
            command,
            fromStatus: "NEW",
            toStatus: held ? "ON_HOLD" : "CANCELLED",
            reasonCode: held ? holdReason : null,
          })
          .returning();
        return event!;
      };

    it.each(["hold", "cancel"] as const)(
      "a %s event without its note fails at commit and keeps nothing",
      async (command) => {
        const order = await newOrder();
        let reachedCommit = false;
        const err = await pgFailure(
          app.withScope(t.all, async (tx) => {
            await forgetful(order, command)(tx);
            reachedCommit = true;
          }),
        );
        expect(err.code).toBe("PO002");
        expect(reachedCommit).toBe(true);
        const after = await stored(order.id);
        expect(after.order).toMatchObject({ status: "NEW", orderVersion: 1 });
        expect(after.events).toHaveLength(1);
      },
    );

    it("a note on the order that names no event does not count; its own note does", async () => {
      const order = await newOrder();
      const withNote = (orderEventId: "event" | "none") =>
        app.withScope(t.all, async (tx) => {
          const event = await forgetful(order, "hold")(tx);
          await tx.insert(s.orderNotes).values({
            id: randomUUID(),
            orgId: t.orgId,
            clientId: t.c1.clientId,
            orderId: order.id,
            type: orderEventId === "event" ? "hold_reason" : "internal",
            bodyEnc: "x",
            visibleToClient: false,
            authorKind: "staff",
            orderEventId: orderEventId === "event" ? event.id : null,
          });
        });
      expect((await pgFailure(withNote("none"))).code).toBe("PO002");
      await withNote("event");
      expect((await stored(order.id)).order.status).toBe("ON_HOLD");
    });

    it.each([
      ["hold", "ok_to_dispatch"],
      ["hold", "cancellation"],
      ["hold", "cancellation_request"], // the reason was another one
      ["cancel", "ok_to_dispatch"],
      ["cancel", "hold_reason"],
    ] as const)("a %s event with a note of type %s fails at commit", async (command, type) => {
      const order = await newOrder();
      const commit = (as: OrderNoteType) =>
        app.withScope(t.all, async (tx) => {
          const event = await forgetful(order, command)(tx);
          await tx.insert(s.orderNotes).values({
            id: randomUUID(),
            orgId: t.orgId,
            clientId: t.c1.clientId,
            orderId: order.id,
            type: as,
            bodyEnc: as === "ok_to_dispatch" ? null : "x",
            visibleToClient: as === "cancellation_request",
            authorKind: "staff",
            orderEventId: event.id,
          });
        });
      expect((await pgFailure(commit(type))).code).toBe("PO002");
      expect((await stored(order.id)).order.status).toBe("NEW");
      await commit(command === "hold" ? "hold_reason" : "cancellation");
    });

    it("a hold with reason other needs words too; another reason does not", async () => {
      const commit = async (reason: (typeof HOLD_REASONS)[number], bodyEnc: string | null) => {
        const order = await newOrder();
        await app.withScope(t.all, async (tx) => {
          const event = await forgetful(order, "hold", reason)(tx);
          await tx
            .insert(s.orderNotes)
            .values(good(order, { type: "hold_reason", bodyEnc, orderEventId: event.id }));
        });
      };
      expect((await pgFailure(commit("other", null))).code).toBe("PO002");
      await commit("other", "x");
      await commit("stock_problem", null);
    });

    it("the migrator is exempt, as it is from the status guard", async () => {
      const order = await newOrder();
      await owner.transaction(forgetful(order, "cancel"));
      expect((await stored(order.id)).order.status).toBe("CANCELLED");
    });
  });

  describe("addOrderNote", () => {
    it("AC-5: writes one note and touches nothing on the order", async () => {
      const order = await newOrder();
      const before = await stored(order.id);
      const { note, created } = await add(t.all, order.id, { body: "  Two\r\nlines " });
      expect(created).toBe(true);
      expect(note).toMatchObject({
        type: "customer_issue",
        text: "Two\nlines",
        unreadable: null,
        visibleToClient: false,
        authorKind: "staff",
        authorName: "The admin",
        holdReason: null,
      });
      expect(Math.abs(Date.now() - note.createdAt.getTime())).toBeLessThan(60_000);
      const after = await stored(order.id);
      expect(after.notes).toMatchObject([
        { id: note.id, orgId: t.orgId, clientId: t.c1.clientId, authorUserId: t.users.admin },
      ]);
      expect({ ...after, notes: [], audit: [] }).toEqual({ ...before, notes: [], audit: [] });
      // Its own audit row, whoever calls: type and visibility, never the text.
      expect(after.audit.filter((row) => row.action === "order.note_added")).toMatchObject([
        {
          clientId: t.c1.clientId,
          actorUserId: t.users.admin,
          details: { type: "customer_issue", visibleToClient: false },
        },
      ]);
      expect(after.audit).toHaveLength(before.audit.length + 1);
    });

    it("AC-7: the visibility each author ends up with, and what is refused", async () => {
      const order = await newOrder();
      const [staff, client] = [await scopeOf("operator"), await scopeOf("client_admin")];
      const visible = async (scope: TenantScope, over: Partial<NoteInput>) =>
        (await add(scope, order.id, over)).note.visibleToClient;
      expect(await visible(staff, {})).toBe(false);
      expect(await visible(staff, { visibleToClient: true })).toBe(true);
      expect(await visible(staff, { type: "internal", visibleToClient: false })).toBe(false);
      expect(await visible(client, {})).toBe(true);
      expect(await visible(client, { visibleToClient: true })).toBe(true);
      const before = await stored(order.id);
      for (const [scope, over] of [
        [staff, { type: "internal", visibleToClient: true }],
        [client, { visibleToClient: false }],
      ] as const) {
        await expect(add(scope, order.id, over)).rejects.toMatchObject({
          name: "NoteInputError",
          code: "NOTE_INPUT_INVALID",
          fields: ["visibleToClient"],
        });
      }
      expect(await stored(order.id)).toEqual(before);
    });

    it("bad input names its fields, never its values, and writes nothing", async () => {
      const order = await newOrder();
      const cases: [Partial<NoteInput>, string[]][] = [
        [{ body: " \n " }, ["body"]],
        [{ body: "\u200b\u2800" }, ["body"]],
        [{ body: "SECRET".repeat(400) }, ["body"]],
        [{ body: "SECRET\u0000" }, ["body"]],
        [{ type: "SECRET" as "internal" }, ["type"]],
        [{ requestKey: "" }, ["requestKey"]],
        [{ requestKey: "k".repeat(201) }, ["requestKey"]],
        [{ requestKey: "SECRET\u0000" }, ["requestKey"]],
        [{ visibleToClient: "SECRET" as never }, ["visibleToClient"]],
      ];
      for (const [over, fields] of cases) {
        const err = (await add(t.all, order.id, over).catch((e: unknown) => e)) as Error;
        expect(err).toMatchObject({ code: "NOTE_INPUT_INVALID", fields });
        expect(err.message).not.toContain("SECRET");
      }
      await expect(
        app.withScope(t.all, (tx) => addOrderNote(tx, dp, null as never)),
      ).rejects.toMatchObject({ fields: ["input"] });
      expect((await stored(order.id)).notes).toEqual([]);
    });

    it("AC-26: the types of a command are refused whoever calls", async () => {
      const order = await newOrder();
      for (const scope of [t.all, t.system, await scopeOf("client_admin")]) {
        for (const type of ["hold_reason", "cancellation_request", "cancellation"] as const) {
          await expect(add(scope, order.id, { type })).rejects.toMatchObject({
            name: "NoteTypeNotAllowedError",
            code: "NOTE_TYPE_NOT_ALLOWED",
          });
        }
      }
      expect((await stored(order.id)).notes).toEqual([]);
    });

    it("AC-24: a hidden, foreign or unknown order is not found", async () => {
      const far = await newOrder({}, t.all, t.c2.storeId);
      const foreign = await newOrder({}, other.all, other.c1.storeId);
      for (const role of ["operator", "client_admin"] as const) {
        const scope = await scopeOf(role);
        for (const id of [far.id, foreign.id, randomUUID(), "not-an-id"]) {
          await expect(add(scope, id), role).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });
        }
        for (const id of [far.id, foreign.id]) expect(await read(scope, id)).toEqual([]);
      }
      for (const id of [far.id, foreign.id]) expect((await stored(id)).notes).toEqual([]);
    });

    it.each(["in a row", "at once"])("AC-8: the same note 5 times %s is one note", async (how) => {
      const order = await newOrder();
      const send = () => add(t.all, order.id, { requestKey: "k", body: "Same\r\nwords " });
      const results = [];
      if (how === "at once") results.push(...(await Promise.all([1, 2, 3, 4, 5].map(send))));
      else for (let i = 0; i < 5; i++) results.push(await send());
      expect(results.filter((r) => r.created)).toHaveLength(1);
      for (const { note } of results) expect(note).toEqual(results[0]!.note);
      const { notes, audit } = await stored(order.id);
      expect(notes).toHaveLength(1);
      expect(audit.filter((row) => row.action === "order.note_added")).toHaveLength(1);
    });

    it("AC-8: a key used for any other note is a conflict", async () => {
      const order = await newOrder();
      const [operator, client] = [await scopeOf("operator"), await scopeOf("client_admin")];
      const sent = { requestKey: "k", body: "One", visibleToClient: true };
      const { note } = await add(operator, order.id, sent);
      const before = await stored(order.id);
      const refused = (scope: TenantScope, over: Partial<NoteInput>) =>
        expect(add(scope, order.id, { ...sent, ...over })).rejects.toMatchObject({
          name: "NoteRequestKeyConflictError",
          code: "NOTE_REQUEST_KEY_CONFLICT",
        });
      await refused(operator, { body: "Two" });
      await refused(operator, { type: "ok_to_dispatch" });
      await refused(operator, { visibleToClient: undefined });
      await refused(t.all, {}); // another person
      await refused(client, {}); // the other side
      expect(await stored(order.id)).toEqual(before);
      // A key belongs to one order.
      const next = await newOrder();
      expect((await add(operator, next.id, sent)).created).toBe(true);

      // One the caller cannot see, and one nobody can read any more.
      await add(operator, order.id, { requestKey: "h", body: "Hidden" });
      await refused(client, { requestKey: "h", body: "Hidden" });
      await damage(note.id, "v1:k1:AAAA");
      await refused(operator, {});
      expect((await stored(order.id)).notes).toHaveLength(2);
    });

    it("AC-5: waits a moment for a command in flight on the order, and both are kept", async () => {
      const order = await newOrder();
      let noted: ReturnType<typeof add> | undefined;
      await app.withScope(t.all, async (tx) => {
        await applyOrderCommand(tx, { orderId: order.id, command: hold("stock_problem") });
        noted = add(t.all, order.id);
        await expect
          .poll(
            async () => {
              const { rows } = await owner.transaction((o) =>
                o.execute(
                  sql`select 1 from pg_stat_activity
                       where datname = current_database() and wait_event_type = 'Lock'`,
                ),
              );
              return rows.length;
            },
            { timeout: 5_000 },
          )
          .toBe(1);
      });
      await noted;
      const after = await stored(order.id);
      expect(after.order).toMatchObject({ status: "ON_HOLD", orderVersion: 2 });
      expect(after.notes.map((n) => n.type).sort()).toEqual(["customer_issue", "hold_reason"]);
    });
  });

  describe("the text", () => {
    it("AC-4: is ciphertext bound to its org and its note, in no other column", async () => {
      const order = await newOrder();
      const { note } = await add(t.all, order.id, { body: "Zebulon called" });
      const { note: next } = await add(t.all, order.id, { body: "Second" });
      const { rows } = await owner.transaction((tx) =>
        tx.execute(sql`select * from order_notes where order_id = ${order.id}`),
      );
      expect(JSON.stringify(rows)).not.toMatch(/zebulon|second/i);
      const enc = (rows.find((r) => r.id === note.id) as { body_enc: string }).body_enc;
      expect(enc).toMatch(/^v1:k1:/);
      expect(dp.decryptField(enc, `${t.orgId}:order_notes:${note.id}:body`)).toBe("Zebulon called");
      for (const context of [
        `${t.orgId}:order_notes:${next.id}:body`,
        `${other.orgId}:order_notes:${note.id}:body`,
      ]) {
        expect(() => dp.decryptField(enc, context)).toThrow(/decryption failed/);
      }
      // Moved to another note by hand, it stays unreadable.
      await damage(next.id, enc);
      expect((await read(t.all, order.id)).map((n) => [n.text, n.unreadable])).toEqual([
        [null, "DECRYPTION_FAILED"],
        ["Zebulon called", null],
      ]);
    });

    it("AC-4: an old note is read after a new key is made active", async () => {
      const order = await newOrder();
      await add(t.all, order.id, { body: "Old key" });
      await app.withScope(t.all, (tx) =>
        addOrderNote(tx, rotated, { orderId: order.id, type: "internal", body: "New key" }),
      );
      expect((await stored(order.id)).notes.map((n) => n.bodyEnc!.slice(0, 6))).toEqual([
        "v1:k1:",
        "v1:k2:",
      ]);
      const texts = (await read(t.all, order.id, "staff", rotated)).map((n) => n.text);
      expect(texts).toEqual(["New key", "Old key"]);
      // The key that is gone takes only its own notes with it.
      expect((await read(t.all, order.id)).map((n) => [n.text, n.unreadable])).toEqual([
        [null, "UNKNOWN_KEY_ID"],
        ["Old key", null],
      ]);
    });

    it("AC-10: a damaged note is marked and the others are read", async () => {
      const order = await newOrder({ status: "ON_HOLD" });
      const { note } = await add(t.all, order.id, { body: "Broken" });
      await add(t.all, order.id, { body: "Whole" });
      for (const bad of ["v1:k9:AAAA", "nonsense", "v1:k1:AAAA"]) {
        await damage(note.id, bad);
        expect(
          (await read(t.all, order.id)).map((n) => [n.type, n.text, n.unreadable]),
          bad,
        ).toEqual([
          ["customer_issue", "Whole", null],
          ["customer_issue", null, bad.includes("k9") ? "UNKNOWN_KEY_ID" : "NOT_ENCRYPTED"],
          ["hold_reason", null, null], // never had a text: nothing is wrong with it
        ]);
      }
    });
  });

  describe("reads", () => {
    it("AC-9: newest first, paged without a gap, also for notes of one moment", async () => {
      const order = await newOrder();
      await app.withScope(t.all, async (tx) => {
        for (let i = 0; i < 5; i++) {
          await addOrderNote(tx, dp, { orderId: order.id, type: "internal", body: `n${i}` });
        }
      });
      await add(t.all, order.id, { body: "last" });
      const seen: string[] = [];
      let after: { at: string; id: string } | undefined;
      for (;;) {
        const page = await app.withScope(t.all, (tx) =>
          readOrderNotes(tx, dp, { orderId: order.id, audience: "staff", after, limit: 2 }),
        );
        if (page.length === 0) break;
        seen.push(...page.map((n) => n.id));
        after = page.at(-1);
      }
      const { notes } = await stored(order.id);
      expect(seen).toEqual(notes.map((n) => n.id).reverse());
      expect(new Set(notes.map((n) => n.createdAt.getTime())).size).toBeLessThanOrEqual(2);
    });

    it("AC-9: a client reader gets visible notes only, by the query and by the database", async () => {
      const order = await newOrder();
      await add(t.all, order.id, { body: "hidden" });
      await add(t.all, order.id, { body: "shown", visibleToClient: true });
      const texts = async (scope: TenantScope, audience: "staff" | "client") =>
        (await read(scope, order.id, audience)).map((n) => n.text);
      expect(await texts(t.all, "staff")).toEqual(["shown", "hidden"]);
      expect(await texts(t.all, "client")).toEqual(["shown"]);
      expect(await texts(await scopeOf("client_viewer"), "staff")).toEqual(["shown"]);
    });

    it("AC-22: the latest readable note per order, on one line of 140 characters", async () => {
      const [a, b, none] = [
        await newOrder(),
        await newOrder({ status: "ON_HOLD" }),
        await newOrder(),
      ];
      const far = await newOrder({}, other.all, other.c1.storeId);
      await add(other.all, far.id);
      await add(t.all, a.id, {
        body: `Shown\n\nto you ${"x".repeat(126)}😀z`,
        visibleToClient: true,
      });
      await add(t.all, a.id, { body: "Newer and hidden" });
      const ids = [a.id, b.id, none.id, far.id];
      const latest = async (scope: TenantScope, audience: "staff" | "client") =>
        app.withScope(scope, (tx) => latestNotesFor(tx, dp, ids, audience));

      const staff = await latest(t.all, "staff");
      expect([...staff.keys()].sort()).toEqual([a.id, b.id].sort());
      expect(staff.get(a.id)).toMatchObject({ type: "customer_issue", text: "Newer and hidden" });
      expect(staff.get(b.id)).toMatchObject({
        type: "hold_reason",
        holdReason: "customer_request",
        text: null,
        unreadable: null,
      });
      const client = await latest(await scopeOf("client_admin"), "client");
      expect([...client.keys()]).toEqual([a.id]);
      // The emoji would be cut in half at 140, so it is left out whole.
      expect(client.get(a.id)!.text).toBe(`Shown to you ${"x".repeat(126)}`);
      expect((await app.withScope(t.all, (tx) => latestNotesFor(tx, dp, [], "staff"))).size).toBe(
        0,
      );

      const many = Array.from({ length: 101 }, () => randomUUID());
      const ask = (some: string[]) =>
        app.withScope(t.all, (tx) => latestNotesFor(tx, dp, some, "staff"));
      expect((await ask(many.slice(1))).size).toBe(0);
      await expect(ask(many)).rejects.toThrow("at most 100 orders");

      const { notes } = await stored(a.id);
      await damage(notes.at(-1)!.id, "nonsense");
      expect((await latest(t.all, "staff")).get(a.id)).toMatchObject({
        type: "customer_issue",
        text: null,
        unreadable: "NOT_ENCRYPTED",
      });
    });
  });

  describe("AC-11: the note of a command", () => {
    const linked = async (orderId: string) => {
      const { events, notes } = await stored(orderId);
      return notes.map((note) => {
        const event = events.find((e) => e.id === note.orderEventId);
        return { ...note, command: event?.command };
      });
    };

    it.each(HOLD_REASONS)("a hold with reason %s writes one linked note", async (reason) => {
      const order = await newOrder();
      const { event } = await apply(t.all, order.id, hold(reason), { note: { body: " Why \r\n" } });
      const requested = reason === "cancellation_requested";
      expect(await linked(order.id)).toMatchObject([
        {
          command: "hold",
          orderEventId: event!.id,
          type: requested ? "cancellation_request" : "hold_reason",
          visibleToClient: requested,
          authorKind: "staff",
          authorUserId: t.users.admin,
          requestKey: null,
        },
      ]);
      expect(await read(t.all, order.id)).toMatchObject([
        { text: "Why", holdReason: requested ? null : reason },
      ]);
      // Exactly the event's time, to the microsecond.
      const { rows } = await owner.transaction((tx) =>
        tx.execute(sql`select n.created_at = e.occurred_at as same
                         from order_notes n join order_events e on e.id = n.order_event_id
                        where n.order_id = ${order.id}`),
      );
      expect(rows).toEqual([{ same: true }]);
    });

    it("a hold without words still writes its note, and needs no keys", async () => {
      const order = await newOrder();
      await apply(t.all, order.id, hold("address_problem"), {}, undefined);
      await apply(
        t.all,
        order.id,
        hold("cancellation_requested"),
        { note: { body: "  " } },
        undefined,
      );
      const notes = await linked(order.id);
      expect(notes.map((n) => [n.type, n.bodyEnc, n.visibleToClient])).toEqual([
        ["hold_reason", null, false],
        ["cancellation_request", null, true],
      ]);
    });

    it("hold, hold over hold, release with and without words, cancel: each its own note", async () => {
      const order = await newOrder();
      await apply(t.all, order.id, hold("stock_problem"), { note: { visibleToClient: true } });
      await apply(t.all, order.id, hold("cancellation_requested"));
      await apply(t.all, order.id, release);
      await apply(t.all, order.id, hold("other"), { note: { body: "Again" } });
      await apply(t.all, order.id, release, { note: { body: "Fine now", visibleToClient: true } });
      await apply(t.all, order.id, cancel, { note: { body: "Not wanted" } });
      const { events, audit } = await stored(order.id);
      const commands = ["import", "hold", "hold", "release", "hold", "release", "cancel"];
      expect(events.map((e) => e.command)).toEqual(commands);
      expect((await linked(order.id)).map((n) => [n.command, n.type, n.visibleToClient])).toEqual([
        ["hold", "hold_reason", true],
        ["hold", "cancellation_request", true],
        ["hold", "hold_reason", false],
        ["release", "ok_to_dispatch", true],
        ["cancel", "cancellation", false],
      ]);
      // The command's own audit row is the record of its note.
      expect(audit.map((a) => a.action).sort()).toEqual([
        "order.cancelled",
        "order.held",
        "order.held",
        "order.held",
        "order.imported",
        "order.released",
        "order.released",
      ]);
      expect(JSON.stringify(audit)).not.toMatch(/Again|Fine now|Not wanted/);
    });

    it("the author is a client user, whose note is always visible", async () => {
      const order = await newOrder();
      const client = await scopeOf("client_admin");
      await apply(client, order.id, hold("customer_request"), { note: { body: "Wait" } });
      expect(await linked(order.id)).toMatchObject([
        { authorKind: "client", authorUserId: t.users.client_admin, visibleToClient: true },
      ]);
    });

    it("AC-26: a system job writes both kinds with no author, and the client reads the request", async () => {
      const order = await newOrder();
      const { note } = await add(t.system, order.id, { body: "From the store" });
      expect(note).toMatchObject({
        authorKind: "system",
        authorName: null,
        visibleToClient: false,
      });
      await apply(t.system, order.id, hold("cancellation_requested"), {
        note: { body: "Changed my mind" },
      });
      expect((await linked(order.id)).map((n) => [n.authorKind, n.authorUserId])).toEqual([
        ["system", null],
        ["system", null],
      ]);
      for (const role of ["client_admin", "client_viewer"] as const) {
        expect(await read(await scopeOf(role), order.id, "client"), role).toMatchObject([
          { type: "cancellation_request", text: "Changed my mind", authorKind: "system" },
        ]);
      }
    });
  });

  describe("AC-11: a repeated command must carry the same note", () => {
    const conflict = {
      name: "OrderRequestKeyConflictError",
      code: "ORDER_REQUEST_KEY_CONFLICT",
    };

    it("with words: the same ones are a repeat, anything else is refused", async () => {
      const order = await newOrder();
      const send = (note: CommandInput["note"], scope: TenantScope = t.all, keys = dp) =>
        apply(scope, order.id, hold("stock_problem"), { requestKey: "k", note }, keys);
      const made = await send({ body: "Two\nleft" });
      const before = await stored(order.id);
      for (const same of [
        { body: "Two\nleft" },
        { body: " Two\r\nleft\n" },
        { body: "Two\nleft", visibleToClient: false },
      ]) {
        expect(await send(same)).toMatchObject({ repeated: true, event: { id: made.event!.id } });
      }
      for (const different of [
        { body: "Three left" },
        { body: "Two\nleft", visibleToClient: true },
        { visibleToClient: false },
        {},
        undefined,
      ]) {
        await expect(send(different), JSON.stringify(different)).rejects.toMatchObject(conflict);
      }
      // Hidden from this client user, so it may not be told that all is well.
      await expect(send(undefined, await scopeOf("client_admin"))).rejects.toMatchObject(conflict);
      expect(await stored(order.id)).toEqual(before);

      await damage(before.notes[0]!.id, "nonsense");
      await expect(send({ body: "Two\nleft" })).rejects.toMatchObject(conflict);
    });

    it("without words: none is none, and words are different", async () => {
      const order = await newOrder();
      const send = (note?: CommandInput["note"]) =>
        apply(t.all, order.id, hold("stock_problem"), { requestKey: "k", note });
      await send();
      for (const same of [undefined, {}, { body: "  " }, { visibleToClient: false }]) {
        expect((await send(same)).repeated).toBe(true);
      }
      for (const different of [{ body: "Words" }, { visibleToClient: true }]) {
        await expect(send(different)).rejects.toMatchObject(conflict);
      }
      expect((await stored(order.id)).notes).toHaveLength(1);
    });

    it("a release: with a note, without one, and one the client cannot see", async () => {
      const client = await scopeOf("client_admin");
      const send = (orderId: string, note?: CommandInput["note"], scope: TenantScope = t.all) =>
        apply(scope, orderId, release, { requestKey: "r", note });
      const quiet = await newOrder({ status: "ON_HOLD" });
      await send(quiet.id);
      expect((await send(quiet.id)).repeated).toBe(true);
      await expect(send(quiet.id, { body: "Go" })).rejects.toMatchObject(conflict);
      const told = await newOrder({ status: "ON_HOLD" });
      await send(told.id, { body: "Go" });
      expect((await send(told.id, { body: "Go" })).repeated).toBe(true);
      await expect(send(told.id)).rejects.toMatchObject(conflict);
      await expect(send(told.id, undefined, client)).rejects.toMatchObject(conflict);
      // A client's own release without words has nothing hidden behind it.
      const own = await newOrder({ status: "ON_HOLD" });
      await send(own.id, undefined, client);
      expect((await send(own.id, undefined, client)).repeated).toBe(true);
    });
  });

  describe("AC-12: what a command's note may be", () => {
    it("is refused before the order is read, by field, writing nothing", async () => {
      const order = await newOrder();
      const recheck = { type: "recheck", cause: "client_change" } as const;
      const version = { expectedVersion: 1 };
      const cases: [object, string[]][] = [
        [{ command: recheck, note: { body: "SECRET" } }, ["note"]],
        [{ command: { type: "stock_reserved" }, note: {} }, ["note"]],
        [{ command: { type: "stock_short" }, note: { visibleToClient: true } }, ["note"]],
        [{ command: hold("other") }, ["note.body"]],
        [{ command: hold("other"), note: { body: " \n" } }, ["note.body"]],
        [{ command: cancel }, ["note.body"]],
        [{ command: cancel, note: { visibleToClient: true } }, ["note.body"]],
        [{ command: cancel, note: { body: "\u200b" } }, ["note.body"]],
        [{ command: hold("other"), note: { body: "\u3164 \u200d" } }, ["note.body"]],
        [{ command: release, ...version, note: {} }, ["note.body"]],
        [{ command: release, ...version, note: { body: "" } }, ["note.body"]],
        [
          { command: hold("cancellation_requested"), note: { visibleToClient: false } },
          ["note.visibleToClient"],
        ],
        [{ command: cancel, note: { body: "SECRET".repeat(400) } }, ["note.body"]],
        [{ command: hold("stock_problem"), note: { body: "SECRET\u0000" } }, ["note.body"]],
      ];
      for (const [input, fields] of cases) {
        // An order that does not exist gives the same answer: it was not read yet.
        for (const orderId of [order.id, randomUUID()]) {
          const err = (await app
            .withScope(t.all, (tx) =>
              applyOrderCommand(tx, { orderId, ...input } as CommandInput, dp),
            )
            .catch((e: unknown) => e)) as Error;
          expect(err, JSON.stringify(input).slice(0, 90)).toMatchObject({
            name: "OrderCommandInputError",
            fields,
          });
          expect(err.message).not.toContain("SECRET");
        }
      }
      const longest = "x".repeat(NOTE_BODY_MAX);
      await apply(t.all, order.id, cancel, { note: { body: `${longest} ` } });
      expect((await read(t.all, order.id))[0]!.text).toBe(longest);
    });

    it("a client user cannot hide their note, refused before the first write", async () => {
      const client = await scopeOf("client_admin");
      // Its release would ask for stock first, which is an outbox row.
      await owner.transaction((tx) =>
        tx.update(s.clients).set({ shippingOnly: false }).where(eq(s.clients.id, t.c1.clientId)),
      );
      try {
        const order = await newOrder({ status: "AWAITING_STOCK" });
        await apply(t.all, order.id, hold("stock_problem"));
        const before = await stored(order.id);
        await app.withScope(client, async (tx) => {
          await expect(
            applyOrderCommand(
              tx,
              {
                orderId: order.id,
                command: release,
                expectedVersion: before.order.orderVersion,
                note: { body: "Go", visibleToClient: false },
              },
              dp,
            ),
          ).rejects.toMatchObject({
            name: "OrderCommandInputError",
            fields: ["note.visibleToClient"],
          });
        }); // and the caller commits
        expect(await stored(order.id)).toEqual(before);
        // The same command does ask once it is allowed.
        await apply(client, order.id, release, { note: { body: "Go" } });
        expect((await stored(order.id)).outbox.map((o) => o.type)).toContain("order.stock_needed");
      } finally {
        await owner.transaction((tx) =>
          tx.update(s.clients).set({ shippingOnly: true }).where(eq(s.clients.id, t.c1.clientId)),
        );
      }
    });

    it("words without the keys are a mistake of the code, found before any read", async () => {
      const note = { body: "SECRET" };
      const call = app.withScope(t.all, (tx) =>
        applyOrderCommand(tx, { orderId: randomUUID(), command: cancel, note }),
      );
      const err = (await call.catch((e: unknown) => e)) as Error;
      expect(err.name).toBe("Error");
      expect(err.message).toMatch(/needs the data protection keys/);
      expect(err.message).not.toContain("SECRET");
    });
  });
});
