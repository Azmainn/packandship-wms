import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import { readMessage, TOPICS } from "./messages";
import {
  type ChannelConnector,
  ConnectorError,
  type ConnectorErrorCode,
  type OrderPage,
  type ShopAccess,
  type StoreOrder,
  type TokenPair,
  type VariantPage,
} from "./port";
import { isSignedBody, isSignedQuery } from "./signature";

/** The one place that names the version of the Admin API. */
const API_VERSION = "2026-10";
const SCOPES = ["read_orders", "read_products"] as const;
/**
 * What an answer other than 200 means. Only 401 says that a token is not accepted, and may cost
 * a client its connection. 403 is a rule in the way, like an app's list of allowed IP addresses.
 * 400 and 404 are a call that Shopify does not understand; anything else may pass.
 */
const FAILURES: Readonly<Record<number, ConnectorErrorCode>> = {
  400: "BAD_ANSWER",
  401: "REFUSED",
  403: "BLOCKED",
  404: "BAD_ANSWER",
};
/** A call that takes longer has no answer. */
const TIMEOUT_MS = 10_000;
/** Shopify plans a query's cost ahead, at most 1,000 points: 50 variants stay far below it. */
const VARIANTS_PER_PAGE = 50;
/** The page of spec 0022 AC-15. */
const ORDERS_PER_PAGE = 50;
/**
 * The lines asked for with each order of a page. An order with more lines is asked for by itself.
 * What a page costs has not been measured: counted at one point per object it is about 750 of the
 * 1,000 points a query may plan, and Shopify's own examples are cheaper. The answer of a real
 * store tells it, in `extensions.cost.requestedQueryCost`.
 */
const LINES_WITH_ORDER = 6;
/** The most that Shopify answers at once. */
const LINES_PER_PAGE = 250;
const SUBSCRIPTIONS_PER_PAGE = 250;
/** The longest wait for points when a store says that we ask too much, and the shortest. */
const POINTS_WAIT_MS = { min: 1_000, max: 20_000 };

/** The only hosts a key or token is ever sent to. */
const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

function shopUrl(shopDomain: string, path: string): URL {
  if (!SHOP_DOMAIN.test(shopDomain)) throw new Error("not the domain of a Shopify store");
  return new URL(path, `https://${shopDomain}`);
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  scope: z.string(),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1),
  refresh_token_expires_in: z.number().positive(),
});

const gqlErrors = z.array(
  z.object({
    message: z.string().optional(),
    extensions: z.object({ code: z.string().optional() }).optional(),
  }),
);
/**
 * A field of customer data the app has no approval for comes back empty, with an error that
 * Shopify documents by its text and without a code ("This app is not approved to use the ... field").
 */
const notApproved = /\bnot approved to (use|access)\b/i;

/** What Shopify says about a query's points, also when it was too expensive for now. */
const costSchema = z.object({
  cost: z.object({
    requestedQueryCost: z.number(),
    throttleStatus: z.object({
      currentlyAvailable: z.number(),
      restoreRate: z.number().positive(),
    }),
  }),
});
/** How long until the store has the points for the same query; null when it does not say. */
function pointsWaitMs(extensions: unknown): number | null {
  const read = costSchema.safeParse(extensions);
  if (!read.success) return null;
  const { requestedQueryCost, throttleStatus } = read.data.cost;
  const missing = requestedQueryCost - throttleStatus.currentlyAvailable;
  const ms = Math.ceil((missing / throttleStatus.restoreRate) * 1000);
  return Math.min(Math.max(ms, POINTS_WAIT_MS.min), POINTS_WAIT_MS.max);
}

const variantsSchema = z.object({
  shop: z.object({ id: z.string() }),
  productVariants: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean() }),
    nodes: z.array(
      z.object({
        legacyResourceId: z.string().regex(/^\d+$/),
        displayName: z.string(),
        sku: z.string().nullable(),
        product: z.object({ legacyResourceId: z.string().regex(/^\d+$/) }),
        media: z.object({
          nodes: z.array(z.object({ image: z.object({ url: z.string() }).nullish() })),
        }),
      }),
    ),
  }),
});

