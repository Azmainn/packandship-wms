import { isIP } from "node:net";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { getIP } from "better-auth/api";
import type { Request } from "express";
import type { ApiEnv } from "../config/env";
import { reportToSentry } from "../observability/sentry";

/**
 * Our own header, the only one Better Auth reads an address from. `bootstrap.ts` writes
 * it from `ClientAddress` and so drops any copy the visitor sent.
 */
export const CLIENT_IP_HEADER = "x-pns-client-ip";
/** Set by Cloudflare, which stands in front of every Render app (spec 0012). */
const CLOUDFLARE_HEADER = "cf-connecting-ip";
const LOG_EVERY_MS = 60_000;

type FallbackReason = "missing" | "invalid";

/** The address in Cloudflare's header, or why it can't be used. */
export function readCloudflareHeader(
  header: string | string[] | undefined,
): { address: string } | { reason: FallbackReason } {
  // Node joins a header sent twice with a comma, so that case is not one address either.
  const value = String(header ?? "").trim();
  if (value === "") return { reason: "missing" };
  // `isIP` accepts an IPv6 zone ("fe80::1%eth0"), which no visitor's address has.
  return isIP(value) && !value.includes("%") ? { address: value } : { reason: "invalid" };
}

/**
 * One key per visitor, by Better Auth's own rule, so every limit groups alike: IPv6 by
 * /64 (one home or phone line), IPv4 mapped IPv6 as its IPv4. Empty when it
 * isn't an address (Better Auth answers 127.0.0.1 for that in development and tests).
 */
export function addressKey(address: string): string {
  const headers = new Headers({ [CLIENT_IP_HEADER]: address });
  const options = { advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } } };
  return getIP(headers, options) ?? "";
}

/**
 * The one place that decides whose address a limit counts (spec 0012). Deployed, it is
 * the address Cloudflare reports. When that header can't be used the nearest proxy's
 * address counts instead: visitors then share a limit, but none can choose it.
 */
@Injectable()
export class ClientAddress {
  readonly #log = new Logger("Auth");
  readonly #cloudflare: boolean;
  readonly #loggedAt = new Map<FallbackReason, number>();

  constructor(@Inject(ConfigService) config: ConfigService<ApiEnv, true>) {
    this.#cloudflare = config.get("CLIENT_IP_SOURCE", { infer: true }) === "cloudflare";
  }

  /** The key to count this request under (see `addressKey`). */
  of(req: Request): string {
    return addressKey(this.#address(req));
  }

  #address(req: Request): string {
    const nearest = req.ip ?? "";
    if (!this.#cloudflare) return nearest;
    const read = readCloudflareHeader(req.headers[CLOUDFLARE_HEADER]);
    if ("address" in read) return read.address;
    this.#signal(read.reason);
    return nearest;
  }

  /** Says that the limits are shared again. Never the address or the header (rule 12). */
  #signal(reason: FallbackReason): void {
    const last = this.#loggedAt.get(reason);
    const now = Date.now();
    if (last !== undefined && now - last < LOG_EVERY_MS) return;
    this.#loggedAt.set(reason, now);
    this.#log.warn({ event: "auth.client_address_fallback", reason });
    if (last === undefined) reportToSentry("auth.client_address_fallback", { reason });
  }
}
