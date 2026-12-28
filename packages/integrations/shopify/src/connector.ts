import { z } from "zod";
import {
  type ChannelConnector,
  ConnectorError,
  type ConnectorErrorCode,
  type ShopAccess,
  type TokenPair,
  type VariantPage,
} from "./port";
import { isSignedQuery } from "./signature";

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
  z.object({ extensions: z.object({ code: z.string().optional() }).optional() }),
);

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

/**
 * Shopify behind the port (spec 0022): the approval flow with expiring tokens, and the Admin
 * GraphQL API. `fetch` is given by tests only.
 */
export function createShopifyConnector(
  options: { fetch?: typeof fetch; now?: () => number } = {},
): ChannelConnector {
  const { now = Date.now } = options;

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

  async function query<T extends z.ZodType>(
    { shopDomain, accessToken }: ShopAccess,
    schema: T,
    text: string,
    variables: Record<string, unknown>,
  ): Promise<z.output<T>> {
    const url = shopUrl(shopDomain, `/admin/api/${API_VERSION}/graphql.json`);
    const { status, body } = await call(url, {
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
      body: JSON.stringify({ query: text, variables }),
    });
    if (status !== 200) throw failed(status);
    const answer = z
      .object({ data: z.unknown().optional(), errors: gqlErrors.optional() })
      .safeParse(body);
    if (!answer.success) throw new ConnectorError("BAD_ANSWER");
    const codes = (answer.data.errors ?? []).map((error) => error.extensions?.code);
    if (codes.includes("ACCESS_DENIED")) throw new ConnectorError("ACCESS_MISSING");
    if (codes.includes("THROTTLED")) throw new ConnectorError("UNAVAILABLE");
    const data = schema.safeParse(answer.data.data);
    if (codes.length > 0 || !data.success) throw new ConnectorError("BAD_ANSWER");
    return data.data;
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

    async listVariants(shop, after): Promise<VariantPage> {
      const { shop: store, productVariants } = await query(shop, variantsSchema, VARIANTS_QUERY, {
        first: VARIANTS_PER_PAGE,
        filter: after === null ? null : `id:>=${BigInt(after) + 1n}`,
      });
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
  };
}

/** A picture's link is shown in the browser, so it is kept only as a plain https one. */
const httpsUrl = (url: string | undefined): string | null =>
  url !== undefined && URL.canParse(url) && new URL(url).protocol === "https:" ? url : null;