// By id and not by cursor, because Shopify ends a cursor after 25,000 rows. `image` on a variant
// is deprecated; its first medium is the picture, and only an image has a link to one.
const VARIANTS_QUERY = `query Variants($first: Int!, $filter: String) {
  shop { id }
  productVariants(first: $first, sortKey: ID, query: $filter) {
    pageInfo { hasNextPage }
    nodes {
      legacyResourceId
      displayName
      sku
      product { legacyResourceId }
      media(first: 1) { nodes { ... on MediaImage { image { url } } } }
    }
  }
}`;

const linesSchema = z.object({
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  nodes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      sku: z.string().nullable(),
      requiresShipping: z.boolean(),
      unfulfilledQuantity: z.number().int(),
      currentQuantity: z.number().int(),
      nonFulfillableQuantity: z.number().int(),
      variant: z.object({ legacyResourceId: z.string().regex(/^\d+$/) }).nullable(),
    }),
  ),
});
/**
 * The units of a line that are still to ship. Shopify does not say whether the unfulfilled ones
 * leave out what was refunded or taken off the order; the current ones do. So never more than
 * those. `nonFulfillableQuantity` decides nothing until a real store shows what the numbers are.
 */
const unitsToShip = (line: { unfulfilledQuantity: number; currentQuantity: number }) =>
  Math.min(line.unfulfilledQuantity, line.currentQuantity);
const LINE_FIELDS = `pageInfo { hasNextPage endCursor }
      nodes {
        id
        name
        sku
        requiresShipping
        unfulfilledQuantity
        currentQuantity
        nonFulfillableQuantity
        variant { legacyResourceId }
      }`;

const orderNode = z.object({
  id: z.string(),
  legacyResourceId: z.string().regex(/^\d+$/),
  name: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  closed: z.boolean(),
  cancelledAt: z.string().nullable(),
  displayFinancialStatus: z.string().nullable(),
  displayFulfillmentStatus: z.string(),
  note: z.string().nullable(),
  tags: z.array(z.string()),
  shippingLine: z.object({ title: z.string() }).nullable(),
  shippingAddress: z
    .object({
      name: z.string().nullable(),
      company: z.string().nullable(),
      address1: z.string().nullable(),
      address2: z.string().nullable(),
      city: z.string().nullable(),
      provinceCode: z.string().nullable(),
      province: z.string().nullable(),
      zip: z.string().nullable(),
      countryCodeV2: z.string().nullable(),
      phone: z.string().nullable(),
    })
    .nullable(),
  lineItems: linesSchema,
});
type OrderNode = z.output<typeof orderNode>;
const ordersSchema = z.object({
  orders: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean() }),
    nodes: z.array(orderNode),
  }),
});

const ORDER_FIELDS = `id
      legacyResourceId
      name
      createdAt
      updatedAt
      closed
      cancelledAt
      displayFinancialStatus
      displayFulfillmentStatus
      note
      tags
      shippingLine { title }
      shippingAddress {
        name
        company
        address1
        address2
        city
        provinceCode
        province
        zip
        countryCodeV2
        phone
      }
      lineItems(first: $lines) {
      ${LINE_FIELDS}
      }`;

// By id and not by cursor, as with the variants: an id never changes, so a run can go on from its
// place days later, and no order is passed or read twice when one changes meanwhile.
const ORDERS_QUERY = `query OpenOrders($first: Int!, $lines: Int!, $filter: String!) {
  orders(first: $first, sortKey: ID, query: $filter) {
    pageInfo { hasNextPage }
    nodes {
      ${ORDER_FIELDS}
    }
  }
}`;

const changedSchema = z.object({
  orders: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    nodes: z.array(orderNode),
  }),
});
// By cursor: many orders can share one second of change, so a time is no place to go on from.
const CHANGED_QUERY = `query ChangedOrders($first: Int!, $lines: Int!, $filter: String!, $after: String) {
  orders(first: $first, sortKey: UPDATED_AT, query: $filter, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ${ORDER_FIELDS}
    }
  }
}`;

const orderSchema = z.object({ order: orderNode.nullable() });
const ORDER_QUERY = `query OneOrder($id: ID!, $lines: Int!) {
  order(id: $id) {
      ${ORDER_FIELDS}
  }
}`;

