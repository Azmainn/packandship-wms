import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Database,
  emitEvent,
  handleEventOnce,
  MigratorDatabase,
  recordAudit,
  RegistryError,
  schema as s,
  type TenantScope,
} from "./index";
import { createTestDatabase, testBaseUrl } from "./testing";

// Integration (spec 0006): the audit log and outbox helpers as the app login sees them.
const baseUrl = testBaseUrl();

function pgError(e: unknown): { code?: string; message?: string } {
  const err = e as { code?: string; message?: string; cause?: { code?: string } };
  return err?.cause?.code ? err.cause : err;
}
async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return pgError(e);
  }
  throw new Error("expected the statement to fail");
}

describe.skipIf(!baseUrl && !process.env.CI)("audit log and outbox (spec 0006)", () => {
  let tdb: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: MigratorDatabase;
  let app: Database;
  let orgId: string;
  let clientId: string;
  let otherClientId: string;
  let adminId: string;
  let otherUserId: string;

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    owner = new MigratorDatabase({ connectionString: tdb.url, poolMax: 2, applicationName: "t" });
    app = new Database({ connectionString: tdb.appUrl, poolMax: 2, applicationName: "t" });
    await owner.transaction(async (tx) => {
      const [org] = await tx
        .insert(s.organizations)
        .values({ slug: `audit-${randomUUID().slice(0, 8)}`, name: "A" })
        .returning();
      orgId = org!.id;
      const [w] = await tx
        .insert(s.warehouses)
        .values({ orgId, code: "W1", name: "W1" })
        .returning();
      const [c1] = await tx
        .insert(s.clients)
        .values({ orgId, warehouseId: w!.id, code: "C1", name: "C1" })
        .returning();
      const [c2] = await tx
        .insert(s.clients)
        .values({ orgId, warehouseId: w!.id, code: "C2", name: "C2" })
        .returning();
      clientId = c1!.id;
      otherClientId = c2!.id;
      const mk = async (role: "admin" | "operator") => {
        const [u] = await tx
          .insert(s.users)
          .values({ orgId, email: `${randomUUID()}@example.com`, name: role, role })
          .returning();
        return u!.id;
      };
      adminId = await mk("admin");
      otherUserId = await mk("operator");
    });
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  const admin = (): TenantScope => ({ orgId, clientIds: "all", userId: adminId });
  const system = (): TenantScope => ({ orgId, clientIds: "all", userId: null });
  const clientOnly = (): TenantScope => ({ orgId, clientIds: [clientId], userId: null });

  it("AC-2: the actor comes from the scope, user or system", async () => {
    const rows = await app.withScope(admin(), async (tx) => {
      await recordAudit(tx, { action: "invite.resent", orgId, targetId: randomUUID() });
      return tx.select().from(s.auditLog).where(eq(s.auditLog.action, "invite.resent"));
    });
    expect(rows.at(-1)).toMatchObject({ actorKind: "user", actorUserId: adminId });
    const sys = await app.withScope(system(), async (tx) => {
      await recordAudit(tx, { action: "invite.revoked", orgId, targetId: randomUUID() });
      return tx.select().from(s.auditLog).where(eq(s.auditLog.action, "invite.revoked"));
    });
    expect(sys.at(-1)).toMatchObject({ actorKind: "system", actorUserId: null });
  });

  it("AC-2: a forged actor is refused by row level security", async () => {
    const err = await failure(
      app.withScope(admin(), (tx) =>
        tx.insert(s.auditLog).values({
          orgId,
          action: "invite.resent",
          actorKind: "user",
          actorUserId: otherUserId,
        }),
      ),
    );
    expect(err.code).toBe("42501");
  });

  it("AC-1: the app can't update, delete or truncate the log", async () => {
    for (const stmt of [
      sql`update audit_log set action = 'x'`,
      sql`delete from audit_log`,
      sql`truncate audit_log`,
    ]) {
      const err = await failure(app.withScope(admin(), (tx) => tx.execute(stmt)));
      expect(err.message).toMatch(/permission denied/);
    }
  });

  it("AC-6: a client only scope reads no audit rows; an all clients scope does", async () => {
    const seen = await app.withScope(clientOnly(), (tx) => tx.select().from(s.auditLog));
    expect(seen).toHaveLength(0);
    const all = await app.withScope(system(), (tx) => tx.select().from(s.auditLog));
    expect(all.length).toBeGreaterThan(0);
    // A client scope may still write rows for its own client, never for another.
    await app.withScope(clientOnly(), (tx) =>
      recordAudit(tx, { action: "invite.resent", orgId, clientId, targetId: randomUUID() }),
    );
    const err = await failure(
      app.withScope(clientOnly(), (tx) =>
        recordAudit(tx, {
          action: "invite.resent",
          orgId,
          clientId: otherClientId,
          targetId: randomUUID(),
        }),
      ),
    );
    expect(err.code).toBe("42501");
  });

  it("AC-2, AC-7: a rollback removes the audit row and the outbox row with the change", async () => {
    const marker = randomUUID();
    await app
      .withScope(admin(), async (tx) => {
        await recordAudit(tx, { action: "invite.revoked", orgId, targetId: marker });
        await emitEvent(tx, { type: "system.noop", orgId, payload: { note: marker } });
        throw new Error("boom");
      })
      .catch(() => undefined);
    const left = await owner.transaction(async (tx) => ({
      audit: await tx.select().from(s.auditLog).where(eq(s.auditLog.targetId, marker)),
      outbox: await tx.execute(sql`select 1 from outbox where payload->>'note' = ${marker}`),
    }));
    expect(left.audit).toHaveLength(0);
    expect(left.outbox.rows).toHaveLength(0);
  });

  it("AC-3: unknown actions, unknown detail keys and bad field names are refused", async () => {
    const tries: (() => Promise<unknown>)[] = [
      () =>
        app.withScope(admin(), (tx) =>
          recordAudit(tx, { action: "nope" as "invite.resent", orgId }),
        ),
      () =>
        app.withScope(admin(), (tx) =>
          recordAudit(tx, {
            action: "auth.sign_in_failed",
            orgId,
            details: { reason: "password", locked: false, email: "a@b.c" } as never,
          }),
        ),
      () =>
        app.withScope(admin(), (tx) =>
          recordAudit(tx, {
            action: "user.password_changed",
            orgId,
            changedFields: ["Jane Smith"],
          }),
        ),
      () =>
        app.withScope(admin(), (tx) =>
          recordAudit(tx, {
            action: "authz.denied",
            orgId,
            details: { action: "users.read", route: "GET /api/v1/users/0b6f2c1e-1111" },
          }),
        ),
      () =>
        app.withScope(admin(), (tx) =>
          emitEvent(tx, { type: "system.noop", orgId, payload: { note: "x", extra: 1 } as never }),
        ),
    ];
    for (const t of tries) await expect(t()).rejects.toBeInstanceOf(RegistryError);
  });

  it("AC-9: a consumer handles an event once", async () => {
    const eventId = await app.withScope(system(), (tx) =>
      emitEvent(tx, { type: "system.noop", orgId, payload: { note: "once" } }),
    );
    let runs = 0;
    for (let i = 0; i < 2; i++) {
      await app.withScope(system(), (tx) =>
        handleEventOnce(tx, "test.consumer", { eventId, orgId }, () => {
          runs++;
          return Promise.resolve();
        }),
      );
    }
    expect(runs).toBe(1);
  });
});
