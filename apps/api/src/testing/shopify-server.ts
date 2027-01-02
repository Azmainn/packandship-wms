import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { runQuery } from "./shopify-graphql";

// A made up Shopify that answers over real HTTP on this machine, for the rehearsal of the check on
// a real store (spec 0022 PR 2). The real connector talks to it through `fetch` below, which sends
// a call for a made up shop to this server and refuses any other host: no call leaves the machine.
//
// Every shape comes from Shopify's documentation, version 2026-10, read on 30 Dec 2026. Where the
// documentation is silent the comment says "our reading".

/** The endpoint of https://shopify.dev/docs/api/admin-graphql/2026-10 */
const GRAPHQL_PATH = "/admin/api/2026-10/graphql.json";
const HOUR_S = 3_600;
const REFRESH_S = 7_776_000;

/** https://shopify.dev/docs/api/admin-graphql/2026-10/objects/MailingAddress */
export interface ShopifyAddress {
  name: string | null;
  company: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  province: string | null;
  provinceCode: string | null;
  zip: string | null;
  /** `CountryCode` has no PR, GU or VI, so Puerto Rico is a province of US (`enums/CountryCode`). */
  countryCodeV2: string | null;
  phone: string | null;
}

/** https://shopify.dev/docs/api/admin-graphql/2026-10/objects/LineItem */
export interface ShopifyLine {
  id: string;
  name: string;
  sku: string | null;
  requiresShipping: boolean;
  /** "The number of units ordered, including refunded and removed units." */
  quantity: number;
  /** "The number of units ordered, excluding refunded and removed units." */
  currentQuantity: number;
  /** "The number of units not yet fulfilled." Whether refunded ones count is not said. */
  unfulfilledQuantity: number;
  /** "The total number of units that can't be fulfilled, such as refunded units or a tip." */
  nonFulfillableQuantity: number;
  variant: { id: string; legacyResourceId: string } | null;
}

/** https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order */
export interface ShopifyOrder {
  /** `UnsignedInt64`: "encoded as a string of base-10 digits" (`scalars/UnsignedInt64`). */
  legacyResourceId: string;
  name: string;
  createdAt: string;
  /** "The date and time when the order was last modified." */
  updatedAt: string;
  closed: boolean;
  cancelledAt: string | null;
  displayFinancialStatus: string | null;
  displayFulfillmentStatus: string;
  note: string | null;
  tags: string[];
  shippingLine: { title: string } | null;
  shippingAddress: ShopifyAddress | null;
  lines: ShopifyLine[];
}

/** https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ProductVariant */
export interface ShopifyVariant {
  legacyResourceId: string;
  displayName: string;
  sku: string | null;
  productId: string;
  imageUrl: string | null;
}

/** https://shopify.dev/docs/api/admin-graphql/2026-10/objects/WebhookSubscription */
interface ShopifySubscription {
  topic: string;
  uri: string;
}

/** One GraphQL call as it arrived. */
interface GraphqlCall {
  operation: string;
  variables: Record<string, unknown>;
  outcome: "answered" | "throttled" | "unauthorized" | "refused";
}

export interface RehearsalShop {
  readonly domain: string;
  readonly clientId: string;
  readonly clientSecret: string;
  orders: ShopifyOrder[];
  variants: ShopifyVariant[];
  /** Whom the store tells what. */
  readonly subscriptions: ShopifySubscription[];
  readonly graphql: GraphqlCall[];
  /** The grants of the token endpoint that were given, in turn. */
  readonly grants: ("code" | "refresh")[];
  /** Every token and code it ever gave out: none may show up in a log. */
  readonly secrets: string[];
  /** The next call of this operation is throttled once: with the cost in the answer, or without. */
  throttleNext: { operation: string; cost: boolean } | null;
  /** Runs before a call is answered, so a test can do something in the middle of a run. */
  beforeAnswer: ((call: GraphqlCall) => Promise<void>) | null;
  /** "An expired access token also returns this status" (401, `usage/response-codes`). */
  expireAccessTokens(): void;
  /** What the browser brings back after the owner approved the app. */
  approve(authorizeUrl: string): Record<string, string>;
  /**
   * What the store sends about a change, and the same again for a retry. The headers:
   * https://shopify.dev/docs/apps/build/webhooks/delivery-structure; the signature, the base64 of an
   * HMAC SHA256 of the raw body with the app's client secret: .../webhooks/verify-deliveries
   */
  message(topic: string, payload: object): { headers: Record<string, string>; body: string };
}

