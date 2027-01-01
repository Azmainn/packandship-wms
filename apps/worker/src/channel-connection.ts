import type { Database, DataProtection, TokenRenewal } from "@pns/db";
import { type ChannelConnector, ConnectorError } from "@pns/integrations-shopify";

/** What the channel jobs need beside the database (spec 0022). */
export interface ChannelWork {
  protection: DataProtection;
  connector: ChannelConnector;
  /**
   * Where a store sends its messages (`webhookAddress`). Without one no store is asked to send
   * any, and only the poll brings changes in.
   */
  webhookAddress?: string | undefined;
}

/**
 * Our route for the messages of a store (spec 0026 AC-11), through the web's own address.
 * Undefined unless that is https: a store sends nothing anywhere else.
 */
export function webhookAddress(webOrigin: string): string | undefined {
  const url = new URL("/api/hooks/shopify", webOrigin);
  return url.protocol === "https:" ? url.toString() : undefined;
}

export interface ChannelContext extends ChannelWork {
  db: Database;
}

export const isRefusal = (error: unknown): boolean =>
  error instanceof ConnectorError && error.code === "REFUSED";

export const renewalWith = (connector: ChannelConnector): TokenRenewal => ({
  renew: (shop) => connector.renewTokens(shop),
  isRefusal,
});
