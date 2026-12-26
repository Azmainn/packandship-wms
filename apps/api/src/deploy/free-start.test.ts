import { MigratorDatabase, runSeed, schema as s, SEED_DEFAULTS } from "@pns/db";
import { createTestDatabase, testBaseUrl, testKey, type TestDatabase } from "@pns/db/testing";
import { EnvError, parseEnv } from "@pns/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { badDataKeys } from "../testing/data-keys";
import {
  firstAdminNeedsInvite,
  firstAdminStep,
  freeStartEnvSchema,
  readFirstAdmin,
  webOrigin,
} from "./free-start";
import { DEPLOY_ONLY_VARS, handOverEnv } from "./runtime-env";

const deployed = {
  NODE_ENV: "production",
  DEPLOY_ENV: "staging",
  DATABASE_MIGRATOR_URL: "postgresql://pns_owner:ownerpw@dpg-x:5432/pns",
  DATABASE_APP_PASSWORD: "app-password-0123456789",
  DATABASE_RELAY_PASSWORD: "relay-password-0123456789",
  DATABASE_AUTH_PASSWORD: "auth-password-0123456789",
  DATA_ENCRYPTION_KEYS: `k1:${testKey()}`,
  DATA_INDEX_KEY: testKey(),
};

describe("free start: settings", () => {
  it("runs on staging only, without backups (AC-21)", () => {
    expect(parseEnv(freeStartEnvSchema, deployed).DEPLOY_ENV).toBe("staging");
    for (const bad of [{ DEPLOY_ENV: "production" }, { BACKUP_BEFORE_MIGRATE: "true" }]) {
      expect(() => parseEnv(freeStartEnvSchema, { ...deployed, ...bad })).toThrow(EnvError);
    }
  });

  it.each(badDataKeys())("stops on $name before anything runs (spec 0016 AC-2)", (bad) => {
    try {
      parseEnv(freeStartEnvSchema, { ...deployed, ...bad.env });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).toContain(bad.message);
      for (const part of bad.secrets) expect(String(e)).not.toContain(part);
    }
  });

  it("takes the public address from Render unless one is typed by hand (AC-20)", () => {
    const RENDER_EXTERNAL_URL = "https://pns-staging-free.onrender.com";
    expect(webOrigin({ RENDER_EXTERNAL_URL })).toBe(RENDER_EXTERNAL_URL);
    expect(webOrigin({ RENDER_EXTERNAL_URL, WEB_ORIGIN: "" })).toBe(RENDER_EXTERNAL_URL);
    expect(webOrigin({ RENDER_EXTERNAL_URL, WEB_ORIGIN: "https://typed.example" })).toBe(
      "https://typed.example",
    );
    expect(() => webOrigin({})).toThrow(/WEB_ORIGIN/);
  });

  it("hands over the three logins and nothing the start step alone may hold (AC-16)", () => {
    const env = handOverEnv({
      ...deployed,
      WEB_ORIGIN: "https://typed.example",
      FIRST_ADMIN_EMAIL: "a@b.test",
      FIRST_ADMIN_NAME: "A",
      UNSET: undefined,
    });
    for (const [key, login] of [
      ["DATABASE_URL", "pns_app"],
      ["DATABASE_RELAY_URL", "pns_relay"],
      ["DATABASE_AUTH_URL", "pns_auth"],
    ] as const) {
      expect(new URL(env[key]!).username).toBe(login);
    }
    for (const name of [...DEPLOY_ONLY_VARS, "FIRST_ADMIN_EMAIL", "FIRST_ADMIN_NAME", "UNSET"]) {
      expect(env).not.toHaveProperty(name);
    }
    expect(JSON.stringify(env)).not.toContain("ownerpw");
    // The API reads these two when it starts.
    expect(env.DATA_ENCRYPTION_KEYS).toBe(deployed.DATA_ENCRYPTION_KEYS);
    expect(env.DATA_INDEX_KEY).toBe(deployed.DATA_INDEX_KEY);
    expect(env.WEB_ORIGIN).toBe("https://typed.example");
  });

  it("skips a missing or mistyped first admin, and never logs the value (AC-21)", () => {
    const lines: string[] = [];
    const read = (FIRST_ADMIN_EMAIL?: string, FIRST_ADMIN_NAME?: string) =>
      readFirstAdmin({ FIRST_ADMIN_EMAIL, FIRST_ADMIN_NAME }, (l) => lines.push(l));
    expect(read()).toBeNull();
    expect(lines).toEqual([]);
    expect(read(" Owner@Example.com ", " Owner ")).toEqual({
      email: "owner@example.com",
      name: "Owner",
    });
    expect(read("not-an-address", "Owner")).toBeNull();
    expect(read("", "Owner")).toBeNull();
    expect(read("owner@example.com", "")).toBeNull();
    expect(lines).toHaveLength(3);
    expect(lines.join()).not.toMatch(/not-an-address|owner@example/);
  });
});

