import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { gzipSync } from "node:zlib";
import { Logger } from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import { DiscoveryService, MetadataScanner } from "@nestjs/core";
import { createDataProtection } from "@pns/db";
import { testBaseUrl, testKey } from "@pns/db/testing";
import type { FakeShopify } from "@pns/integrations-shopify/fake";
import { Client } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { IS_PUBLIC, SIGNED_BY_CALLER } from "../auth/decorators";
import { CHANNEL_CONNECTOR } from "../infra.module";
import { api, type Harness, makeAdmin, makeOrg, startHarness } from "../testing/harness";
import { WebhookController } from "./webhook.controller";

// Integration (spec 0026 AC-1, AC-2, AC-16, AC-17): a store's messages at the public route. The
// worker is off, so a message stays as it arrived; `rehearsal.e2e.test.ts` runs the whole way.
// Made up shops and people only.
const baseUrl = testBaseUrl();
const HOOK = "/api/hooks/shopify";
const REFUSED = { code: "UNAUTHENTICATED", message: "Not signed by a known shop" };

describe.skipIf(!baseUrl && !process.env.CI)("a store's messages (spec 0026)", () => {
  const encryptionKeys = `k1:${testKey()}`;
  const dp = createDataProtection({ encryptionKeys, indexKey: testKey() });
  let h: Harness;
  let pg: Client;
  let shopify: FakeShopify;
  let n = 0;
  const logged: unknown[] = [];
  const written: string[] = [];

  const rows = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pg.query<T>(text, params)).rows;
  /** Everything a message can leave behind, of every org. */
  const counts = async () =>
    (
      await rows(
        `select (select count(*)::int from webhook_inbox) as inbox,
                (select count(*)::int from outbox) as events,
                (select count(*)::int from audit_log) as audit`,
      )
    )[0];

  interface Store {
    orgId: string;
    clientId: string;
    storeId: string;
    domain: string;
  }
  let own: Store;
  let other: Store;

  beforeAll(async () => {
    vi.stubEnv("WORKER_IN_PROCESS", "false");
    vi.stubEnv("LOG_LEVEL", "info");
    vi.stubEnv("DATA_ENCRYPTION_KEYS", encryptionKeys);
    for (const level of ["log", "warn", "error", "debug"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    const write = ((chunk: Uint8Array | string, ...rest: unknown[]) => {
      written.push(Buffer.from(chunk as Uint8Array).toString("utf8"));
      const done = rest.at(-1);
      if (typeof done === "function") (done as () => void)();
      return true;
    }) as typeof process.stdout.write;
    vi.spyOn(process.stdout, "write").mockImplementation(write);
    h = await startHarness(baseUrl ?? "");
    shopify = h.app.get<FakeShopify>(CHANNEL_CONNECTOR);
    pg = new Client({ connectionString: h.tdb.url });
    await pg.connect();
    const [a, b] = [await makeOrg(h, "hook-a"), await makeOrg(h, "hook-b")];
    await rows("update clients set status = 'active', shipping_only = true");
    own = await makeStore(a, (await makeAdmin(h, a.org.id, "admin@hook-a.test")).cookie);
    other = await makeStore(b, (await makeAdmin(h, b.org.id, "admin@hook-b.test")).cookie);
  }, 180_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await pg?.end();
    await h?.close();
  });

  /** A store with its app's keys, as an admin saves them: enough to sign with. */
  async function makeStore(org: Awaited<ReturnType<typeof makeOrg>>, cookie: string) {
    const domain = `hook-${++n}.myshopify.com`;
    const keys = { appClientId: `key-${n}`, appClientSecret: `hook-app-secret-${n}` };
    const [row] = await rows<{ id: string }>(
      `insert into stores (org_id, client_id, channel, name, shop_domain, status)
       values ($1, $2, 'shopify', 'Fixture shop', $3, 'disconnected') returning id`,
      [org.org.id, org.c1.id, domain],
    );
    const t = { orgId: org.org.id, clientId: org.c1.id, storeId: row!.id, domain };
    shopify.addShop(domain, { appClientId: keys.appClientId, appSecret: keys.appClientSecret });
    const path = `/api/v1/clients/${t.clientId}/stores/${t.storeId}/connection`;
    expect((await api(h, cookie).put(path, keys)).status).toBe(200);
    return t;
  }

  const body = '{"id":820982911946154508,"note":"Für Zoë, ring at Wilhelmina\\u2019s door 🚪"}';
  const headersOf = (t: Store, signed = body) => ({
    "content-type": "application/json",
    "x-shopify-topic": "orders/create",
    "x-shopify-shop-domain": t.domain,
    "x-shopify-hmac-sha256": shopify.sign(t.domain, signed),
    "x-shopify-webhook-id": randomUUID(),
    "x-shopify-event-id": randomUUID(),
    "x-shopify-triggered-at": "2026-12-31T10:00:00.123456789Z",
    "x-shopify-api-version": "2026-10",
  });
  /** As Shopify's server sends it: no cookie and no origin. */
  const send = (headers: Record<string, string | undefined>, text = body) => {
    const call = request(h.app.getHttpServer()).post(HOOK);
    for (const [name, value] of Object.entries(headers)) {
      if (value !== undefined) void call.set(name, value);
    }
    return call.send(text);
  };
  const inboxOf = (webhookId: string) =>
    rows("select * from webhook_inbox where webhook_id = $1", [webhookId]);

  it("AC-2: stores a signed message once, encrypted, with one event for its job", async () => {
    const headers = headersOf(own);
    const res = await send(headers);
    expect(res.status).toBe(200);
    expect(res.text).toBe("");
    const [row, ...more] = await inboxOf(headers["x-shopify-webhook-id"]);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      org_id: own.orgId,
      client_id: own.clientId,
      store_id: own.storeId,
      event_id: headers["x-shopify-event-id"],
      topic: "orders/create",
      triggered_at: new Date("2026-12-31T10:00:00.123Z"),
      api_version: "2026-10",
      status: "received",
      attempts: 0,
      last_error_code: null,
      processed_at: null,
    });
    // Byte for byte what was signed, and not readable without the key.
    expect(row!.payload_enc).not.toContain("Wilhelmina");
    const context = `${own.orgId}:webhook_inbox:${own.storeId}:${headers["x-shopify-webhook-id"]}:payload`;
    expect(dp.decryptField(row!.payload_enc as string, context)).toBe(body);
    expect(
      await rows(
        "select type, org_id, client_id, payload from outbox where payload->>'inboxId' = $1",
        [row!.id],
      ),
    ).toEqual([
      {
        type: "webhook.received",
        org_id: own.orgId,
        client_id: own.clientId,
        payload: { storeId: own.storeId, inboxId: row!.id },
      },
    ]);
  });

  it("AC-2: the same delivery five times at once is one message and one event", async () => {
    const headers = headersOf(own);
    const before = (await counts())!;
    const sent = await Promise.all(Array.from({ length: 5 }, () => send(headers)));
    expect(sent.map((res) => res.status)).toEqual([200, 200, 200, 200, 200]);
    expect((await send(headers)).status).toBe(200);
    expect(await counts()).toEqual({
      ...before,
      inbox: (before.inbox as number) + 1,
      events: (before.events as number) + 1,
    });
  });

  it("the same id of two stores is two messages, each in its own org", async () => {
    const id = randomUUID();
    for (const t of [own, other]) {
      expect((await send({ ...headersOf(t), "x-shopify-webhook-id": id })).status).toBe(200);
    }
    expect((await inboxOf(id)).map((row) => row.org_id).sort()).toEqual(
      [own.orgId, other.orgId].sort(),
    );
  });

  it("AC-1, AC-17: a forged signature and an unknown shop get the same 401 and store nothing", async () => {
    const before = await counts();
    const good = headersOf(own);
    const check = vi.spyOn(shopify, "isSignedMessage");
    const refused: [string, Record<string, string | undefined>, string?][] = [
      ["another body", good, body.replace("Zo", "Zz")],
      ["the same JSON with other bytes", good, `${body} `],
      ["another store's secret", { ...good, "x-shopify-shop-domain": other.domain }],
      ["an unknown shop", { ...good, "x-shopify-shop-domain": "nobody.myshopify.com" }],
      ["the domain in other letters", { ...good, "x-shopify-shop-domain": `${own.domain}.` }],
      ["no shop", { ...good, "x-shopify-shop-domain": undefined }],
      ["no signature", { ...good, "x-shopify-hmac-sha256": undefined }],
      ["a signature of nothing", { ...good, "x-shopify-hmac-sha256": "AAAA" }],
      ["no body", good, ""],
      // Nothing looks inside before the signature was checked.
      ["a body that is no JSON", good, "{"],
      ["no id either", { ...good, "x-shopify-webhook-id": undefined }, "{}"],
    ];
    for (const [name, headers, text] of refused) {
      const res = await send(headers, text);
      expect({ name, status: res.status, body: res.body as unknown }).toEqual({
        name,
        status: 401,
        body: REFUSED,
      });
    }
    // Also for a shop we do not know, so the time of an answer tells nothing.
    expect(check).toHaveBeenCalledTimes(refused.length);
    check.mockRestore();
    expect(await counts()).toEqual(before);
  });

  it("AC-2: a signed message without an id or a topic is 400 and stores nothing", async () => {
    const before = await counts();
    for (const name of ["x-shopify-webhook-id", "x-shopify-topic"]) {
      const res = await send({ ...headersOf(own), [name]: undefined });
      expect(res).toMatchObject({ status: 400, body: { code: "BAD_REQUEST" } });
    }
    expect(await counts()).toEqual(before);
  });

  it("a signed message whose headers are longer than any of Shopify's is 400 too", async () => {
    const before = await counts();
    for (const [name, limit] of [
      ["x-shopify-webhook-id", 200],
      ["x-shopify-topic", 100],
      ["x-shopify-event-id", 200],
      ["x-shopify-api-version", 20],
    ] as const) {
      const long = { ...headersOf(own), [name]: "x".repeat(limit + 1) };
      expect(await send(long), name).toMatchObject({ status: 400, body: { code: "BAD_REQUEST" } });
      // The signature comes first.
      expect((await send({ ...long, "x-shopify-hmac-sha256": "AAAA" })).status, name).toBe(401);
    }
    expect(await counts()).toEqual(before);
  });

  it("reads the bytes as they were sent: a compressed body is refused", async () => {
    const before = await counts();
    const zipped = gzipSync(body).toString("latin1");
    const res = await send({ ...headersOf(own), "content-encoding": "gzip" }, zipped);
    expect(res).toMatchObject({ status: 415, body: { code: "BAD_REQUEST" } });
    expect(await counts()).toEqual(before);
  });

  it("AC-1: reads up to 1 MB, and no more", async () => {
    const before = await counts();
    const big = `{"id":1,"note":"${"x".repeat(1024 * 1024)}"}`;
    const res = await send(headersOf(own, big), big);
    expect(res).toMatchObject({ status: 413, body: { code: "PAYLOAD_TOO_LARGE" } });
    expect(await counts()).toEqual(before);
    const fits = big.slice(0, 1024 * 1024 - 2) + '"}';
    expect((await send(headersOf(own, fits), fits)).status).toBe(200);
  });

  it("stores what is signed whatever it says: the job decides", async () => {
    for (const [text, topic] of [
      ["{", "orders/create"],
      [body, "products/update"],
    ] as const) {
      const headers = { ...headersOf(own, text), "x-shopify-topic": topic };
      const odd = { ...headers, "x-shopify-triggered-at": "soon", "x-shopify-event-id": undefined };
      expect((await send(odd, text)).status).toBe(200);
      expect(await inboxOf(headers["x-shopify-webhook-id"])).toMatchObject([
        { topic, status: "received", triggered_at: null, event_id: null },
      ]);
    }
  });

  describe("the origin check", () => {
    it("lets through this one route and no other", () => {
      const scanner = h.app.get(MetadataScanner, { strict: false });
      const found: string[] = [];
      for (const { metatype } of h.app.get(DiscoveryService, { strict: false }).getControllers()) {
        const type = metatype as new () => unknown;
        expect(Reflect.getMetadata(SIGNED_BY_CALLER, type), type.name).toBeUndefined();
        const proto = type.prototype as Record<string, object>;
        for (const name of scanner.getAllMethodNames(proto)) {
          const handler = proto[name]!;
          if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
          if (Reflect.getMetadata(SIGNED_BY_CALLER, handler) === undefined) continue;
          expect(Reflect.getMetadata(IS_PUBLIC, handler), name).toBe(true);
          found.push(`${type.name}.${name}`);
        }
      }
      // A route added here skips the origin check: it has to check a signature first instead.
      expect(found).toEqual(["WebhookController.receive"]);
    });

    it("refuses the same message when the route does not say it is signed by its caller", async () => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- only its metadata is used
      const handler = WebhookController.prototype.receive;
      const before = await counts();
      Reflect.deleteMetadata(SIGNED_BY_CALLER, handler);
      try {
        expect(await send(headersOf(own))).toMatchObject({
          status: 403,
          body: { code: "CSRF_ORIGIN_REJECTED" },
        });
      } finally {
        Reflect.defineMetadata(SIGNED_BY_CALLER, true, handler);
      }
      expect(await counts()).toEqual(before);
      expect((await send(headersOf(own))).status).toBe(200);
    });

    it("every other way in stays closed, and a browser gains nothing here", async () => {
      const server = h.app.getHttpServer();
      const crossSite = { origin: "https://evil.example", "sec-fetch-site": "cross-site" };
      expect((await request(server).post("/api/v1/stores/sync").set(crossSite)).body).toMatchObject(
        { code: "CSRF_ORIGIN_REJECTED" },
      );
      expect((await request(server).post(HOOK).set(crossSite)).status).toBe(401);
      expect((await request(server).get(HOOK)).status).toBe(404);
    });
  });

  // Last on purpose: it reads what every test above logged.
  it("AC-16: no payload, header value or secret reached a log line", () => {
    const text = [inspect(logged, { depth: Infinity, maxArrayLength: null, maxStringLength: null })]
      .concat(written)
      .join("\n");
    expect(text).toContain("webhook.received");
    expect(text).toContain("webhook.repeated");
    expect(text).toContain(`"path":"${HOOK}"`);
    for (const secret of ["hook-app-secret", "Wilhelmina", "820982911946154508", "myshopify"]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toContain("orders/create");
    expect(text).not.toContain(shopify.sign(own.domain, body));
  });
});
