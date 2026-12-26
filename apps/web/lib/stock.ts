import {
  type openingStockInputSchema,
  STOCK_LINES_MAX,
  STOCK_QUANTITY_MAX,
} from "@pns/domain/browser";
import {
  openingStockResultSchema,
  type StockItem,
  stockItemSchema,
  stockListSchema,
} from "@pns/shared/stock";
import { z } from "zod";
import { ApiFailure, isSignedOut } from "./api";

/**
 * The stock screens' pure parts (spec 0017, Screens): the URLs, the query keys, and the
 * counts a person types on the opening stock page. The API shapes are the shared Zod schemas
 * the API itself answers with.
 */
export { openingStockResultSchema, type StockItem, stockItemSchema, stockListSchema };

export interface StockFilter {
  q: string;
  /** The sidebar's client pick; null is every client the caller has. */
  clientId: string | null;
}

/** Query keys, all under the per user cache (`UserQueryScope`). */
export const stockKeys = {
  /** Every list that shows on hand or "not counted": a post makes all of them old. */
  lists: ["stock", "list"] as const,
  list: (f: StockFilter) => ["stock", "list", "all", f.clientId, f.q] as const,
  uncounted: (clientId: string, q: string) => ["stock", "list", "uncounted", clientId, q] as const,
};

/** The URL of one page of the stock list. A filter that is not set is left out. */
export function stockUrl(
  cursor: string | null,
  {
    q,
    clientId,
    uncounted = false,
    limit = 50,
  }: StockFilter & {
    uncounted?: boolean;
    limit?: number;
  },
): string {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set("cursor", cursor);
  if (q) params.set("q", q);
  if (clientId) params.set("clientId", clientId);
  if (uncounted) params.set("filter", "uncounted");
  return `/api/v1/stock?${params.toString()}`;
}

const number = new Intl.NumberFormat("en-US");

/** `12000` → `12,000`. */
export const formatCount = (n: number): string => number.format(n);

/** `1 product`, `3 products`. */
export const countOf = (n: number, one: string, many = `${one}s`): string =>
  `${formatCount(n)} ${n === 1 ? one : many}`;

/** A typed count: null when empty, NaN when it is not a whole number from 1 to the most allowed. */
export function parseQuantity(text: string): number | null {
  const t = text.trim();
  if (t === "") return null;
  const n = /^\d{1,10}$/.test(t) ? Number(t) : NaN;
  return n >= 1 && n <= STOCK_QUANTITY_MAX ? n : NaN;
}

/** The limit has no thousands comma, because a typed one is refused. */
export const QUANTITY_ERROR = `Use a whole number from 1 to ${STOCK_QUANTITY_MAX}`;

/** The error under a quantity field, or null. */
export const quantityError = (text: string): string | null =>
  Number.isNaN(parseQuantity(text)) ? QUANTITY_ERROR : null;

/** A count as typed, with its product, so one that left the list can still be shown. */
interface Counted {
  text: string;
  sku: StockItem["sku"];
}

/** What is filled in, by product id, in the order each one was first filled in. */
export type OpeningDraft = ReadonlyMap<string, Counted>;

export const EMPTY_DRAFT: OpeningDraft = new Map();

/** The draft with one count changed. An empty field means "skip", so it leaves the draft. */
export function setCount(draft: OpeningDraft, sku: StockItem["sku"], text: string): OpeningDraft {
  const next = new Map(draft);
  // Setting a key that is there keeps its place.
  if (text.trim() === "") next.delete(sku.id);
  else next.set(sku.id, { text, sku });
  return next;
}

export function withoutCounts(draft: OpeningDraft, skuIds: readonly string[]): OpeningDraft {
  const next = new Map(draft);
  for (const id of skuIds) next.delete(id);
  return next;
}

/** The footer: how many are filled in, their units, which need fixing, and how many too many. */
export function openingTotals(draft: OpeningDraft) {
  let units = 0;
  const wrong: StockItem["sku"][] = [];
  for (const { text, sku } of draft.values()) {
    const n = parseQuantity(text);
    if (n === null || Number.isNaN(n)) wrong.push(sku);
    else units += n;
  }
  return { products: draft.size, units, wrong, over: Math.max(0, draft.size - STOCK_LINES_MAX) };
}

