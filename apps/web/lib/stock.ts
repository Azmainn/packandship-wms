import {
  type openingStockInputSchema,
  STOCK_LINES_MAX,
  STOCK_QUANTITY_MAX,
} from "@pns/domain/browser";
import {
  openingStockResultSchema,
  type StockItem,
  type StockList,
  stockListSchema,
} from "@pns/shared/stock";
import { z } from "zod";
import { ApiFailure } from "./api";

/**
 * The stock screens' pure parts (spec 0017, Screens): the URLs, the query keys, and the
 * counts a person types on the opening stock page. The API shapes are the shared Zod schemas
 * the API itself answers with.
 */
export { openingStockResultSchema, type StockItem, stockListSchema };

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

/**
 * Which of these products have a count now, asked from the server: the client's whole list,
 * page by page, until each one was seen. A product that is only missing from a list (archived,
 * say) is not said to be counted.
 */
export async function countedNow(
  skuIds: Iterable<string>,
  load: (cursor: string | null) => Promise<StockList>,
): Promise<string[]> {
  const wanted = new Set(skuIds);
  const counted: string[] = [];
  let cursor: string | null = null;
  do {
    const page: StockList = await load(cursor);
    for (const { sku, counted: has } of page.items) {
      if (wanted.delete(sku.id) && has) counted.push(sku.id);
    }
    cursor = page.nextCursor;
  } while (cursor !== null && wanted.size > 0);
  return counted;
}
