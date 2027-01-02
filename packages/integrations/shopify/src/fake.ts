import { readMessage, TOPICS } from "./messages";
import {
  type ChannelConnector,
  ConnectorError,
  type ConnectorErrorCode,
  type ShopAccess,
  type StoreOrder,
  type StoreVariant,
  type TokenPair,
} from "./port";
import { isSignedBody, isSignedQuery, signBody, signQuery } from "./signature";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** One made up store: what it answers, and the calls it got. */
export interface FakeShop {
  appClientId: string;
  appSecret: string;
  scopes: string[];
  variants: StoreVariant[];
  orders: StoreOrder[];
  /** What it tells, and whom. */
  subscriptions: { topic: string; uri: string }[];
  /** Codes of the approval page that were not used yet. */
  codes: Set<string>;
  /** The access tokens it accepts, and the refresh token that is good now. */
  accessTokens: Set<string>;
  refreshToken: string | null;
  /** The next call fails with this, once. */
  failNext: ConnectorErrorCode | null;
  accessTokenMs: number;
  refreshTokenMs: number;
  calls: Record<
    "exchange" | "renew" | "variants" | "orders" | "order" | "changed" | "subscriptions",
    number
  >;
}

/** The connector for tests: stores in memory, with the rules of Shopify's own token flow. */
export class FakeShopify implements ChannelConnector {
  readonly apiVersion = "fake";
  readonly requiredScopes = ["read_orders", "read_products"];
  readonly shops = new Map<string, FakeShop>();
  /** Variants or orders on one page. */
  pageSize = 50;
  #made = 0;

  addShop(shopDomain: string, over: Partial<FakeShop> = {}): FakeShop {
    const shop: FakeShop = {
      appClientId: "app-id",
      appSecret: "app-secret",
      scopes: [...this.requiredScopes],
      variants: [],
      orders: [],
      subscriptions: [],
      codes: new Set(),
      accessTokens: new Set(),
      refreshToken: null,
      failNext: null,
      accessTokenMs: HOUR,
      refreshTokenMs: 90 * DAY,
      calls: {
        exchange: 0,
        renew: 0,
        variants: 0,
        orders: 0,
        order: 0,
        changed: 0,
        subscriptions: 0,
      },
      ...over,
    };
    this.shops.set(shopDomain, shop);
    return shop;
  }

  /** The query with which the owner's approval returns to us. */
  approve(authorizeUrl: string): Record<string, string> {
    const url = new URL(authorizeUrl);
    const shop = this.#shop(url.hostname);
    const code = `code-${++this.#made}`;
    shop.codes.add(code);
    const query = {
      code,
      shop: url.hostname,
      state: url.searchParams.get("state") ?? "",
      timestamp: String(Math.floor(Date.now() / 1000)),
    };
    return { ...query, hmac: signQuery(query, shop.appSecret) };
  }

  authorizeUrl(input: Parameters<ChannelConnector["authorizeUrl"]>[0]): string {
    const query = new URLSearchParams({
      client_id: input.appClientId,
      scope: this.requiredScopes.join(","),
      redirect_uri: input.redirectUri,
      state: input.state,
    });
    return `https://${input.shopDomain}/admin/oauth/authorize?${query.toString()}`;
  }

  isSignedReturn = isSignedQuery;