const baseUrl = testBaseUrl();
describe.skipIf(!baseUrl && !process.env.CI)("free start: the first admin (AC-21)", () => {
  let tdb: TestDatabase;
  let owner: MigratorDatabase;
  let orgId: string;
  const DAY = 86_400_000;

  /** An admin with one invite, as the invite command writes it. */
  const invited = (email: string, expiresInMs = 7 * DAY, invitedBy: string | null = null) =>
    owner.transaction(async (tx) => {
      const [u] = await tx
        .insert(s.users)
        .values({ orgId, email, name: "A", role: "admin", status: "invited" })
        .returning();
      const [i] = await tx
        .insert(s.invites)
        .values({
          orgId,
          kind: "invite",
          userId: u!.id,
          invitedBy,
          tokenHash: crypto.randomUUID(),
          expiresAt: new Date(Date.now() + expiresInMs),
        })
        .returning();
      return { userId: u!.id, inviteId: i!.id };
    });
  const invite = (id: string) =>
    owner.transaction(async (tx) => {
      const [row] = await tx.select().from(s.invites).where(eq(s.invites.id, id));
      return row!;
    });

  beforeAll(async () => {
    tdb = await createTestDatabase(baseUrl ?? "");
    ({ orgId } = await runSeed(tdb.url));
    owner = new MigratorDatabase({
      connectionString: tdb.url,
      poolMax: 2,
      applicationName: "t",
    });
  }, 60_000);
  afterAll(async () => {
    await owner?.close();
    await tdb?.drop();
  });
  beforeEach(() =>
    owner.transaction(async (tx) => {
      await tx.delete(s.invites);
      await tx.delete(s.users);
    }),
  );

  it("is needed on an empty organisation, and again once the invite has expired", async () => {
    expect(SEED_DEFAULTS.orgSlug).toBe("pack-and-ship");
    expect(await firstAdminNeedsInvite(tdb.url, "a@x.test")).toBe(true);
    const { inviteId } = await invited("a@x.test");
    expect(await firstAdminNeedsInvite(tdb.url, "a@x.test")).toBe(false);
    await owner.transaction((tx) =>
      tx
        .update(s.invites)
        .set({ expiresAt: new Date(Date.now() - DAY) })
        .where(eq(s.invites.id, inviteId)),
    );
    expect(await firstAdminNeedsInvite(tdb.url, "a@x.test")).toBe(true);
  });

  it("is not needed once an admin is active, and then touches no invite", async () => {
    const a = await invited("a@x.test");
    const b = await invited("b@x.test");
    await owner.transaction((tx) =>
      tx.update(s.users).set({ status: "active" }).where(eq(s.users.id, a.userId)),
    );
    expect(await firstAdminNeedsInvite(tdb.url, "c@x.test")).toBe(false);
    expect((await invite(b.inviteId)).revokedAt).toBeNull();
  });

  it("a corrected address cancels the old link, with an audit row; app invites stay", async () => {
    const typo = await invited("typo@x.test");
    const fromApp = await invited("app@x.test", 7 * DAY, typo.userId);
    expect(await firstAdminNeedsInvite(tdb.url, "right@x.test")).toBe(true);
    expect((await invite(typo.inviteId)).revokedAt).not.toBeNull();
    expect((await invite(fromApp.inviteId)).revokedAt).toBeNull();
    const audit = await owner.transaction((tx) =>
      tx.select().from(s.auditLog).where(eq(s.auditLog.targetId, typo.inviteId)),
    );
    expect(audit.map((r) => r.action)).toEqual(["invite.revoked"]);
  });

  const env = () => ({
    DATABASE_MIGRATOR_URL: tdb.url,
    FIRST_ADMIN_EMAIL: "a@x.test",
    FIRST_ADMIN_NAME: "A",
  });

  it("two starts at once issue one invite", async () => {
    let issued = 0;
    const lines: string[] = [];
    const step = () =>
      firstAdminStep(
        env(),
        (l) => lines.push(l),
        async (admin) => {
          issued++;
          await invited(admin.email);
          return 0;
        },
      );
    await Promise.all([step(), step()]);
    expect(issued).toBe(1);
    expect(lines).toEqual(["first-admin: invite link follows", "first-admin: nothing to do"]);
  });

  it("a failing invite is logged and does not stop the start", async () => {
    const lines: string[] = [];
    await firstAdminStep(
      env(),
      (l) => lines.push(l),
      () => Promise.resolve(3),
    );
    expect(lines.at(-1)).toBe("first-admin: failed, the invite command exited 3");
    await firstAdminStep(
      { ...env(), DATABASE_MIGRATOR_URL: "postgres://u:pw-secret@127.0.0.1:1/x" },
      (l) => lines.push(l),
    );
    expect(lines.at(-1)).toMatch(/^first-admin: failed/);
    expect(lines.join()).not.toContain("pw-secret");
  });
});