const subscriptionsSchema = z.object({
  webhookSubscriptions: z.object({
    nodes: z.array(z.object({ topic: z.string(), uri: z.string() })),
  }),
});
// Only those of this app in this store. It has six of ours, and at most one old address each.
const SUBSCRIPTIONS_QUERY = `query Subscriptions($first: Int!) {
  webhookSubscriptions(first: $first) {
    nodes { topic uri }
  }
}`;
const subscribedSchema = z.object({
  webhookSubscriptionCreate: z.object({
    webhookSubscription: z.object({ id: z.string() }).nullable(),
    userErrors: z.array(z.unknown()),
  }),
});
const SUBSCRIBE_MUTATION = `mutation Subscribe($topic: WebhookSubscriptionTopic!, $subscription: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $subscription) {
    webhookSubscription { id }
    userErrors { message }
  }
}`;

const moreLinesSchema = z.object({ order: z.object({ lineItems: linesSchema }).nullable() });
const MORE_LINES_QUERY = `query OrderLines($id: ID!, $first: Int!, $after: String) {
  order(id: $id) {
    lineItems(first: $first, after: $after) {
      ${LINE_FIELDS}
    }
  }
}`;

/** Paid, for our gate (spec 0022, Value sourcing). Every other status waits. */
const PAID: readonly string[] = ["PAID", "PARTIALLY_REFUNDED"];
/** All that is left of the order is on hold, or planned for a later day. */
const HELD: readonly string[] = ["ON_HOLD", "SCHEDULED"];

/**
 * Shopify behind the port (spec 0022): the approval flow with expiring tokens, and the Admin
 * GraphQL API. The options are given by tests only.
 */
