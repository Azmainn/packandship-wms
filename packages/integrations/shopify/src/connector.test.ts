import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createShopifyConnector } from "./connector";
import { ConnectorError } from "./port";
import { missingScopes } from "./scopes";

// Made up store, keys and answers. The shapes are those of Shopify's documentation.
const shopDomain = "made-up-shop.myshopify.com";
const app = { shopDomain, appClientId: "id-1", appSecret: "secret-1" };
const NOW = Date.UTC(2026, 11, 28);

function connector(status: number, body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
    ),
  );
  return { fetch, shopify: createShopifyConnector({ fetch, now: () => NOW }) };
}
const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => "no error",
    (error: unknown) => (error instanceof ConnectorError ? error.code : String(error)),
  );
const pair = {
  access_token: "a-1",
  scope: "read_orders, read_products",
  expires_in: 3600,
  refresh_token: "r-1",
  refresh_token_expires_in: 7_776_000,
};

describe("the approval page (spec 0022 AC-8)", () => {
  it("names the app, the access, the return address and the state", () => {
    const { shopify } = connector(200, {});
    const url = new URL(
      shopify.authorizeUrl({
        shopDomain,
        appClientId: "id-1",
        redirectUri: "https://app.example.com/api/v1/channels/shopify/callback",
        state: "s-1",
      }),
    );
    expect(url.origin + url.pathname).toBe(`https://${shopDomain}/admin/oauth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "id-1",
      scope: "read_orders,read_products",
      redirect_uri: "https://app.example.com/api/v1/channels/shopify/callback",
      state: "s-1",
    });
  });

  it.each(["evil.example.com", "x.myshopify.com.evil.example.com", "a/b.myshopify.com", ""])(
    "never sends anything to %j",
    async (shop) => {
      const { shopify, fetch } = connector(200, pair);
      const other = { ...app, shopDomain: shop };
      expect(() =>
        shopify.authorizeUrl({ ...other, redirectUri: "https://a.test", state: "s" }),
      ).toThrow();
      await expect(shopify.exchangeCode({ ...other, code: "c" })).rejects.toThrow("not the domain");
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});

describe("the signature of the return (spec 0022 AC-9)", () => {
  const { shopify } = connector(200, {});
  const query = { state: "s 1", shop: shopDomain, code: "c/1", timestamp: "1798416000" };
  // Written out by hand, so the code is not checked with itself.
  const message = `code=c%2F1&shop=${shopDomain}&state=s%201&timestamp=1798416000`;
  const hmac = createHmac("sha256", "secret-1").update(message).digest("hex");

  it("accepts Shopify's own, whatever the order", () => {
    expect(shopify.isSignedReturn({ hmac, ...query }, "secret-1")).toBe(true);
  });

  it("refuses another secret, a changed or an added value, and no signature", () => {
    expect(shopify.isSignedReturn({ hmac, ...query }, "secret-2")).toBe(false);
    expect(shopify.isSignedReturn({ hmac, ...query, code: "c/2" }, "secret-1")).toBe(false);
    expect(shopify.isSignedReturn({ hmac, ...query, extra: "1" }, "secret-1")).toBe(false);
    expect(shopify.isSignedReturn({ hmac, ...query, signature: "1" }, "secret-1")).toBe(false);
    expect(shopify.isSignedReturn({ hmac: hmac.slice(1), ...query }, "secret-1")).toBe(false);
    expect(shopify.isSignedReturn(query, "secret-1")).toBe(false);
  });
});

describe("tokens (spec 0022 AC-9, AC-10)", () => {
  it("exchanges the code for an expiring pair, with the times the answer gives", async () => {
    const { shopify, fetch } = connector(200, pair);
    expect(await shopify.exchangeCode({ ...app, code: "c-1" })).toEqual({
      accessToken: "a-1",
      accessTokenExpiresAt: new Date(NOW + 3_600_000),
      refreshToken: "r-1",
      refreshTokenExpiresAt: new Date(NOW + 7_776_000_000),
      scopes: ["read_orders", "read_products"],
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect((url as URL).href).toBe(`https://${shopDomain}/admin/oauth/access_token`);
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({
      client_id: "id-1",
      client_secret: "secret-1",
      code: "c-1",
      expiring: "1",
    });
  });

  it("renews with the refresh token", async () => {
    const { shopify, fetch } = connector(200, pair);
    await shopify.renewTokens({ ...app, refreshToken: "r-0" });
    expect(Object.fromEntries(fetch.mock.calls[0]![1]!.body as URLSearchParams)).toEqual({
      client_id: "id-1",
      client_secret: "secret-1",
      grant_type: "refresh_token",
      refresh_token: "r-0",
    });
  });

  it.each([
    [401, { error: "invalid_grant" }, "REFUSED"],
    [400, "<html>", "BAD_ANSWER"],
    [403, "<html>", "BLOCKED"],
    [404, "<html>", "BAD_ANSWER"],
    [402, {}, "UNAVAILABLE"],
    [429, {}, "UNAVAILABLE"],
    [503, "<html>", "UNAVAILABLE"],
    [200, "<html>", "BAD_ANSWER"],
    // A token that never ends is not what we asked for.
    [200, { access_token: "a", scope: "read_orders" }, "BAD_ANSWER"],
  ])("a %i answer %j is %s", async (status, body, code) => {
    const { shopify } = connector(status, body);
    expect(await codeOf(shopify.renewTokens({ ...app, refreshToken: "r" }))).toBe(code);
  });

  it.each([
    [400, "REFUSED"],
    [401, "REFUSED"],
    [403, "BLOCKED"],
    [404, "BAD_ANSWER"],
    [503, "UNAVAILABLE"],
  ])("a %i answer to the code of an approval is %s", async (status, code) => {
    const { shopify } = connector(status, "<html>");
    expect(await codeOf(shopify.exchangeCode({ ...app, code: "c" }))).toBe(code);
  });

  it("a broken line is UNAVAILABLE, and the error holds no secret", async () => {
    const shopify = createShopifyConnector({
      fetch: () => Promise.reject(new TypeError("fetch failed secret-1")),
    });
    const error = await shopify.exchangeCode({ ...app, code: "c-1" }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "UNAVAILABLE" });
    expect((error as Error).cause).toBeUndefined();
    expect(String((error as Error).stack)).not.toMatch(/secret-1|c-1/);
  });

  it("knows which access is missing; writing includes reading", () => {
    const required = ["read_orders", "read_products"];
    expect(missingScopes(["read_products", "write_orders"], required)).toEqual([]);
    expect(missingScopes(["write_products"], required)).toEqual(["read_orders"]);
    expect(missingScopes([], required)).toEqual(required);
  });
});

