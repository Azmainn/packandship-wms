import type { StoreMessage } from "./port";

/**
 * What we listen to (spec 0026 AC-3, AC-11): the topic as a message names it, and as the API does
 * (https://shopify.dev/docs/api/admin-graphql/2026-10/enums/WebhookSubscriptionTopic).
 */
export const TOPICS = {
  "orders/create": "ORDERS_CREATE",
  "orders/updated": "ORDERS_UPDATED",
  "orders/paid": "ORDERS_PAID",
  "orders/edited": "ORDERS_EDITED",
  "orders/cancelled": "ORDERS_CANCELLED",
  "app/uninstalled": "APP_UNINSTALLED",
} as const;

/** Ids are whole numbers that can be larger than a JavaScript number holds: read as their text. */
const wholeNumbersAsText = (
  _key: string,
  value: unknown,
  context?: { source?: string },
): unknown =>
  typeof value === "number" && /^\d+$/.test(context?.source ?? "") ? context!.source : value;

const field = (from: unknown, name: string): unknown =>
  typeof from === "object" && from !== null ? (from as Record<string, unknown>)[name] : undefined;

const read = (body: string): unknown => {
  try {
    return JSON.parse(body, wholeNumbersAsText);
  } catch {
    return undefined;
  }
};

/**
 * What a message is about: an order by `id`, or by `order_edit.order_id` of an edit, and a removed
 * app by the shop's `myshopify_domain`, as in the payload samples of
 * https://shopify.dev/docs/api/webhooks?reference=toml.
 */
export function readMessage(topic: string, body: string): StoreMessage {
  if (!Object.hasOwn(TOPICS, topic)) return { kind: "other" };
  const payload = read(body);
  if (topic === "app/uninstalled") {
    const domain = field(payload, "myshopify_domain");
    return { kind: "uninstalled", shopDomain: typeof domain === "string" ? domain : null };
  }
  const id =
    topic === "orders/edited"
      ? field(field(payload, "order_edit"), "order_id")
      : field(payload, "id");
  return { kind: "order", orderId: typeof id === "string" && /^\d{1,20}$/.test(id) ? id : null };
}