interface ShopState extends RehearsalShop {
  codes: Map<string, string>;
  accessTokens: Set<string>;
  refreshToken: string | null;
}

const subscribeArgs = z.strictObject({
  topic: z.enum([
    "ORDERS_CREATE",
    "ORDERS_UPDATED",
    "ORDERS_PAID",
    "ORDERS_EDITED",
    "ORDERS_CANCELLED",
    "APP_UNINSTALLED",
  ]),
  webhookSubscription: z.strictObject({ uri: z.url({ protocol: /^https$/ }) }),
});

const graphqlBody = z.strictObject({
  query: z.string(),
  variables: z.record(z.string(), z.unknown()).default({}),
});

/**
 * `extensions.cost` (https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits): the shape
 * and a Standard plan's bucket. The cost itself is made up: only a real store tells it.
 */
const costOf = (requested: number, available: number, actual: number | null) => ({
  cost: {
    requestedQueryCost: requested,
    actualQueryCost: actual,
    throttleStatus: { maximumAvailable: 2000, currentlyAvailable: available, restoreRate: 100 },
  },
});

/**
 * Too few points. `{"errors":[{"message":"Throttled","extensions":{"code":"THROTTLED"}}]}` with status
 * 200 is the documented form (https://shopify.dev/docs/api/usage/response-codes). That page shows
 * no cost beside it, so both forms are played.
 */
const throttled = (cost: boolean) => ({
  errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
  // 100 points short at 100 a second: one second.
  ...(cost && { extensions: costOf(750, 650, null) }),
});

/**
 * The search filter (https://shopify.dev/docs/api/usage/search-syntax): terms side by side are
 * joined by AND, a date is a quoted string, and "If you specify an invalid field, then the query is
 * ignored and all results are returned", with a warning in `extensions`.
 */
function matcher(
  filter: string,
  terms: Record<string, (op: string, value: string) => Test | null>,
) {
  const tests: Test[] = [];
  for (const term of filter.split(/\s+/).filter(Boolean)) {
    const [, field = "", op = "", value = ""] = /^(\w+):(>=|<=|>|<|)(.+)$/.exec(term) ?? [];
    const test = terms[field]?.(op, value);
    if (!test) return { matches: () => true, warning: field || term };
    tests.push(test);
  }
  return { matches: (row: Row) => tests.every((test) => test(row)), warning: null };
}
interface Row {
  id: bigint;
  createdAt?: number;
  updatedAt?: number;
  closed?: boolean;
  cancelled?: boolean;
}
type Test = (row: Row) => boolean;

const compare = (op: string, a: bigint | number, b: bigint | number): boolean =>
  op === ">=" ? a >= b : op === "<=" ? a <= b : op === ">" ? a > b : op === "<" ? a < b : a === b;

const byId = (op: string, value: string): Test | null =>
  /^\d+$/.test(value) ? (row) => compare(op, row.id, BigInt(value)) : null;
const byTime =
  (field: "createdAt" | "updatedAt") =>
  (op: string, value: string): Test | null => {
    const at = Date.parse(/^'(.+)'$/.exec(value)?.[1] ?? "");
    return Number.isNaN(at) ? null : (row) => compare(op, row[field]!, at);
  };
/** The filters `status`, `created_at`, `updated_at` and `id` of https://shopify.dev/docs/api/admin-graphql/2026-10/queries/orders */
const orderTerms = {
  id: byId,
  created_at: byTime("createdAt"),
  updated_at: byTime("updatedAt"),
  status: (op: string, value: string): Test | null =>
    op !== ""
      ? null
      : ((
          {
            // Our reading: an open order is neither archived nor cancelled.
            open: (row) => !row.closed && !row.cancelled,
            closed: (row) => row.closed!,
            cancelled: (row) => row.cancelled!,
            not_closed: (row) => !row.closed,
          } satisfies Record<string, Test> as Record<string, Test>
        )[value] ?? null),
};