export function createShopifyConnector(
  options: {
    fetch?: typeof fetch;
    now?: () => number;
    wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  } = {},
): ChannelConnector {
  const {
    now = Date.now,
    wait = (ms, signal) => pause(ms, undefined, { ...(signal && { signal }) }),
  } = options;

  /** The answer's status and JSON. No redirect is followed: it would carry the secret along. */
  async function call(url: URL, init: RequestInit): Promise<{ status: number; body: unknown }> {
    try {
      const res = await (options.fetch ?? fetch)(url, {
        ...init,
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await res.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        // An error page. The status says enough.
      }
      return { status: res.status, body };
    } catch {
      throw new ConnectorError("UNAVAILABLE");
    }
  }

  const failed = (status: number): ConnectorError =>
    new ConnectorError(FAILURES[status] ?? "UNAVAILABLE");

  async function tokens(
    shopDomain: string,
    form: Record<string, string>,
    refusals: readonly number[] = [],
  ): Promise<TokenPair> {
    const asked = now();
    const { status, body } = await call(shopUrl(shopDomain, "/admin/oauth/access_token"), {
      headers: { Accept: "application/json" },
      body: new URLSearchParams(form),
    });
    if (refusals.includes(status)) throw new ConnectorError("REFUSED");
    if (status !== 200) throw failed(status);
    const read = tokenSchema.safeParse(body);
    if (!read.success) throw new ConnectorError("BAD_ANSWER");
    const { data } = read;
    return {
      accessToken: data.access_token,
      accessTokenExpiresAt: new Date(asked + data.expires_in * 1000),
      refreshToken: data.refresh_token,
      refreshTokenExpiresAt: new Date(asked + data.refresh_token_expires_in * 1000),
      scopes: data.scope
        .split(",")
        .map((scope) => scope.trim())
        .filter(Boolean),
    };
  }

  /**
   * One query. A store that says it has too few points for it is asked once more, when it has
   * them again; `signal` ends that wait.
   */
  async function query<T extends z.ZodType>(
    { shopDomain, accessToken }: ShopAccess,
    schema: T,
    text: string,
    variables: Record<string, unknown>,
    signal: AbortSignal | undefined,
    mayWait = true,
  ): Promise<z.output<T>> {
    const url = shopUrl(shopDomain, `/admin/api/${API_VERSION}/graphql.json`);
    const { status, body } = await call(url, {
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
      body: JSON.stringify({ query: text, variables }),
    });
    if (status !== 200) throw failed(status);
    const answer = z
      .object({
        data: z.unknown().optional(),
        errors: gqlErrors.optional(),
        extensions: z.unknown().optional(),
      })
      .safeParse(body);
    if (!answer.success) throw new ConnectorError("BAD_ANSWER");
    const errors = answer.data.errors ?? [];
    const codes = errors.map((error) => error.extensions?.code);
    if (codes.includes("ACCESS_DENIED") || errors.some((e) => notApproved.test(e.message ?? "")))
      throw new ConnectorError("ACCESS_MISSING");
    if (codes.includes("THROTTLED")) {
      const ms = mayWait ? pointsWaitMs(answer.data.extensions) : null;
      if (ms === null) throw new ConnectorError("UNAVAILABLE");
      await wait(ms, signal).catch(() => {
        throw new ConnectorError("UNAVAILABLE");
      });
      return query({ shopDomain, accessToken }, schema, text, variables, signal, false);
    }
    const data = schema.safeParse(answer.data.data);
    if (codes.length > 0 || !data.success) throw new ConnectorError("BAD_ANSWER");
    return data.data;
  }

  /** An order of an answer, with every one of its lines. */
  async function toOrder(
    shop: ShopAccess,
    node: OrderNode,
    signal: AbortSignal | undefined,
  ): Promise<StoreOrder> {
    let { nodes: lines, pageInfo: more } = node.lineItems;
    while (more.hasNextPage) {
      // Without its place the next page would be the first one again.
      if (more.endCursor === null) throw new ConnectorError("BAD_ANSWER");
      const next = { id: node.id, first: LINES_PER_PAGE, after: more.endCursor };
      const { order } = await query(shop, moreLinesSchema, MORE_LINES_QUERY, next, signal);
      // Deleted since the page was read: the next try reads a page without it.
      if (!order) throw new ConnectorError("UNAVAILABLE");
      // A page that leads nowhere would never end.
      if (order.lineItems.nodes.length === 0) throw new ConnectorError("BAD_ANSWER");
      lines = [...lines, ...order.lineItems.nodes];
      more = order.lineItems.pageInfo;
    }
    const to = node.shippingAddress;
    return {
      id: node.legacyResourceId,
      number: node.name,
      placedAt: new Date(node.createdAt),
      updatedAt: new Date(node.updatedAt),
      cancelled: node.cancelledAt !== null,
      paid: PAID.includes(node.displayFinancialStatus ?? ""),
      paymentStatus: node.displayFinancialStatus,
      held: HELD.includes(node.displayFulfillmentStatus),
      service: node.shippingLine?.title ?? null,
      tags: node.tags,
      note: node.note,
      shipTo: to && {
        name: to.name,
        company: to.company,
        address1: to.address1,
        address2: to.address2,
        city: to.city,
        region: to.provinceCode ?? to.province,
        postalCode: to.zip,
        country: to.countryCodeV2,
        phone: to.phone,
      },
      lines: lines
        .filter((line) => line.requiresShipping && unitsToShip(line) > 0)
        .map((line) => ({
          id: line.id,
          title: line.name,
          quantity: unitsToShip(line),
          sku: line.sku?.trim() || null,
          variantId: line.variant?.legacyResourceId ?? null,
        })),
    };
  }

  return {
    apiVersion: API_VERSION,
    requiredScopes: SCOPES,

    authorizeUrl({ shopDomain, appClientId, redirectUri, state }) {
      const url = shopUrl(shopDomain, "/admin/oauth/authorize");
      url.search = new URLSearchParams({
        client_id: appClientId,
        scope: SCOPES.join(","),
        redirect_uri: redirectUri,
        state,
      }).toString();
      return url.toString();
    },

    isSignedReturn: isSignedQuery,

    exchangeCode: ({ shopDomain, appClientId, appSecret, code }) =>
      tokens(
        shopDomain,
        { client_id: appClientId, client_secret: appSecret, code, expiring: "1" },
        // A wrong key or code. There is no token yet that this could cost.
        [400],
      ),

    renewTokens: ({ shopDomain, appClientId, appSecret, refreshToken }) =>
      tokens(shopDomain, {
        client_id: appClientId,
        client_secret: appSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),

    async listVariants(shop, after, signal): Promise<VariantPage> {
      const variables = {
        first: VARIANTS_PER_PAGE,
        filter: after === null ? null : `id:>=${BigInt(after) + 1n}`,
      };
      const { shop: store, productVariants } = await query(
        shop,
        variantsSchema,
        VARIANTS_QUERY,
        variables,
        signal,
      );
      const variants = productVariants.nodes.map((node) => ({
        productId: node.product.legacyResourceId,
        variantId: node.legacyResourceId,
        sku: node.sku?.trim() || null,
        title: node.displayName,
        imageUrl: httpsUrl(node.media.nodes[0]?.image?.url),
      }));
      return {
        shopId: store.id,
        variants,
        next: productVariants.pageInfo.hasNextPage ? (variants.at(-1)?.variantId ?? null) : null,
      };
    },

    async listOrders(shop, { since, after }, signal): Promise<OrderPage> {
      const filter = [
        "status:open",
        `created_at:>='${since.toISOString()}'`,
        ...(after === null ? [] : [`id:>=${BigInt(after) + 1n}`]),
      ].join(" ");
      const variables = { first: ORDERS_PER_PAGE, lines: LINES_WITH_ORDER, filter };
      const { nodes, pageInfo } = (await query(shop, ordersSchema, ORDERS_QUERY, variables, signal))
        .orders;
      const orders: StoreOrder[] = [];
      let place = after === null ? 0n : BigInt(after);
      for (const node of nodes) {
        const id = BigInt(node.legacyResourceId);
        const placedAt = new Date(node.createdAt);
        // Shopify passes over a filter it does not understand. Then this is not our question's
        // answer: the run would import orders nobody asked for, or never end.
        if (id <= place || placedAt < since || node.closed) throw new ConnectorError("BAD_ANSWER");
        place = id;
        orders.push(await toOrder(shop, node, signal));
      }
      return { orders, next: pageInfo.hasNextPage ? (orders.at(-1)?.id ?? null) : null };
    },

    async getOrder(shop, orderId, signal) {
      const variables = { id: `gid://shopify/Order/${BigInt(orderId)}`, lines: LINES_PER_PAGE };
      const { order } = await query(shop, orderSchema, ORDER_QUERY, variables, signal);
      if (!order) return null;
      if (order.legacyResourceId !== orderId) throw new ConnectorError("BAD_ANSWER");
      return toOrder(shop, order, signal);
    },

    async listChangedOrders(shop, { since, after }, signal): Promise<OrderPage> {
      // Shopify's times have whole seconds.
      const from = Math.floor(since.getTime() / 1000) * 1000;
      const variables = {
        first: ORDERS_PER_PAGE,
        lines: LINES_WITH_ORDER,
        filter: `updated_at:>='${new Date(from).toISOString()}'`,
        after,
      };
      const { nodes, pageInfo } = (
        await query(shop, changedSchema, CHANGED_QUERY, variables, signal)
      ).orders;
      // A filter that was passed over, or a place we cannot go on from (see `listOrders`).
      if (nodes.some((node) => Date.parse(node.updatedAt) < from))
        throw new ConnectorError("BAD_ANSWER");
      if (pageInfo.hasNextPage && (pageInfo.endCursor === null || nodes.length === 0))
        throw new ConnectorError("BAD_ANSWER");
      const orders: StoreOrder[] = [];
      for (const node of nodes) orders.push(await toOrder(shop, node, signal));
      return { orders, next: pageInfo.hasNextPage ? pageInfo.endCursor : null };
    },

    async ensureSubscriptions(shop, address, signal) {
      const { webhookSubscriptions } = await query(
        shop,
        subscriptionsSchema,
        SUBSCRIPTIONS_QUERY,
        { first: SUBSCRIPTIONS_PER_PAGE },
        signal,
      );
      const there = new Set(
        webhookSubscriptions.nodes.filter(({ uri }) => uri === address).map(({ topic }) => topic),
      );
      const missing = Object.values(TOPICS).filter((topic) => !there.has(topic));
      for (const topic of missing) {
        const variables = { topic, subscription: { uri: address } };
        const { webhookSubscriptionCreate: made } = await query(
          shop,
          subscribedSchema,
          SUBSCRIBE_MUTATION,
          variables,
          signal,
        );
        if (!made.webhookSubscription || made.userErrors.length > 0)
          throw new ConnectorError("BAD_ANSWER");
      }
      return missing.length;
    },

    isSignedMessage: isSignedBody,
    readMessage,
  };
}

/** A picture's link is shown in the browser, so it is kept only as a plain https one. */
const httpsUrl = (url: string | undefined): string | null =>
  url !== undefined && URL.canParse(url) && new URL(url).protocol === "https:" ? url : null;
