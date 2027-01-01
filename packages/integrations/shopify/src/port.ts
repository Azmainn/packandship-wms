/**
 * What the rest of the code asks of a sales channel (spec 0022). Shopify is the first one; its
 * names stay behind this port. Every call leaves with a secret or a token, so an error of it
 * holds a code only: never an address, a key or an answer's text.
 */
export interface ChannelConnector {
  /** The version of the channel's API that this adapter speaks. */
  readonly apiVersion: string;
  /** The access every store must grant. */
  readonly requiredScopes: readonly string[];
  /** The page on which the store's owner approves our app. */
  authorizeUrl(input: {
    shopDomain: string;
    appClientId: string;
    redirectUri: string;
    state: string;
  }): string;
  /** True when the return from the approval page was signed with this app's secret. */
  isSignedReturn(query: Readonly<Record<string, string>>, appSecret: string): boolean;
  exchangeCode(shop: ShopApp & { code: string }): Promise<TokenPair>;
  /** Both tokens change. Safe to repeat with the same token until the new pair is used. */
  renewTokens(shop: ShopApp & { refreshToken: string }): Promise<TokenPair>;
  /**
   * One page of the store's variants, lowest id first, after the given variant's id. When the
   * store wants us to slow down it waits a moment, which `signal` ends.
   */
  listVariants(shop: ShopAccess, after: string | null, signal?: AbortSignal): Promise<VariantPage>;
  /**
   * One page of the store's open orders placed at `since` or later, lowest id first, which is
   * the order they were made in, after the given order's id. Waits like `listVariants`.
   */
  listOrders(
    shop: ShopAccess,
    page: { since: Date; after: string | null },
    signal?: AbortSignal,
  ): Promise<OrderPage>;
}

/** A store and the keys of its own app. */
interface ShopApp {
  shopDomain: string;
  appClientId: string;
  appSecret: string;
}

/** A store and a token that is good now. */
export interface ShopAccess {
  shopDomain: string;
  accessToken: string;
}

export interface TokenPair {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  /** What the store's owner granted, as the channel names it. */
  scopes: string[];
}

export interface StoreVariant {
  productId: string;
  variantId: string;
  sku: string | null;
  title: string;
  imageUrl: string | null;
}

export interface VariantPage {
  /** The store's own id at the channel. */
  shopId: string;
  variants: StoreVariant[];
  /** Where the next page starts; null at the end. */
  next: string | null;
}

/** An order as the store has it now. What it means for us is decided elsewhere. */
export interface StoreOrder {
  id: string;
  number: string;
  placedAt: Date;
  cancelled: boolean;
  /** The store took the money: paid, or paid and refunded in part. */
  paid: boolean;
  /** The store's own word for it; null when it has none. */
  paymentStatus: string | null;
  /** The store holds all of it back, or plans it for later. */
  held: boolean;
  /** The delivery the customer chose. */
  service: string | null;
  tags: string[];
  note: string | null;
  /** Null when the store has no address for it. Codes for the country and the region. */
  shipTo: {
    name: string | null;
    company: string | null;
    address1: string | null;
    address2: string | null;
    city: string | null;
    region: string | null;
    postalCode: string | null;
    country: string | null;
    phone: string | null;
  } | null;
  /** Only what must be shipped and still has units to ship, with those units: none refunded. */
  lines: {
    id: string;
    title: string;
    quantity: number;
    sku: string | null;
    variantId: string | null;
  }[];
}

export interface OrderPage {
  orders: StoreOrder[];
  /** Where the next page starts; null at the end. */
  next: string | null;
}

/**
 * Why a call to a channel failed. `REFUSED`: the key, code or token is not accepted, and never
 * will be. `BLOCKED`: a rule of the store or its app keeps us out, whatever the token.
 * `ACCESS_MISSING`: the token lacks an access. `UNAVAILABLE`: no usable answer, or too many
 * calls; try later. `BAD_ANSWER`: an answer we cannot read, or a call it does not understand.
 */
export type ConnectorErrorCode =
  "REFUSED" | "BLOCKED" | "ACCESS_MISSING" | "UNAVAILABLE" | "BAD_ANSWER";

export class ConnectorError extends Error {
  constructor(readonly code: ConnectorErrorCode) {
    super(`The sales channel call failed: ${code}`);
    this.name = "ConnectorError";
  }
}