/**
 * A page of a connection (https://shopify.dev/docs/api/usage/pagination-graphql): at most 250, and
 * a cursor that says nothing about what it holds.
 */
function connection<T>(all: readonly T[], args: Record<string, unknown>) {
  const { first, after } = z
    .object({ first: z.number().int().min(1).max(250), after: z.string().nullish() })
    .parse(args);
  const start = after ? Number(Buffer.from(after, "base64url").toString().slice(1)) + 1 : 0;
  const nodes = all.slice(start, start + first);
  const cursor = (i: number) => Buffer.from(`c${i}`).toString("base64url");
  return {
    nodes,
    pageInfo: {
      hasNextPage: start + nodes.length < all.length,
      hasPreviousPage: start > 0,
      startCursor: nodes.length > 0 ? cursor(start) : null,
      endCursor: nodes.length > 0 ? cursor(start + nodes.length - 1) : null,
    },
  };
}

const gid = (kind: string, id: string) => `gid://shopify/${kind}/${id}`;
const orderNode = ({ lines, ...order }: ShopifyOrder) => ({
  __typename: "Order",
  id: gid("Order", order.legacyResourceId),
  ...order,
  lineItems: (args: Record<string, unknown>) => connection(lines, args),
});
const ascending = <T extends { legacyResourceId: string }>(rows: readonly T[]) =>
  [...rows].sort((a, b) => (BigInt(a.legacyResourceId) < BigInt(b.legacyResourceId) ? -1 : 1));

/** The root of `QueryRoot`, as far as the connector may ask it. */
function rootOf(shop: ShopState, warnings: string[]) {
  const search = (filter: unknown, terms: Parameters<typeof matcher>[1]) => {
    const { matches, warning } = matcher(typeof filter === "string" ? filter : "", terms);
    if (warning !== null) warnings.push(warning);
    return matches;
  };
  /** The default sort is another one: a query that forgets `ID` is not answered. */
  const sortedById = (args: Record<string, unknown>) => z.literal("ID").parse(args.sortKey);
  return {
    __typename: "QueryRoot",
    shop: { __typename: "Shop", id: gid("Shop", "7001") },
    // https://shopify.dev/docs/api/admin-graphql/2026-10/queries/orders
    orders: (args: Record<string, unknown>) => {
      // The default is `PROCESSED_AT`.
      const sortKey = z.enum(["ID", "UPDATED_AT"]).parse(args.sortKey);
      const matches = search(args.query, orderTerms);
      // The sort keeps the order of the ids among equals (our reading).
      const sorted = ascending(shop.orders).sort((a, b) =>
        sortKey === "ID" ? 0 : Date.parse(a.updatedAt) - Date.parse(b.updatedAt),
      );
      // No status asked for: every order (our reading; the page does not name a default).
      const rows = sorted.filter((order) =>
        matches({
          id: BigInt(order.legacyResourceId),
          createdAt: Date.parse(order.createdAt),
          updatedAt: Date.parse(order.updatedAt),
          closed: order.closed,
          cancelled: order.cancelledAt !== null,
        }),
      );
      return connection(rows.map(orderNode), args);
    },
    // https://shopify.dev/docs/api/admin-graphql/2026-10/queries/order
    order: ({ id }: Record<string, unknown>) => {
      const order = shop.orders.find((o) => gid("Order", o.legacyResourceId) === id);
      return order ? orderNode(order) : null;
    },
    // https://shopify.dev/docs/api/admin-graphql/2026-10/queries/productVariants
    productVariants: (args: Record<string, unknown>) => {
      sortedById(args);
      const matches = search(args.query, { id: byId });
      const rows = ascending(shop.variants).filter((v) =>
        matches({ id: BigInt(v.legacyResourceId) }),
      );
      return connection(
        rows.map((v) => ({
          __typename: "ProductVariant",
          id: gid("ProductVariant", v.legacyResourceId),
          legacyResourceId: v.legacyResourceId,
          displayName: v.displayName,
          sku: v.sku,
          product: { legacyResourceId: v.productId, id: gid("Product", v.productId) },
          media: (mediaArgs: Record<string, unknown>) =>
            connection(
              v.imageUrl === null ? [] : [{ __typename: "MediaImage", image: { url: v.imageUrl } }],
              mediaArgs,
            ),
        })),
        args,
      );
    },
    // https://shopify.dev/docs/api/admin-graphql/2026-10/queries/webhookSubscriptions: this app's own.
    webhookSubscriptions: (args: Record<string, unknown>) =>
      connection(
        shop.subscriptions.map((one) => ({ __typename: "WebhookSubscription", ...one })),
        args,
      ),
    // https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/webhookSubscriptionCreate
    webhookSubscriptionCreate: (args: Record<string, unknown>) => {
      const { topic, webhookSubscription } = subscribeArgs.parse(args);
      const uri = webhookSubscription.uri;
      const taken = shop.subscriptions.some((one) => one.topic === topic && one.uri === uri);
      if (!taken) shop.subscriptions.push({ topic, uri });
      return {
        webhookSubscription: taken
          ? null
          : { id: gid("WebhookSubscription", String(shop.subscriptions.length)), topic, uri },
        // The text of a second one is our reading.
        userErrors: taken ? [{ field: null, message: "already there" }] : [],
      };
    },
  };
}

