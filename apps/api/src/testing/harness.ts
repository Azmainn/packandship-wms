import "reflect-metadata";
import { createHash, createHmac } from "node:crypto";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { MigratorDatabase, schema as s } from "@pns/db";
import { createTestDatabase, type TestDatabase } from "@pns/db/testing";
import type { MemoryMailer } from "@pns/integrations-email";
import type { ChannelConnector } from "@pns/integrations-shopify";
import { FakeShopify } from "@pns/integrations-shopify/fake";
import { setupQueues } from "@pns/worker";
import { ROLES, type Role } from "@pns/domain";
import { jobs } from "@pns/shared";
import { sql } from "drizzle-orm";
import request from "supertest";
import type { Auth } from "../auth/auth";
import { PasswordPolicy } from "../auth/password-policy";
import type { Lockout } from "../auth/lockout";
import { AUTH, LOCKOUT, MAILER, PASSWORDS, PUBLIC_LIMIT } from "../auth/tokens";
import type { InviteService as InviteServiceType } from "../invites/invite.service";

export const ORIGIN = "http://localhost:3000";
/** Passwords the stubbed breach list knows (AC-9). */
const BREACHED = ["password1234", "correcthorsebatterystaple"];
export const GOOD_PASSWORD = "a long and unusual passphrase 7";

const sha1 = (p: string) => createHash("sha1").update(p).digest("hex").toUpperCase();

/** A Pwned Passwords stand in: knows `BREACHED`, can be made slow. */
function breachStub() {
  const state = { down: false, calls: 0 };
  const fetch = ((url: string | URL) => {
    state.calls++;
    if (state.down) return Promise.reject(new Error("timeout"));
    const prefix = String(url).split("/").at(-1)!;
    const lines = BREACHED.map(sha1)
      .filter((h) => h.startsWith(prefix))
      .map((h) => `${h.slice(5)}:42`);
    return Promise.resolve(
      new Response([...lines, "00000000000000000000000000000000000:0"].join("\r\n")),
    );
  }) as typeof globalThis.fetch;
  return { state, policy: new PasswordPolicy({ fetch, timeoutMs: 200 }) };
}

export interface Harness {
  app: NestExpressApplication;
  tdb: TestDatabase;
  owner: MigratorDatabase;
  auth: Auth;
  mailer: MemoryMailer;
  invites: InviteServiceType;
  breach: ReturnType<typeof breachStub>["state"];
  lockout: Lockout;
  close: () => Promise<void>;
}

/**
 * Boots the real API on a fresh migrated database, as the app login (pns_app).
 * Our public route limit is lifted unless `publicLimit` is given; Better Auth's own
 * limits follow `AUTH_RATE_LIMIT` (off under NODE_ENV=test unless a file sets it).
 */
export async function startHarness(
  baseUrl: string,
  opts: {
    publicLimit?: { max: number; windowMs: number };
    /** In place of the store in memory: the rehearsal's, which calls a server of this machine. */
    connector?: ChannelConnector;
  } = {},
): Promise<Harness> {
  const tdb = await createTestDatabase(baseUrl);
  await setupQueues(tdb.url);
  process.env.DATABASE_URL = tdb.appUrl;
  process.env.DATABASE_RELAY_URL = tdb.relayUrl;
  process.env.DATABASE_AUTH_URL = tdb.authUrl;
  const { AppModule } = await import("../app.module.js");
  const { configureApp } = await import("../bootstrap.js");
  const { InviteService } = await import("../invites/invite.service.js");
  const { CHANNEL_CONNECTOR } = await import("../infra.module.js");
  const breach = breachStub();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PASSWORDS)
    .useValue(breach.policy)
    // No test ever reaches a real store (spec 0022).
    .overrideProvider(CHANNEL_CONNECTOR)
    .useValue(opts.connector ?? new FakeShopify())
    .overrideProvider(PUBLIC_LIMIT)
    .useValue(opts.publicLimit ?? { max: 10_000, windowMs: 900_000 })
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
  configureApp(app);
  await app.init();
  const owner = new MigratorDatabase({
    connectionString: tdb.url,
    poolMax: 2,
    applicationName: "t",
  });
  // The 15 minute look at the stores (spec 0026) would start runs of its own in the middle of a
  // test that the clock passes :00, :15, :30 or :45 in. The worker's tests cover it.
  await owner.transaction((tx) =>
    tx.execute(sql`delete from pgboss.schedule where name = ${jobs.channelsPollStores.name}`),
  );
  return {
    app,
    tdb,
    owner,
    auth: app.get<Auth>(AUTH),
    mailer: app.get<MemoryMailer>(MAILER),
    invites: app.get(InviteService),
    breach: breach.state,
    lockout: app.get<Lockout>(LOCKOUT),
    close: async () => {
      await app.close();
      await owner.close();
      await tdb.drop();
    },
  };
}

export async function makeOrg(h: Harness, label: string) {
  return h.owner.transaction(async (tx) => {
    const [org] = await tx
      .insert(s.organizations)
      .values({ slug: `${label}-${crypto.randomUUID().slice(0, 8)}`, name: `Org ${label}` })
      .returning();
    const [w1] = await tx
      .insert(s.warehouses)
      .values({ orgId: org!.id, code: "W1", name: "W1", isDefault: true })
      .returning();
    const [w2] = await tx
      .insert(s.warehouses)
      .values({ orgId: org!.id, code: "W2", name: "W2" })
      .returning();
    const [c1] = await tx
      .insert(s.clients)
      .values({ orgId: org!.id, warehouseId: w1!.id, code: "C1", name: "C1" })
      .returning();
    const [c2] = await tx
      .insert(s.clients)
      .values({ orgId: org!.id, warehouseId: w2!.id, code: "C2", name: "C2" })
      .returning();
    return { org: org!, w1: w1!, w2: w2!, c1: c1!, c2: c2! };
  });
}

