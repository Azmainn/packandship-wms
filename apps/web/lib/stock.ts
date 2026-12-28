import {
  type openingStockInputSchema,
  STOCK_LINES_MAX,
  STOCK_MOVEMENT_TYPE_LABELS,
  STOCK_NOTE_MAX,
  STOCK_QUANTITY_MAX,
  STOCK_REASON_DIRECTIONS,
  STOCK_REASON_LABELS,
  stockCorrectionInputSchema,
  type StockDirection,
  type StockReason,
} from "@pns/domain/browser";
import {
  openingStockResultSchema,
  stockCorrectionResultSchema,
  type StockItem,
  stockItemSchema,
  stockListSchema,
  type StockMovement,
  stockMovementListSchema,
} from "@pns/shared/stock";
import { z } from "zod";
import { ApiFailure, isSignedOut, messageOf } from "./api";
import { pageUrl } from "./paged-list";
import { outcomeUnknown } from "./skus";

/**
 * The stock screens' pure parts (spec 0017, Screens): the URLs, the query keys, the counts a
 * person types on the opening stock page, a correction and the history's words. The API shapes are the shared Zod schemas
 * the API itself answers with.
 */
export {
  openingStockResultSchema,
  stockCorrectionResultSchema,
  type StockItem,
  stockItemSchema,
  stockListSchema,
  type StockMovement,
  stockMovementListSchema,
};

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
  detail: (skuId: string) => ["stock", "detail", skuId] as const,
  history: (skuId: string) => ["stock", "history", skuId] as const,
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

export const stockItemUrl = (skuId: string): string => `/api/v1/stock/${skuId}`;
export const historyUrl = (skuId: string, cursor: string | null): string =>
  pageUrl(`/api/v1/stock/${skuId}/movements`, cursor);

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
  "INSUFFICIENT_STOCK",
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

/** What a save with no clear answer says. The same key goes with the next press. */
const unclearText = (what: string): string =>
  `No answer came back, so this may or may not have been saved. Try again: the same ${what} is never saved twice.`;

/**
 * What the question shows for a failed save. A lost connection or a fault of the server's own
 * leaves it as open as a timeout does, so all three say so. A plain refusal stays as it is.
 */
export const saveFailure = (error: unknown, what: "stock" | "correction"): unknown =>
  outcomeUnknown(error) ? new ApiFailure(0, "UNSURE", unclearText(what)) : error;

const ENDED_ON_RETRY =
  "Your session has ended. Sign in again in a new tab, then come back here and save again: nothing is saved twice.";

/**
 * What to show for a refused try after one whose outcome is not known. The shared words for an
 * ended session say that nothing was saved, and here the first try may have been.
 */
export const retryRefusal = (error: unknown): unknown =>
  isSignedOut(error) ? new ApiFailure(401, "SESSION_EXPIRED", ENDED_ON_RETRY) : error;

const ENDED_AFTER_UNSURE =
  "Your session has ended. Sign in again in a new tab, then come back here and check the history before you save again.";

/**
 * The same for a correction. Only a retry sends the same key; a new form after an unanswered
 * one does not, so there it may not promise that nothing is saved twice.
 */
export const correctionAfterUnsure = (error: unknown, retried: boolean): unknown =>
  retried || !isSignedOut(error)
    ? retryRefusal(error)
    : new ApiFailure(401, "SESSION_EXPIRED", ENDED_AFTER_UNSURE);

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

/**
 * The toast for someone who left while a save was on its way. What they typed is gone, so it
 * says where to look and never to try again.
 */
export function leftToast(
  error: unknown,
  unknown: boolean,
  what: { saved: string; look: string },
): string {
  if (unknown) return `${what.saved} may not be saved. ${what.look}`;
  const why = isSignedOut(error) ? "Your session has ended." : messageOf(error);
  return `${what.saved} was not saved. ${why}`;
}

/** `+40` for units that came in, `-3` for units that went out. */
export const signedQuantity = (m: Pick<StockMovement, "direction" | "quantity">): string =>
  `${m.direction === "in" ? "+" : "-"}${formatCount(m.quantity)}`;

/** `Opening stock`, or a correction's reason, such as `Damaged` (Ayaz, 26 Dec 2026). */
export const movementLabel = (m: Pick<StockMovement, "type" | "reason">): string =>
  m.reason ? STOCK_REASON_LABELS[m.reason] : STOCK_MOVEMENT_TYPE_LABELS[m.type];