type Answer = { status: number; body: unknown };

export class ShopifyServer {
  readonly #shops = new Map<string, ShopState>();
  readonly #server = createServer((req, res) => {
    this.#answer(req).then(
      ({ status, body }) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      },
      // A fault of this file: the connector then says `UNAVAILABLE`, and the test reads `faults`.
      (error: unknown) => {
        this.faults.push(error);
        res.writeHead(500).end();
      },
    );
  });
  /** What went wrong in the made up server itself. */
  readonly faults: unknown[] = [];

  async start(): Promise<void> {
    await new Promise<void>((done) => this.#server.listen(0, "127.0.0.1", done));
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((done) => this.#server.close(done));
  }

  addShop(domain: string, seed: Pick<RehearsalShop, "orders" | "variants">): RehearsalShop {
    const shop: ShopState = {
      domain,
      clientId: randomBytes(16).toString("hex"),
      clientSecret: `made-up-secret-${randomBytes(16).toString("hex")}`,
      ...seed,
      subscriptions: [],
      graphql: [],
      grants: [],
      secrets: [],
      throttleNext: null,
      beforeAnswer: null,
      codes: new Map(),
      accessTokens: new Set(),
      refreshToken: null,
      expireAccessTokens: () => shop.accessTokens.clear(),
      approve: (authorizeUrl) => approve(shop, authorizeUrl),
      message: (topic, payload) => {
        const body = JSON.stringify(payload);
        return {
          body,
          headers: {
            "content-type": "application/json",
            "x-shopify-topic": topic,
            "x-shopify-shop-domain": shop.domain,
            "x-shopify-hmac-sha256": createHmac("sha256", shop.clientSecret)
              .update(body)
              .digest("base64"),
            "x-shopify-webhook-id": randomUUID(),
            "x-shopify-event-id": randomUUID(),
            "x-shopify-triggered-at": new Date().toISOString(),
            "x-shopify-api-version": "2026-10",
          },
        };
      },
    };
    shop.secrets.push(shop.clientSecret);
    this.#shops.set(domain, shop);
    return shop;
  }

  shops(): RehearsalShop[] {
    return [...this.#shops.values()];
  }

  /**
   * For the connector's `fetch` option: the same call, over HTTP, to this server. The shop's name
   * travels in a header, because `fetch` sets `Host` itself.
   */
  readonly fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.protocol !== "https:" || !this.#shops.has(url.hostname)) {
      const refused = new Error(`the rehearsal refused a call to ${url.hostname}`);
      this.faults.push(refused);
      return Promise.reject(refused);
    }
    const { port } = this.#server.address() as AddressInfo;
    const headers = new Headers(init?.headers);
    headers.set("x-rehearsal-shop", url.hostname);
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { ...init, headers });
  };

  async #answer(req: IncomingMessage): Promise<Answer> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const shop = this.#shops.get(String(req.headers["x-rehearsal-shop"]));
    if (!shop || req.method !== "POST") return { status: 404, body: { errors: "Not Found" } };
    if (req.url === "/admin/oauth/access_token") {
      if (!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) {
        return { status: 400, body: { error: "invalid_request" } };
      }
      return tokens(shop, Object.fromEntries(new URLSearchParams(body)));
    }
    if (req.url === GRAPHQL_PATH) {
      const { query, variables } = graphqlBody.parse(JSON.parse(body));
      return graphql(shop, req.headers["x-shopify-access-token"], query, variables);
    }
    return { status: 404, body: { errors: "Not Found" } };
  }
}

