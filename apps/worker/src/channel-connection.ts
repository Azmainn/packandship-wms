import type { Database, DataProtection, TokenRenewal } from "@pns/db";
import { type ChannelConnector, ConnectorError } from "@pns/integrations-shopify";

/** What the channel jobs need beside the database (spec 0022). */
export interface ChannelWork {
  protection: DataProtection;
  connector: ChannelConnector;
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