/** What the correction form holds: the choices, and text as typed. */
export interface CorrectionDraft {
  reason: StockReason | null;
  direction: StockDirection | null;
  quantity: string;
  note: string;
}
export const EMPTY_CORRECTION: CorrectionDraft = {
  reason: null,
  direction: null,
  quantity: "",
  note: "",
};
export type CorrectionErrors = Partial<Record<keyof CorrectionDraft, string>>;

/** The draft with another reason. One that goes a single way sets the direction. */
export function withReason(draft: CorrectionDraft, reason: StockReason): CorrectionDraft {
  const ways = STOCK_REASON_DIRECTIONS[reason];
  return { ...draft, reason, direction: ways.length === 1 ? ways[0]! : draft.direction };
}

/** On hand after the correction, once there is enough to tell. */
function after(onHand: number, draft: Pick<CorrectionDraft, "direction" | "quantity">) {
  const n = parseQuantity(draft.quantity);
  if (n === null || Number.isNaN(n) || draft.direction === null) return null;
  return draft.direction === "add" ? onHand + n : onHand - n;
}

const onlyOnHand = (n: number): string => `Only ${formatCount(n)} on hand`;

/** The error under the quantity as soon as it removes more than there is. */
export function tooManyError(onHand: number, draft: CorrectionDraft): string | undefined {
  const next = after(onHand, draft);
  return next !== null && next < 0 ? onlyOnHand(onHand) : undefined;
}

/** The line under the form: `On hand goes from 40 to 37`. The server decides again. */
export function onHandLine(onHand: number, draft: CorrectionDraft): string | null {
  const next = after(onHand, draft);
  if (next === null || next < 0) return null;
  return `On hand goes from ${formatCount(onHand)} to ${formatCount(next)}`;
}

/**
 * Said when a removal leaves less than orders were promised (spec 0021 AC-23). It is never
 * refused for that: the worker takes the stock back from the newest orders.
 */
export function reservedWarning(
  { onHand, reserved }: Pick<StockItem, "onHand" | "reserved">,
  draft: CorrectionDraft,
): string | null {
  const next = after(onHand, draft);
  if (draft.direction !== "remove" || next === null || next < 0 || next >= reserved) return null;
  return `${formatCount(reserved)} ${reserved === 1 ? "is" : "are"} reserved for orders. The newest of those orders will go back to Awaiting stock.`;
}

type CorrectionBody = z.output<typeof stockCorrectionInputSchema>;

/** The body of a correction and the sentence that asks for it, or what to fix first. */
export function readCorrection(
  item: Pick<StockItem, "sku" | "onHand">,
  draft: CorrectionDraft,
): { ok: true; body: CorrectionBody; sentence: string } | { ok: false; errors: CorrectionErrors } {
  const errors: CorrectionErrors = {};
  if (!draft.reason) errors.reason = "Choose a reason";
  if (!draft.direction) errors.direction = "Choose Add or Remove";
  const quantity = parseQuantity(draft.quantity);
  if (quantity === null) errors.quantity = "Enter a quantity";
  else if (Number.isNaN(quantity)) errors.quantity = QUANTITY_ERROR;
  const next = after(item.onHand, draft);
  const tooMany = tooManyError(item.onHand, draft);
  if (tooMany) errors.quantity = tooMany;
  // Checked on its own, so it is named together with the rest.
  if (draft.note.trim().length > STOCK_NOTE_MAX) {
    errors.note = `Use at most ${STOCK_NOTE_MAX} characters`;
  } else if (!stockCorrectionInputSchema.shape.note.safeParse(draft.note).success) {
    errors.note = "Use plain text";
  } else if (draft.reason === "other" && draft.note.trim() === "") {
    errors.note = "Say why in a note";
  }
  const parsed = stockCorrectionInputSchema.safeParse({
    skuId: item.sku.id,
    direction: draft.direction,
    quantity,
    reason: draft.reason,
    note: draft.note,
  });
  if (!parsed.success || next === null || Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  const { data: body } = parsed;
  const verb = body.direction === "add" ? "adds" : "removes";
  return {
    ok: true,
    body,
    sentence: `This ${verb} ${countOf(body.quantity, "unit")} as ${STOCK_REASON_LABELS[body.reason]}, so on hand goes from ${formatCount(item.onHand)} to ${formatCount(next)}.`,
  };
}

const onHandSchema = z.object({ onHand: z.number().int().min(0) });

/** A refused correction in the words the dialog shows: how many there really are. */
export function correctionRefusal(error: unknown): unknown {
  if (!(error instanceof ApiFailure) || error.code !== "INSUFFICIENT_STOCK") return error;
  const details = onHandSchema.safeParse(error.details);
  if (!details.success) return error;
  return new ApiFailure(error.status, error.code, onlyOnHand(details.data.onHand), error.details);
}