  exchangeCode(input: Parameters<ChannelConnector["exchangeCode"]>[0]): Promise<TokenPair> {
    return this.#answer(input.shopDomain, "exchange", (shop) => {
      if (input.appSecret !== shop.appSecret || !shop.codes.delete(input.code)) {
        throw new ConnectorError("REFUSED");
      }
      return this.#pair(shop);
    });
  }

  renewTokens(input: Parameters<ChannelConnector["renewTokens"]>[0]): Promise<TokenPair> {
    return this.#answer(input.shopDomain, "renew", (shop) => {
      if (input.appSecret !== shop.appSecret || input.refreshToken !== shop.refreshToken) {
        throw new ConnectorError("REFUSED");
      }
      return this.#pair(shop);
    });
  }

  listVariants(
    { shopDomain, accessToken }: Parameters<ChannelConnector["listVariants"]>[0],
    after: string | null,
  ) {
    return this.#answer(shopDomain, "variants", (shop) => {
      if (!shop.accessTokens.has(accessToken)) throw new ConnectorError("REFUSED");
      const rest = shop.variants
        .filter(({ variantId }) => after === null || BigInt(variantId) > BigInt(after))
        .sort((a, b) => (BigInt(a.variantId) < BigInt(b.variantId) ? -1 : 1));
      const variants = rest.slice(0, this.pageSize);
      return {
        shopId: `fake:${shopDomain}`,
        variants,
        next: rest.length > variants.length ? variants.at(-1)!.variantId : null,
      };
    });
  }

  listOrders(
    { shopDomain, accessToken }: Parameters<ChannelConnector["listOrders"]>[0],
    { since, after }: Parameters<ChannelConnector["listOrders"]>[1],
  ) {
    return this.#answer(shopDomain, "orders", (shop) => {
      if (!shop.accessTokens.has(accessToken)) throw new ConnectorError("REFUSED");
      const rest = shop.orders
        .filter(({ id, placedAt }) => placedAt >= since && BigInt(id) > BigInt(after ?? 0))
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
      const orders = rest.slice(0, this.pageSize);
      return { orders, next: rest.length > orders.length ? orders.at(-1)!.id : null };
    });
  }

  getOrder({ shopDomain, accessToken }: ShopAccess, orderId: string) {
    return this.#answer(shopDomain, "order", (shop) => {
      if (!shop.accessTokens.has(accessToken)) throw new ConnectorError("REFUSED");
      return shop.orders.find(({ id }) => id === orderId) ?? null;
    });
  }

  listChangedOrders(
    { shopDomain, accessToken }: ShopAccess,
    { since, after }: Parameters<ChannelConnector["listChangedOrders"]>[1],
  ) {
    return this.#answer(shopDomain, "changed", (shop) => {
      if (!shop.accessTokens.has(accessToken)) throw new ConnectorError("REFUSED");
      const found = shop.orders
        .filter(({ updatedAt }) => updatedAt >= since)
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
      const start = after === null ? 0 : Number(after);
      const end = start + this.pageSize;
      return { orders: found.slice(start, end), next: end < found.length ? String(end) : null };
    });
  }

  ensureSubscriptions({ shopDomain, accessToken }: ShopAccess, address: string) {
    return this.#answer(shopDomain, "subscriptions", (shop) => {
      if (!shop.accessTokens.has(accessToken)) throw new ConnectorError("REFUSED");
      const missing = Object.values(TOPICS).filter(
        (topic) => !shop.subscriptions.some((s) => s.topic === topic && s.uri === address),
      );
      shop.subscriptions.push(...missing.map((topic) => ({ topic, uri: address })));
      return missing.length;
    });
  }

  isSignedMessage = isSignedBody;
  readMessage = readMessage;

  /** The signature of a message as this store sends it. */
  sign = (shopDomain: string, body: string): string =>
    signBody(Buffer.from(body), this.#shop(shopDomain).appSecret);

  #shop(shopDomain: string): FakeShop {
    const shop = this.shops.get(shopDomain);
    if (!shop) throw new Error("no such made up store");
    return shop;
  }

  #pair(shop: FakeShop): TokenPair {
    const n = ++this.#made;
    const accessToken = `access-token-${n}`;
    shop.accessTokens.add(accessToken);
    shop.refreshToken = `refresh-token-${n}`;
    return {
      accessToken,
      accessTokenExpiresAt: new Date(Date.now() + shop.accessTokenMs),
      refreshToken: shop.refreshToken,
      refreshTokenExpiresAt: new Date(Date.now() + shop.refreshTokenMs),
      scopes: [...shop.scopes],
    };
  }

  async #answer<T>(
    shopDomain: string,
    call: keyof FakeShop["calls"],
    make: (shop: FakeShop) => T,
  ): Promise<T> {
    // Never at once, so two callers can overlap.
    await new Promise((done) => setTimeout(done, 20));
    const shop = this.#shop(shopDomain);
    shop.calls[call]++;
    const { failNext } = shop;
    shop.failNext = null;
    if (failNext) throw new ConnectorError(failNext);
    return make(shop);
  }
}
