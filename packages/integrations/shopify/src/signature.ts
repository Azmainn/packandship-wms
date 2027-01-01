import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Shopify's signature of the return to our callback: every other parameter in the order of its
 * name, written as a query string, as HMAC-SHA256 with the app's secret in hex. Compared in
 * constant time (spec 0022 AC-9).
 */
export function signQuery(query: Readonly<Record<string, string>>, secret: string): string {
  const sorted = Object.entries(query)
    .filter(([name]) => name !== "hmac")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // `%20`, not the `+` of a form.
  const message = new URLSearchParams(sorted).toString().replaceAll("+", "%20");
  return createHmac("sha256", secret).update(message).digest("hex");
}

export function isSignedQuery(query: Readonly<Record<string, string>>, secret: string): boolean {
  const given = Buffer.from(query["hmac"] ?? "", "utf8");
  const expected = Buffer.from(signQuery(query, secret), "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Shopify's signature of a webhook, in `X-Shopify-Hmac-Sha256`: HMAC-SHA256 of the raw body with
 * the app's secret, in base64 (https://shopify.dev/docs/apps/build/webhooks/verify-deliveries).
 */
export const signBody = (rawBody: Uint8Array, secret: string): string =>
  createHmac("sha256", secret).update(rawBody).digest("base64");

/** Compared in constant time (spec 0026 AC-1). */
export function isSignedBody(rawBody: Uint8Array, signature: string, secret: string): boolean {
  const given = Buffer.from(signature, "utf8");
  const expected = Buffer.from(signBody(rawBody, secret), "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