/**
 * The return to the app: `code`, `hmac`, `shop`, `state`, `timestamp`; "Remove the `hmac` parameter
 * from the query string, sort the remaining parameters alphabetically, and compute an HMAC-SHA256
 * hash using your client secret" (.../access-tokens/authorization-code-grant).
 */
function approve(shop: ShopState, authorizeUrl: string): Record<string, string> {
  const url = new URL(authorizeUrl);
  const asked = Object.fromEntries(url.searchParams);
  if (url.hostname !== shop.domain || asked.client_id !== shop.clientId) {
    throw new Error("the approval page of another shop or app");
  }
  const code = randomBytes(16).toString("hex");
  shop.codes.set(code, asked.scope ?? "");
  shop.secrets.push(code);
  const query = {
    code,
    shop: shop.domain,
    state: asked.state ?? "",
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  // Already in the order of the names.
  const message = new URLSearchParams(query).toString();
  return { ...query, hmac: createHmac("sha256", shop.clientSecret).update(message).digest("hex") };
}

/**
 * `POST /admin/oauth/access_token`. The exchange of a code with `expiring=1`, and the fields of the
 * answer: .../access-tokens/authorization-code-grant. The renewal, and 401 `invalid_grant` for a
 * token that is not good: .../authentication-authorization/implement-token-exchange. The lifetimes:
 * .../access-tokens/offline-access-tokens. A refused code is 400 (our reading).
 */
function tokens(shop: ShopState, form: Record<string, string>): Answer {
  const known = form.client_id === shop.clientId && form.client_secret === shop.clientSecret;
  let scope = "read_orders,read_products";
  if (form.grant_type === "refresh_token") {
    if (!known || shop.refreshToken === null || form.refresh_token !== shop.refreshToken) {
      return { status: 401, body: { error: "invalid_grant" } };
    }
    shop.grants.push("refresh");
  } else {
    const granted = shop.codes.get(form.code ?? "");
    if (!known || granted === undefined || form.expiring !== "1") {
      return { status: 400, body: { error: "invalid_request" } };
    }
    shop.codes.delete(form.code!);
    scope = granted;
    shop.grants.push("code");
  }
  const made = () => `made-up-token-${randomBytes(16).toString("hex")}`;
  const [access, refresh] = [made(), made()];
  shop.accessTokens.add(access);
  shop.refreshToken = refresh;
  shop.secrets.push(access, refresh);
  return {
    status: 200,
    body: {
      access_token: access,
      scope,
      expires_in: HOUR_S,
      refresh_token: refresh,
      refresh_token_expires_in: REFRESH_S,
    },
  };
}

async function graphql(
  shop: ShopState,
  token: unknown,
  text: string,
  variables: Record<string, unknown>,
): Promise<Answer> {
  const operation = /^\s*(?:query|mutation)\s+(\w+)/.exec(text)?.[1] ?? "";
  const call: GraphqlCall = { operation, variables, outcome: "answered" };
  shop.graphql.push(call);
  if (typeof token !== "string" || !shop.accessTokens.has(token)) {
    call.outcome = "unauthorized";
    return { status: 401, body: { errors: "Invalid API key or access token" } };
  }
  if (shop.throttleNext?.operation === operation) {
    const { cost } = shop.throttleNext;
    shop.throttleNext = null;
    call.outcome = "throttled";
    return { status: 200, body: throttled(cost) };
  }
  await shop.beforeAnswer?.(call);
  const warnings: string[] = [];
  const { data, errors } = runQuery(text, variables, rootOf(shop, warnings));
  if (errors.length > 0) {
    call.outcome = "refused";
    return { status: 200, body: { errors } };
  }
  return {
    status: 200,
    body: {
      data,
      extensions: {
        ...costOf(750, 1954, 46),
        ...(warnings.length > 0 && {
          search: warnings.map((field) => ({
            warnings: [{ field, message: "Invalid search field for this query." }],
          })),
        }),
      },
    },
  };
}