describe("open orders (spec 0022 AC-15, AC-16)", () => {
  const since = new Date("2026-11-01T04:00:00Z");
  const shop = { shopDomain, accessToken: "a-1" };
  const line = (n: number, over: object = {}) => ({
    id: `gid://shopify/LineItem/${n}`,
    name: `Tee / ${n}`,
    sku: " TEE-1 ",
    requiresShipping: true,
    unfulfilledQuantity: 2,
    currentQuantity: 2,
    nonFulfillableQuantity: 0,
    variant: { legacyResourceId: "45" },
    ...over,
  });
  const lines = (nodes: object[], endCursor: string | null = null) => ({
    pageInfo: { hasNextPage: endCursor !== null, endCursor },
    nodes,
  });
  const node = (id: string, over: object = {}) => ({
    id: `gid://shopify/Order/${id}`,
    legacyResourceId: id,
    name: `#${id}`,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-02T08:30:00Z",
    closed: false,
    cancelledAt: null,
    displayFinancialStatus: "PAID",
    displayFulfillmentStatus: "UNFULFILLED",
    note: "Leave it at the door",
    tags: ["vip"],
    shippingLine: { title: "Ground" },
    shippingAddress: {
      name: "Jane Smith",
      company: null,
      address1: "1 Main St",
      address2: null,
      city: "Austin",
      provinceCode: "TX",
      province: "Texas",
      zip: "78701",
      countryCodeV2: "US",
      phone: null,
    },
    lineItems: lines([line(1)]),
    ...over,
  });
  const answer = (nodes: object[], hasNextPage = false) => ({
    data: { orders: { pageInfo: { hasNextPage }, nodes } },
  });
  /** A connector that gives these answers one after the other, and what it was asked. */
  function answers(...bodies: object[]) {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(new Response(JSON.stringify(bodies.shift()))),
    );
    const sent = (call: number) =>
      JSON.parse(fetch.mock.calls[call]![1]!.body as string) as {
        query: string;
        variables: Record<string, unknown>;
      };
    const wait = vi.fn(() => Promise.resolve());
    return { shopify: createShopifyConnector({ fetch, wait }), sent, fetch, wait };
  }

  it("asks for a page of 50 open orders from the day on, lowest id first", async () => {
    const { shopify, sent } = answers(answer([node("90071992547409931")], true), answer([]));
    const page = await shopify.listOrders(shop, { since, after: null });
    expect(page.next).toBe("90071992547409931");
    expect(page.orders).toEqual([
      {
        id: "90071992547409931",
        number: "#90071992547409931",
        placedAt: new Date("2026-12-01T10:00:00Z"),
        updatedAt: new Date("2026-12-02T08:30:00Z"),
        cancelled: false,
        paid: true,
        paymentStatus: "PAID",
        held: false,
        service: "Ground",
        tags: ["vip"],
        note: "Leave it at the door",
        shipTo: {
          name: "Jane Smith",
          company: null,
          address1: "1 Main St",
          address2: null,
          city: "Austin",
          region: "TX",
          postalCode: "78701",
          country: "US",
          phone: null,
        },
        lines: [
          {
            id: "gid://shopify/LineItem/1",
            title: "Tee / 1",
            quantity: 2,
            sku: "TEE-1",
            variantId: "45",
          },
        ],
      },
    ]);
    expect(sent(0).query).toContain("sortKey: ID");
    expect(sent(0).variables).toMatchObject({
      first: 50,
      filter: "status:open created_at:>='2026-11-01T04:00:00.000Z'",
    });
    expect(await shopify.listOrders(shop, { since, after: page.next })).toEqual({
      orders: [],
      next: null,
    });
    expect(sent(1).variables.filter).toBe(
      "status:open created_at:>='2026-11-01T04:00:00.000Z' id:>=90071992547409932",
    );
  });

  it("keeps only what must be shipped and is not fulfilled yet", async () => {
    const { shopify } = answers(
      answer([
        node("1", {
          lineItems: lines([
            line(1, { requiresShipping: false }),
            line(2, { unfulfilledQuantity: 0 }),
            line(3, { unfulfilledQuantity: 1, sku: "", variant: null }),
          ]),
        }),
        node("2", {
          cancelledAt: "2026-12-02T10:00:00Z",
          shippingAddress: null,
          shippingLine: null,
          displayFinancialStatus: null,
          lineItems: lines([]),
        }),
      ]),
    );
    const { orders } = await shopify.listOrders(shop, { since, after: null });
    expect(orders[0]!.lines).toEqual([
      {
        id: "gid://shopify/LineItem/3",
        title: "Tee / 3",
        quantity: 1,
        sku: null,
        variantId: null,
      },
    ]);
    expect(orders[1]).toMatchObject({
      cancelled: true,
      paid: false,
      paymentStatus: null,
      service: null,
      shipTo: null,
      lines: [],
    });
  });

  it("never takes more units than the order still has, whatever counts as unfulfilled", async () => {
    const units = (unfulfilledQuantity: number, currentQuantity: number, gone: number) => ({
      unfulfilledQuantity,
      currentQuantity,
      nonFulfillableQuantity: gone,
    });
    const { shopify, sent } = answers(
      answer([
        node("1", {
          lineItems: lines([
            line(1, units(3, 2, 1)), // one of three refunded, still told as unfulfilled
            line(2, units(3, 0, 3)), // taken off the order
            line(3, units(2, 3, 0)), // one of three shipped
          ]),
        }),
      ]),
    );
    const { orders } = await shopify.listOrders(shop, { since, after: null });
    expect(orders[0]!.lines.map(({ id, quantity }) => [id.split("/").at(-1), quantity])).toEqual([
      ["1", 2],
      ["3", 2],
    ]);
    for (const field of ["currentQuantity", "nonFulfillableQuantity", "closed"]) {
      expect(sent(0).query).toContain(field);
    }
  });

  describe("when the store has too few points for the query", () => {
    const throttled = (requested: number, available: number, restoreRate = 100) => ({
      errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
      extensions: {
        cost: {
          requestedQueryCost: requested,
          actualQueryCost: null,
          throttleStatus: {
            maximumAvailable: 2000,
            currentlyAvailable: available,
            restoreRate,
          },
        },
      },
    });

    it.each([
      [throttled(750, 250), 5_000],
      [throttled(750, 745), 1_000],
      [throttled(900, 0, 10), 20_000],
    ])("%j waits for the missing ones and asks the same again", async (body, ms) => {
      const { shopify, sent, fetch, wait } = answers(body, answer([node("1")]));
      const { signal } = new AbortController();
      const { orders } = await shopify.listOrders(shop, { since, after: null }, signal);
      expect(orders).toHaveLength(1);
      expect(wait.mock.calls).toEqual([[ms, signal]]);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(sent(1)).toEqual(sent(0));
    });

    it("asks once more only, then it is UNAVAILABLE", async () => {
      const { shopify, fetch } = answers(throttled(750, 0), throttled(750, 0));
      expect(await codeOf(shopify.listOrders(shop, { since, after: null }))).toBe("UNAVAILABLE");
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("the real wait ends at a shutdown", async () => {
      const { shopify, fetch } = connector(200, throttled(2000, 0));
      const over = new AbortController();
      const asked = codeOf(shopify.listOrders(shop, { since, after: null }, over.signal));
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      over.abort();
      expect(await asked).toBe("UNAVAILABLE");
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  it("paid is PAID or PARTIALLY_REFUNDED, and held is ON_HOLD or SCHEDULED, nothing else", async () => {
    // Every value of Shopify's two lists (2026-10).
    const payments =
      "AUTHORIZED EXPIRED PAID PARTIALLY_PAID PARTIALLY_REFUNDED PENDING REFUNDED VOIDED".split(
        " ",
      );
    const fulfillments =
      "FULFILLED FULFILLMENT_NOT_REQUIRED IN_PROGRESS ON_HOLD OPEN PARTIALLY_FULFILLED PENDING_FULFILLMENT REQUEST_DECLINED RESTOCKED SCHEDULED UNFULFILLED".split(
        " ",
      );
    const { shopify } = answers(
      answer([
        ...payments.map((p, i) => node(String(i + 1), { displayFinancialStatus: p })),
        ...fulfillments.map((f, i) => node(String(i + 100), { displayFulfillmentStatus: f })),
      ]),
    );
    const { orders } = await shopify.listOrders(shop, { since, after: null });
    const [paid, held] = [orders.slice(0, payments.length), orders.slice(payments.length)];
    expect(payments.filter((_, i) => paid[i]!.paid)).toEqual(["PAID", "PARTIALLY_REFUNDED"]);
    expect(fulfillments.filter((_, i) => held[i]!.held)).toEqual(["ON_HOLD", "SCHEDULED"]);
  });

  it("an order with many lines is read to its last one", async () => {
    const more = (nodes: object[], end: string | null = null) => ({
      data: { order: { lineItems: lines(nodes, end) } },
    });
    const { shopify, sent, fetch } = answers(
      answer([node("1", { lineItems: lines([line(1)], "c1") }), node("2")]),
      more([line(2)], "c2"),
      more([line(3)]),
    );
    const { orders } = await shopify.listOrders(shop, { since, after: null });
    expect(orders.map((order) => order.lines.length)).toEqual([3, 1]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sent(1).variables).toEqual({ id: "gid://shopify/Order/1", first: 250, after: "c1" });
    expect(sent(2).variables).toMatchObject({ after: "c2" });
  });

  it("an answer to another question is BAD_ANSWER: an older order, a closed one, or one already passed", async () => {
    const closed = answers(answer([node("7", { closed: true })]));
    expect(await codeOf(closed.shopify.listOrders(shop, { since, after: null }))).toBe(
      "BAD_ANSWER",
    );
    const old = answers(answer([node("7", { createdAt: "2026-10-31T10:00:00Z" })]));
    expect(await codeOf(old.shopify.listOrders(shop, { since, after: null }))).toBe("BAD_ANSWER");
    const passed = answers(answer([node("7")]));
    expect(await codeOf(passed.shopify.listOrders(shop, { since, after: "7" }))).toBe("BAD_ANSWER");
  });

  it("lines that lead nowhere end the reading, an order that is gone is tried again", async () => {
    const page = answer([node("1", { lineItems: lines([line(1)], "c1") })]);
    const empty = answers(page, { data: { order: { lineItems: lines([], "c1") } } });
    expect(await codeOf(empty.shopify.listOrders(shop, { since, after: null }))).toBe("BAD_ANSWER");
    // More lines, and no place to go on from.
    const more = { ...lines([line(1)]), pageInfo: { hasNextPage: true, endCursor: null } };
    const lost = answers(answer([node("1", { lineItems: more })]));
    expect(await codeOf(lost.shopify.listOrders(shop, { since, after: null }))).toBe("BAD_ANSWER");
    const gone = answers(page, { data: { order: null } });
    expect(await codeOf(gone.shopify.listOrders(shop, { since, after: null }))).toBe("UNAVAILABLE");
  });

  describe("one order, read fresh (spec 0026 AC-4)", () => {
    it("is asked for by its id, with the lines of a whole page", async () => {
      const { shopify, sent } = answers({ data: { order: node("90071992547409931") } });
      const order = await shopify.getOrder(shop, "90071992547409931");
      expect(order).toMatchObject({
        id: "90071992547409931",
        updatedAt: new Date("2026-12-02T08:30:00Z"),
        lines: [{ id: "gid://shopify/LineItem/1" }],
      });
      expect(sent(0).variables).toEqual({
        id: "gid://shopify/Order/90071992547409931",
        lines: 250,
      });
    });

    it("is null when the store no longer returns it; another order is BAD_ANSWER", async () => {
      const gone = answers({ data: { order: null } });
      expect(await gone.shopify.getOrder(shop, "7")).toBeNull();
      const other = answers({ data: { order: node("8") } });
      expect(await codeOf(other.shopify.getOrder(shop, "7"))).toBe("BAD_ANSWER");
    });

    it("reads every line of a long order", async () => {
      const { shopify } = answers(
        { data: { order: node("7", { lineItems: lines([line(1)], "c1") }) } },
        { data: { order: { lineItems: lines([line(2)]) } } },
      );
      expect((await shopify.getOrder(shop, "7"))!.lines).toHaveLength(2);
    });
  });

  describe("changed orders (spec 0026 AC-10)", () => {
    const changed = (nodes: object[], endCursor: string | null = null) => ({
      data: { orders: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } },
    });

    it("asks by time of change, oldest first, by cursor, cancelled and closed ones too", async () => {
      const { shopify, sent } = answers(
        changed([node("9"), node("3", { closed: true, cancelledAt: "2026-12-02T08:30:00Z" })], "c"),
        changed([]),
      );
      const from = new Date("2026-12-02T08:30:00.700Z");
      const page = await shopify.listChangedOrders(shop, { since: from, after: null });
      expect(page.orders.map(({ id, cancelled }) => [id, cancelled])).toEqual([
        ["9", false],
        ["3", true],
      ]);
      expect(page.next).toBe("c");
      expect(sent(0).query).toContain("sortKey: UPDATED_AT");
      expect(sent(0).query).not.toContain("reverse");
      expect(sent(0).variables).toEqual({
        first: 50,
        lines: 6,
        // Shopify's times have whole seconds: a part of one would leave out a change in it.
        filter: "updated_at:>='2026-12-02T08:30:00.000Z'",
        after: null,
      });
      expect(await shopify.listChangedOrders(shop, { since: from, after: page.next })).toEqual({
        orders: [],
        next: null,
      });
      expect(sent(1).variables["after"]).toBe("c");
    });

    it.each([
      [
        "an order changed before the time",
        changed([node("1", { updatedAt: "2026-10-01T00:00:00Z" })]),
      ],
      [
        "a next page without its place",
        {
          data: {
            orders: { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [node("1")] },
          },
        },
      ],
      ["an empty page that is not the last", changed([], "c")],
    ])("%s is BAD_ANSWER", async (_, body) => {
      const { shopify } = answers(body);
      expect(await codeOf(shopify.listChangedOrders(shop, { since, after: null }))).toBe(
        "BAD_ANSWER",
      );
    });
  });

  describe("subscriptions (spec 0026 AC-11)", () => {
    const address = "https://wms.example.com/api/hooks/shopify";
    const all = [
      "ORDERS_CREATE",
      "ORDERS_UPDATED",
      "ORDERS_PAID",
      "ORDERS_EDITED",
      "ORDERS_CANCELLED",
      "APP_UNINSTALLED",
    ];
    const there = (nodes: object[]) => ({ data: { webhookSubscriptions: { nodes } } });
    const made = (userErrors: object[] = []) => ({
      data: {
        webhookSubscriptionCreate: {
          webhookSubscription: userErrors.length > 0 ? null : { id: "gid://shopify/W/1" },
          userErrors,
        },
      },
    });

    it("creates only those that do not point at our address", async () => {
      const { shopify, sent, fetch } = answers(
        there([
          ...all.slice(0, 4).map((topic) => ({ topic, uri: address })),
          { topic: "ORDERS_CANCELLED", uri: "https://old.example.com/api/hooks/shopify" },
        ]),
        made(),
        made(),
      );
      expect(await shopify.ensureSubscriptions(shop, address)).toBe(2);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect([1, 2].map((call) => sent(call).variables)).toEqual([
        { topic: "ORDERS_CANCELLED", subscription: { uri: address } },
        { topic: "APP_UNINSTALLED", subscription: { uri: address } },
      ]);
    });

    it("asks nothing more when all six are there, and a refused one is BAD_ANSWER", async () => {
      const full = answers(there(all.map((topic) => ({ topic, uri: address }))));
      expect(await full.shopify.ensureSubscriptions(shop, address)).toBe(0);
      expect(full.fetch).toHaveBeenCalledTimes(1);
      const refused = answers(there([]), made([{ message: "Address is not allowed" }]));
      expect(await codeOf(refused.shopify.ensureSubscriptions(shop, address))).toBe("BAD_ANSWER");
    });
  });

  it.each([
    [401, {}, "REFUSED"],
    [403, "<html>", "BLOCKED"],
    // An app without access to customer details: the address comes back empty, with this error.
    [
      200,
      {
        ...answer([node("1", { shippingAddress: null })]),
        errors: [{ extensions: { code: "ACCESS_DENIED" } }],
      },
      "ACCESS_MISSING",
    ],
    // The same, as Shopify's page on protected customer data shows it: a text and no code.
    [
      200,
      {
        ...answer([node("1", { shippingAddress: null })]),
        errors: [{ message: "This app is not approved to use the address1 field." }],
      },
      "ACCESS_MISSING",
    ],
    [200, { errors: [{ extensions: { code: "THROTTLED" } }] }, "UNAVAILABLE"],
    [200, { data: null }, "BAD_ANSWER"],
  ])("a %i answer %j is %s", async (status, body, code) => {
    const { shopify } = connector(status, body);
    expect(await codeOf(shopify.listOrders(shop, { since, after: null }))).toBe(code);
  });
});

describe("messages (spec 0026 AC-1, AC-3)", () => {
  const shopify = createShopifyConnector();
  const body = Buffer.from('{"id":1,"note":"Zo\u00eb"}', "utf8");
  const signature = createHmac("sha256", "secret-1").update(body).digest("base64");

  it("knows the signature of the raw body, and refuses every other", () => {
    expect(shopify.isSignedMessage(body, signature, "secret-1")).toBe(true);
    expect(shopify.isSignedMessage(body, signature, "secret-2")).toBe(false);
    expect(shopify.isSignedMessage(Buffer.from('{"id":2}'), signature, "secret-1")).toBe(false);
    for (const wrong of ["", "x", signature.toLowerCase(), `${signature} `]) {
      expect(shopify.isSignedMessage(body, wrong, "secret-1")).toBe(false);
    }
  });

  // The shapes of Shopify's payload samples; an id can be larger than a number holds.
  it.each([
    ["orders/create", '{"id":820982911946154508,"admin_graphql_api_id":"x"}', "820982911946154508"],
    ["orders/updated", '{"id":7,"customer":{"id":8}}', "7"],
    ["orders/paid", '{"id":7}', "7"],
    ["orders/cancelled", '{"id":7}', "7"],
    [
      "orders/edited",
      '{"order_edit":{"id":78912328793,"order_id":820982911946154508}}',
      "820982911946154508",
    ],
    ["orders/edited", '{"id":7}', null],
    ["orders/create", '{"id":1.5}', null],
    ["orders/create", '{"id":"1 or 1"}', null],
    ["orders/create", "not json", null],
    ["orders/create", "null", null],
  ])("%s %s is about order %s", (topic, text, orderId) => {
    expect(shopify.readMessage(topic, text)).toEqual({ kind: "order", orderId });
  });

  it("knows the end of our access and the shop it names, and says of any other topic only that", () => {
    const shop = '{"id":7,"domain":"shop.example","myshopify_domain":"made-up.myshopify.com"}';
    for (const [text, shopDomain] of [
      [shop, "made-up.myshopify.com"],
      // An order's message that was sent again under this topic.
      ['{"id":7,"name":"#1001"}', null],
      ['{"myshopify_domain":{}}', null],
      ["not json", null],
    ] as const) {
      expect(shopify.readMessage("app/uninstalled", text)).toEqual({
        kind: "uninstalled",
        shopDomain,
      });
    }
    for (const topic of ["products/update", "toString", ""]) {
      expect(shopify.readMessage(topic, '{"id":7}')).toEqual({ kind: "other" });
    }
  });
});

describe("variants (spec 0022 AC-12)", () => {
  const node = (id: string, over: object = {}) => ({
    legacyResourceId: id,
    displayName: "Tee - Blue",
    sku: " TEE-1 ",
    product: { legacyResourceId: "7" },
    media: { nodes: [{ image: { url: "https://cdn.example.com/a.png" } }] },
    ...over,
  });
  const answer = (nodes: object[], hasNextPage = false) => ({
    data: {
      shop: { id: "gid://shopify/Shop/1" },
      productVariants: { pageInfo: { hasNextPage }, nodes },
    },
  });
  const shop = { shopDomain, accessToken: "a-1" };

  it("reads a page after the last id, with the token in its header", async () => {
    const { shopify, fetch } = connector(
      200,
      answer(
        [
          node("90071992547409931"),
          node("90071992547409932", { sku: null, media: { nodes: [{}] } }),
          node("90071992547409933", {
            sku: "",
            media: { nodes: [{ image: { url: "javascript:alert(1)" } }] },
          }),
        ],
        true,
      ),
    );
    const page = await shopify.listVariants(shop, "90071992547409930");
    expect(page.shopId).toBe("gid://shopify/Shop/1");
    expect(page.next).toBe("90071992547409933");
    expect(page.variants).toEqual([
      {
        productId: "7",
        variantId: "90071992547409931",
        sku: "TEE-1",
        title: "Tee - Blue",
        imageUrl: "https://cdn.example.com/a.png",
      },
      expect.objectContaining({ sku: null, imageUrl: null }),
      expect.objectContaining({ sku: null, imageUrl: null }),
    ]);
    const [url, init] = fetch.mock.calls[0]!;
    expect((url as URL).href).toBe(`https://${shopDomain}/admin/api/2026-10/graphql.json`);
    expect(init!.headers).toMatchObject({ "X-Shopify-Access-Token": "a-1" });
    const sent = JSON.parse(init!.body as string) as { variables: object };
    expect(sent.variables).toEqual({ first: 50, filter: "id:>=90071992547409931" });
  });

  it("starts without a filter and ends without a next place", async () => {
    const { shopify, fetch } = connector(200, answer([node("5")]));
    expect((await shopify.listVariants(shop, null)).next).toBeNull();
    const sent = JSON.parse(fetch.mock.calls[0]![1]!.body as string) as { variables: object };
    expect(sent.variables).toEqual({ first: 50, filter: null });
  });

  it.each([
    [401, { errors: "[API] Invalid API key or access token" }, "REFUSED"],
    [200, { errors: [{ extensions: { code: "ACCESS_DENIED" } }] }, "ACCESS_MISSING"],
    [200, { errors: [{ extensions: { code: "THROTTLED" } }] }, "UNAVAILABLE"],
    [200, { errors: [{ message: "x" }], ...answer([]) }, "BAD_ANSWER"],
    [200, { data: null }, "BAD_ANSWER"],
  ])("a %i answer %j is %s", async (status, body, code) => {
    const { shopify } = connector(status, body);
    expect(await codeOf(shopify.listVariants(shop, null))).toBe(code);
  });
});
