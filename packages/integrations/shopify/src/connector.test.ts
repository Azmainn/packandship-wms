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