/** What must be fixed first. With several it says how many, since not all are named. */
export function wrongText(wrong: readonly StockItem["sku"][]): string {
  const named = wrong.slice(0, 3).map((sku) => sku.sku);
  if (wrong.length === 1) return `Fix the quantity of ${named[0]} first.`;
  const more = wrong.length - named.length;
  return `Fix ${wrong.length} quantities first: ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
}

/** What to do when `over` more products are filled in than one save may hold. */
export const overText = (over: number): string =>
  `You can save ${STOCK_LINES_MAX} products at a time. Clear ${formatCount(over)} for now, save, then enter ${over === 1 ? "that one" : `those ${formatCount(over)}`}.`;

type OpeningBody = z.input<typeof openingStockInputSchema>;

/** The body of the post, its lines in the order they were first filled in. */
export const openingBody = (clientId: string, draft: OpeningDraft): OpeningBody => ({
  clientId,
  lines: [...draft].map(([skuId, { text }]) => ({ skuId, quantity: Number(text.trim()) })),
});

const lineSchema = z.object({ index: z.number().int().min(0) });

/**
 * The product a `409` is about, found by its place in the lines that were sent (AC-22). Null
 * for every other failure: that one shows in the dialog.
 */
export function refusedLine(
  error: unknown,
  sent: OpeningBody,
): { skuId: string; code: string; message: string } | null {
  if (!(error instanceof ApiFailure) || error.status !== 409) return null;
  const details = lineSchema.safeParse(error.details);
  const line = details.success ? sent.lines[details.data.index] : undefined;
  return line ? { skuId: line.skuId, code: error.code, message: error.message } : null;
}

/** The refusals the server gives only after it looked for the key's rows and found none. */
const AFTER_KEY = new Set([
  "CLIENT_ARCHIVED",
  "CLIENT_SHIPPING_ONLY",
  "SKU_ARCHIVED",
  "OPENING_ALREADY_POSTED",
]);

/**
 * True when a refused try proves that an earlier one with the same key saved nothing. Most
 * refusals prove nothing: a session that ended, a role, a rate limit or a client out of scope
 * is answered before the server looks for the key, also when the first try did land. A first
 * try that is still on its way could land after this answer; then only the line on the page
 * was wrong, for the server posts neither the key nor an opening twice.
 */

export function provesUnsaved(error: unknown): boolean {
  if (!(error instanceof ApiFailure)) return false;
  // A product that is not found carries its place; a client that is not found does not.
  if (error.status === 404) return lineSchema.safeParse(error.details).success;
  return error.status === 409 && AFTER_KEY.has(error.code);
}

const ENDED_ON_RETRY =
  "Your session has ended. Sign in again in a new tab, then come back here and save again: nothing is saved twice.";

/**
 * What to show for a refused try after one whose outcome is not known. The shared words for an
 * ended session say that nothing was saved, and here the first try may have been.
 */
export const retryRefusal = (error: unknown): unknown =>
  isSignedOut(error) ? new ApiFailure(401, "SESSION_EXPIRED", ENDED_ON_RETRY) : error;

/** How many products are asked about at the same time. */
const ASK_AT_ONCE = 6;

/**
 * Which of these products have a count now, asked from the server one by one: as many requests
 * as products filled in, however many the client has. One that is not found is not counted; any
 * other failure ends it, so nothing is concluded from half an answer. It also ends once
 * `stop` says so, for a person who left.
 */
export async function countedNow(
  skuIds: Iterable<string>,
  load: (skuId: string) => Promise<Pick<StockItem, "counted">>,
  stop: () => boolean = () => false,
): Promise<string[]> {
  const ids = [...skuIds];
  const counted = new Set<string>();
  let next = 0;
  const ask = async () => {
    while (next < ids.length && !stop()) {
      const id = ids[next++]!;
      try {
        if ((await load(id)).counted) counted.add(id);
      } catch (error) {
        if (error instanceof ApiFailure && error.status === 404) continue;
        next = ids.length; // the others stop too
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: ASK_AT_ONCE }, ask));
  return ids.filter((id) => counted.has(id));
}