/** `name=value` pairs from Set-Cookie headers, joined for a Cookie header. */
export function cookiesFrom(res: request.Response, previous = ""): string {
  const jar = new Map<string, string>();
  for (const pair of previous.split("; ").filter(Boolean)) {
    const i = pair.indexOf("=");
    jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  for (const c of raw ?? []) {
    const first = c.split(";")[0]!;
    const i = first.indexOf("=");
    const name = first.slice(0, i);
    const value = first.slice(i + 1);
    if (value === "" || /max-age=0/i.test(c)) jar.delete(name);
    else jar.set(name, value);
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

/** A request with the browser's same origin headers. */
export function api(h: Harness, cookie = "") {
  const server = h.app.getHttpServer();
  const withHeaders = (t: request.Test) =>
    (cookie ? t.set("cookie", cookie) : t)
      .set("origin", ORIGIN)
      .set("sec-fetch-site", "same-origin");
  return {
    get: (path: string) => withHeaders(request(server).get(path)),
    post: (path: string, body?: object) => withHeaders(request(server).post(path)).send(body ?? {}),
    put: (path: string, body?: object) => withHeaders(request(server).put(path)).send(body ?? {}),
    del: (path: string) => withHeaders(request(server).delete(path)),
  };
}

export const tokenFromLink = (link: string) => decodeURIComponent(link.split("#t=")[1] ?? "");

/** The link in the last email to `email`. */
export function lastLink(h: Harness, email: string): string {
  const m = h.mailer.lastTo(email);
  if (!m || !("link" in m)) throw new Error(`no link mailed to ${email}`);
  return m.link;
}

/** Accept an invite link over HTTP; returns the session cookie. */
export async function acceptLink(h: Harness, link: string, password = GOOD_PASSWORD) {
  const res = await api(h)
    .post("/api/v1/invites/accept", { token: tokenFromLink(link), password })
    .expect(200);
  return {
    cookie: cookiesFrom(res),
    body: res.body as { userId: string; mfaSetupRequired: boolean },
  };
}

export async function signIn(h: Harness, email: string, password = GOOD_PASSWORD) {
  const res = await api(h).post("/api/auth/sign-in/email", { email, password });
  return { res, cookie: cookiesFrom(res) };
}

/** RFC 6238 TOTP (SHA1, 6 digits, 30 s) for an `otpauth://` URI, computed independently. */
export function totpCode(totpURI: string, at = Date.now()): string {
  const secret = new URL(totpURI).searchParams.get("secret")!.replace(/=+$/, "").toUpperCase();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const off = mac[mac.length - 1]! & 0xf;
  const n = (mac.readUInt32BE(off) & 0x7fffffff) % 1_000_000;
  return String(n).padStart(6, "0");
}

/**
 * The next step's code, which is accepted early. A code works once, so a test that has
 * just enrolled (and used the current one) signs in with this. For a third, a backup code.
 */
export const nextTotpCode = (totpURI: string): string => totpCode(totpURI, Date.now() + 30_000);

/**
 * Turn two factor on for a signed in user: enable (password), then confirm with a
 * code. Returns the TOTP URI and backup codes.
 */
export async function enrollTwoFactor(h: Harness, cookie: string, password = GOOD_PASSWORD) {
  const res = await api(h, cookie).post("/api/auth/two-factor/enable", { password }).expect(200);
  const { totpURI, backupCodes } = res.body as { totpURI: string; backupCodes: string[] };
  const code = totpCode(totpURI);
  const verify = await api(h, cookie)
    .post("/api/auth/two-factor/verify-totp", { code })
    .expect(200);
  return { totpURI, backupCodes, cookie: cookiesFrom(verify, cookie) };
}

/** The org's first admin, by the terminal link, with two factor on. */
export async function makeAdmin(h: Harness, orgId: string, email: string) {
  const first = await acceptLink(h, await h.invites.issueFirstAdmin(orgId, email, "Admin"));
  return { email, userId: first.body.userId, ...(await enrollTwoFactor(h, first.cookie)) };
}

/** Someone invited over HTTP by `as` who accepted. Two factor is not set up yet. */
export async function invitePerson(
  h: Harness,
  as: string,
  person: { role: string; email?: string; clientIds?: string[]; warehouseIds?: string[] },
) {
  const email = person.email ?? `${person.role}.${crypto.randomUUID().slice(0, 8)}@example.com`;
  await api(h, as)
    .post("/api/v1/invites", { name: "Person", ...person, email })
    .expect(201);
  return { email, ...(await acceptLink(h, lastLink(h, email))) };
}

/** One signed in user per role, two factor on where the role needs it: for role tests. */
export async function makeRoles(
  h: Harness,
  admin: { cookie: string; userId: string },
  scopes: Record<
    Exclude<Role, "admin" | "finance">,
    { clientIds?: string[]; warehouseIds?: string[] }
  >,
) {
  const cookies = { admin: admin.cookie } as Record<Role, string>;
  const ids = { admin: admin.userId } as Record<Role, string>;
  for (const role of ROLES) {
    if (role === "admin") continue;
    const scope = role === "finance" ? {} : scopes[role];
    const { cookie, body } = await invitePerson(h, admin.cookie, { role, ...scope });
    ids[role] = body.userId;
    cookies[role] = body.mfaSetupRequired ? (await enrollTwoFactor(h, cookie)).cookie : cookie;
  }
  return { cookies, ids };
}
