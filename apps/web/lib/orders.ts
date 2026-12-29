import {
  ADDRESS_PROBLEM_LABELS,
  type AddressProblem,
  checkAddress,
  EARLY_ORDER_STATUSES,
  normalizeShipTo,
  ORDER_STATUS_LABELS,
  READINESS_BLOCKER_LABELS,
  SKU_NAME_MAX,
} from "@pns/domain/browser";
import {
  manualOrderInputSchema,
  type ManualOrderInput,
  type OrderCreateResult,
  orderCreateResultSchema,
  type OrderListItem,
  orderListSchema,
  type OrderTab,
} from "@pns/shared/orders";
import { z } from "zod";
import { ApiFailure, messageOf } from "./api";
import { selectedClientId } from "./context";
import { awaitsStockAnswer } from "./order-detail";
import type { QueueState } from "./order-queue";
import { pageUrl } from "./paged-list";
import { outcomeUnknown, type Sku } from "./skus";

/**
 * The Orders page's pure parts (spec 0016): the list's URL and query keys, what the cells
 * say, the form's values and errors, and the texts after a save. The API shapes are the
 * shared Zod schemas the API itself answers with.
 */
export { orderCreateResultSchema, type OrderListItem, orderListSchema, type OrderTab };

/** The search param that opens the order's drawer (spec 0018 AC-19). */
export const ORDER_PARAM = "order";
/** Where "View" in a toast leads: to the order's drawer, over the list that holds every order. */
const viewHref = (orderId: string): string =>
  `/orders?${new URLSearchParams({ tab: "all" satisfies OrderTab, [ORDER_PARAM]: orderId }).toString()}`;

/** Said for a line with no product, and for an order with nothing of its address to show. */
export const NOT_IN_CATALOG = "Not in catalog";
export const NO_ADDRESS = "No address";
export const ADDRESS_UNREADABLE = "Address can't be read";
/** Under a masked address, so nobody takes it for a broken one (Ayaz, 27 Dec 2026). */
export const SHOWN_IN_PART = "Shown in part";

export interface OrderFilter extends QueueState {
  /** The sidebar's client pick; null is every client the caller has. */
  clientId: string | null;
  /** The search words, trimmed; empty is no search. */
  words: string;
}

/** Query keys, all under the per user cache (`UserQueryScope`). */
export const orderKeys = {
  lists: ["orders", "list"] as const,
  list: (f: OrderFilter) => ["orders", "list", f] as const,
  /** Under the lists, so whatever makes them read again makes the numbers read again too. */
  counts: (clientId: string | null) => ["orders", "list", "counts", clientId] as const,
  /** The By SKU view, by its call (spec 0027 AC-9). Under the lists for the same reason. */
  bySku: (path: string) => ["orders", "list", "by-sku", path] as const,
  /** What the Store filter offers. */
  stores: (clientId: string | null) => ["orders", "stores", clientId] as const,
};

/**
 * The call for one page of a tab. A search is a POST that only reads: its words are a
 * customer's own, and in a body they reach no URL, history or log (spec 0020 AC-13).
 */
export function ordersCall(
  cursor: string | null,
  { tab, clientId, storeId, range, status, skuId, onlySku, reason, words }: OrderFilter,
): { path: string; body?: Record<string, unknown>; readOnly?: true } {
  const filters = {
    tab,
    ...(clientId ? { clientId } : {}),
    ...(storeId ? { storeId } : {}),
    ...(range ? { range } : {}),
    ...(skuId ? { skuId } : {}),
    ...(reason ? { reason } : {}),
  };
  if (words) {
    return {
      path: "/api/v1/orders/search",
      body: {
        ...filters,
        ...(skuId && onlySku ? { onlySku } : {}),
        ...(status.length > 0 ? { status } : {}),
        text: words,
        limit: 50,
        ...(cursor ? { cursor } : {}),
      },
      readOnly: true,
    };
  }
  const query = new URLSearchParams({
    ...filters,
    ...(skuId && onlySku ? { onlySku: "true" } : {}),
    ...(status.length > 0 ? { status: status.join(",") } : {}),
  });
  return { path: `${pageUrl("/api/v1/orders", cursor)}&${query.toString()}` };
}

/** True when the server refused the words themselves: there were too many to be a name. */
export function wordsRefused(error: unknown): boolean {
  if (!(error instanceof ApiFailure) || error.code !== "VALIDATION_FAILED") return false;
  const parsed = issuesSchema.safeParse(error.details);
  return parsed.success && parsed.data.issues.some(({ path }) => path === "text");
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago an order was placed or put on hold: "now", "12 min", "5 h", "1 day". Whole units, cut off. */
export function ageText(since: string, now: number): string {
  const age = now - Date.parse(since);
  // A server clock a little ahead of this one is also "now".
  if (age < MINUTE) return "now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h`;
  return plural(Math.floor(age / DAY), "day");
}

/** `1 unit`, `3 units`. */
export const plural = (count: number, noun: string): string =>
  `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;

/** "Austin, TX", or the one of the two that is there. */
export const placeText = ({ city, region }: OrderListItem["shipTo"]): string =>
  [city, region].filter(Boolean).join(", ");

/**
 * Why an order waits, in few words: the first reason, how many more, and all of them. Only
 * while it can still wait: a cancelled or shipped order keeps its last reasons in the
 * database, and showing them would say that something is still to be done (Ayaz, 26 Dec 2026).
 */
export function reasonsOf({ status, blockers }: Pick<OrderListItem, "status" | "blockers">) {
  if (!(EARLY_ORDER_STATUSES as readonly string[]).includes(status)) return null;
  const labels = blockers.map((b) => READINESS_BLOCKER_LABELS[b]);
  if (labels.length === 0) return null;
  const more = labels.length > 1 ? ` +${labels.length - 1}` : "";
  return { short: `${labels[0]}${more}`, all: labels.join(", ") };
}

const SHIP_TO_FIELDS = [
  "name",
  "company",
  "address1",
  "address2",
  "city",
  "region",
  "postalCode",
  "phone",
  "email",
] as const;
export type ShipToField = (typeof SHIP_TO_FIELDS)[number];
/** The longest text an address field takes (`manualOrderInputSchema`). */
export const SHIP_TO_MAX = 1_000;

export type OrderProduct = Pick<Sku, "id" | "sku" | "name" | "imageUrl">;

/**
 * What the product picker offers for an answered search: the products not on the order yet,
 * whether the typed text may become a description, and what to say under them.
 */
export function pickerChoices({
  found,
  onOrder,
  more,
  text,
}: {
  /** The products of the answer, those on the order too. */
  found: readonly Pick<Sku, "id" | "sku" | "name" | "imageUrl" | "barcodes">[];
  /** The ids of the products on the order. */
  onOrder: ReadonlySet<string>;
  /** The server has more than the page it answered with. */
  more: boolean;
  text: string;
}) {
  const typed = text.trim();
  const products = found.filter((p) => !onOrder.has(p.id));
  const named = found.filter((p) => onOrder.has(p.id));
  // The code, the name or a scanned barcode of a product on the order: more of it is a
  // quantity there. Described here it would be in the order twice, once without its product.
  const same = (a: string) => a.toLowerCase() === typed.toLowerCase();
  const already = named.some((p) => same(p.sku) || same(p.name) || p.barcodes.includes(typed));
  return {
    products,
    describe: typed !== "" && !already,
    note: pickerNote({
      shown: products.length,
      already: already || (typed !== "" && named.length > 0),
      more,
      searched: typed !== "",
    }),
  };
}

function pickerNote(at: { shown: number; already: boolean; more: boolean; searched: boolean }) {
  if (at.shown > 0) return at.more ? "Type to find more." : null;
  if (at.more) {
    // A full page can be on the order already, and then the rest is a search away.
    return at.searched
      ? "Type more to narrow it."
      : "There are more products. Search for the one you need.";
  }
  if (at.already) return "Already on this order.";
  return at.searched ? "No product matches." : "No products to add.";
}

/** The longest description of a line (a product's name has the same limit). */
export const DESCRIPTION_MAX = SKU_NAME_MAX;

/** One line of the form: a product of the catalog, or a described one with no product. */
export interface OrderLine {
  /** The product's id, or one made here: two described lines may read the same. */
  id: string;
  product: OrderProduct | null;
  /** The product's name, or the description. */
  title: string;
  quantity: string;
}
export const productLine = (product: OrderProduct): OrderLine => ({
  id: product.id,
  product,
  title: product.name,
  quantity: "1",
});
export const describedLine = (id: string, text: string): OrderLine => ({
  id,
  product: null,
  title: text.trim(),
  quantity: "1",
});

/** Names a line for its controls. Two lines may read the same, and then the place tells them apart. */
export function lineName(lines: readonly OrderLine[], i: number): string {
  const { title } = lines[i]!;
  return lines.filter((line) => line.title === title).length > 1
    ? `${title}, line ${i + 1}`
    : title;
}

/** What the form holds: text as typed, so nothing is lost or changed under the person. */
export interface OrderDraft {
  /** What the person chose; null until they do. */
  clientId: string | null;
  /** The client whose products are on the order; null while there are none. */
  linesClientId: string | null;
  shipTo: Record<ShipToField, string>;
  lines: readonly OrderLine[];
}

export const EMPTY_ORDER_DRAFT: OrderDraft = {
  clientId: null,
  linesClientId: null,
  shipTo: Object.fromEntries(SHIP_TO_FIELDS.map((f) => [f, ""])) as Record<ShipToField, string>,
  lines: [],
};

/**
 * The client an order is for: the products' own while there are any, else the person's
 * choice, the one client they have, or the sidebar's pick. `fixed` is that client when it is
 * the only one there is, so its name needs no field; never any other client's name.
 */
export function clientOf(
  draft: Pick<OrderDraft, "clientId" | "linesClientId">,
  /** Undefined until they are loaded. */
  clients: readonly { id: string; name: string }[] | undefined,
  picked: string | null,
) {
  const only = clients?.length === 1 ? clients[0]! : null;
  // A choice that has left the list since is no choice any more.
  const chosen = clients ? selectedClientId(clients, draft.clientId) : draft.clientId;
  const clientId =
    draft.linesClientId ?? chosen ?? only?.id ?? selectedClientId(clients ?? [], picked);
  return { clientId, fixed: only?.id === clientId ? only : null };
}

/**
 * Errors by the API's own field path (`shipTo.city`, `lines.2.quantity`), so a refusal from
 * the server and one of the form's own land in the same place. `form` is the whole form's.
 */
export type OrderErrors = Partial<Record<string, string>>;

const PRODUCT_GONE = "This product can't be ordered any more. Remove it to go on.";
/** A line that keeps the order from shipping, but not from being saved. */
const UNMATCHED = {
  product: "This product is no longer active, so the order can't ship with it.",
  described: "Can't ship until it is matched to a product.",
};

/** The text for a broken rule at `path`, or none when no field shows it. */
function textAt(path: string): string | undefined {
  if (path === "clientId") return "Choose a client.";
  if (path === "lines") return "Add 1 to 500 products.";
  if (/^lines\.\d+\.quantity$/.test(path)) return "Enter a whole number from 1 to 100,000.";
  if (/^lines\.\d+\.skuId$/.test(path)) return PRODUCT_GONE;
  if (/^lines\.\d+\.description$/.test(path)) {
    return `Use 1 to ${DESCRIPTION_MAX} visible characters. Remove it and describe it again.`;
  }
  const field = /^shipTo\.(\w+)$/.exec(path)?.[1];
  if ((SHIP_TO_FIELDS as readonly string[]).includes(field ?? "")) {
    return `Use up to ${SHIP_TO_MAX.toLocaleString("en-US")} characters.`;
  }
  return undefined;
}

/** The errors of the broken rules the server or the shared schema names, at their fields. */
export function orderErrorsAt(paths: readonly string[]): OrderErrors {
  return Object.fromEntries(
    paths.flatMap((path) => {
      const text = textAt(path);
      return text ? [[path, text]] : [];
    }),
  );
}

/** The field each address problem shows at; the last two cannot come from this form. */
const PROBLEM_FIELD: Record<AddressProblem, ShipToField | null> = {
  name_missing: "name",
  address1_missing: "address1",
  city_missing: "city",
  region_missing: "region",
  region_invalid: "region",
  postal_code_missing: "postalCode",
  postal_code_invalid: "postalCode",
  country_not_us: null,
  not_checked: null,
};

/** Said while typing, so it says what to type; a list elsewhere says what is wrong. */
const FORM_LABELS: Record<AddressProblem, string> = {
  ...ADDRESS_PROBLEM_LABELS,
  postal_code_invalid: "Enter a 5 digit ZIP, or ZIP+4",
};

/** Each address problem at its field. A code this page does not know is left out. */
export function addressErrors(problems: readonly string[]): OrderErrors {
  const known = problems.filter((p): p is AddressProblem => Object.hasOwn(PROBLEM_FIELD, p));
  return Object.fromEntries(
    known.map((problem) => {
      const field = PROBLEM_FIELD[problem];
      return [field ? `shipTo.${field}` : "form", FORM_LABELS[problem]];
    }),
  );
}

/** The errors that stay when what is at `path`, or below it, changes. The form's always goes. */
export function withoutErrors(errors: OrderErrors, path: string): OrderErrors {
  // Either one is enough, so the missing name's error goes with a company too.
  const paths = path === "shipTo.company" ? [path, "shipTo.name"] : [path];
  return Object.fromEntries(
    Object.entries(errors).filter(
      ([at]) => at !== "form" && !paths.some((p) => at === p || at.startsWith(`${p}.`)),
    ),
  );
}

/** A typed quantity: digits only, else NaN, which the rule refuses. */
export const typedQuantity = (text: string): number =>
  /^\d+$/.test(text.trim()) ? Number(text) : NaN;

/** The lines that have no active product, as errors at those lines. */
const unmatchedErrors = (lines: readonly OrderLine[], unmatched: readonly number[]): OrderErrors =>
  Object.fromEntries(
    unmatched.flatMap((i) => {
      const line = lines[i];
      if (!line) return [];
      return [
        line.product
          ? [`lines.${i}.skuId`, UNMATCHED.product]
          : [`lines.${i}.description`, UNMATCHED.described],
      ];
    }),
  );

export type OrderReading =
  /** Can ship as far as the form knows. */
  | { kind: "complete"; body: ManualOrderInput }
  /** Can be saved, but would wait in New: the errors say where, `reasons` in one line. */
  | { kind: "incomplete"; body: ManualOrderInput; errors: OrderErrors; reasons: string }
  /** Breaks a rule that no order may break. */
  | { kind: "refused"; errors: OrderErrors };

/**
 * The form read with the API's own rules before the call (AC-4, AC-5). Every problem is named
 * at once. `inactive` holds the products the server has said are no longer active: only it
 * can know.
 */
export function readOrder(d: OrderDraft, inactive: ReadonlySet<string> = new Set()): OrderReading {
  const parsed = manualOrderInputSchema.safeParse({
    clientId: d.clientId,
    shipTo: Object.fromEntries(Object.entries(d.shipTo).filter(([, text]) => text.trim() !== "")),
    lines: d.lines.map(({ product, title, quantity }) => ({
      ...(product ? { skuId: product.id } : { description: title }),
      quantity: typedQuantity(quantity),
    })),
  });
  const addressProblems = checkAddress(normalizeShipTo({ ...d.shipTo, country: "US" }), "US");
  const unmatched = d.lines.flatMap(({ product }, i) =>
    product && !inactive.has(product.id) ? [] : [i],
  );
  const errors = { ...addressErrors(addressProblems), ...unmatchedErrors(d.lines, unmatched) };
  if (!parsed.success) {
    const broken = orderErrorsAt(parsed.error.issues.map((i) => i.path.join(".")));
    return { kind: "refused", errors: { ...errors, ...broken } };
  }
  if (addressProblems.length + unmatched.length === 0) {
    return { kind: "complete", body: parsed.data };
  }
  const reasons = [
    ...(addressProblems.length > 0 ? [READINESS_BLOCKER_LABELS.address_incomplete] : []),
    ...(unmatched.length > 0 ? [READINESS_BLOCKER_LABELS.sku_unmapped] : []),
  ].join(", ");
  return { kind: "incomplete", body: parsed.data, errors, reasons };
}

/** Shown with "Save anyway". */
export const INCOMPLETE_WARNING =
  "Fix it and choose Create order, or save it as it is. A saved order waits in New and can't ship. You can complete it later from the order.";

const issuesSchema = z.object({ issues: z.array(z.object({ path: z.string() })) });
const incompleteSchema = z.object({
  addressProblems: z.array(z.string()),
  unmatchedLines: z.array(z.number().int().min(0)),
});

/** The products of these lines that the server says are no longer active. */
export function inactiveProducts(error: unknown, lines: readonly OrderLine[]): string[] {
  if (!(error instanceof ApiFailure) || error.code !== "ORDER_INCOMPLETE") return [];
  const parsed = incompleteSchema.safeParse(error.details);
  return parsed.success
    ? parsed.data.unmatchedLines.flatMap((i) => lines[i]?.product?.id ?? [])
    : [];
}

/** A refused save under the field it names (AC-20); anything else is on the form. */
export function orderErrors(error: unknown, lines: readonly OrderLine[]): OrderErrors {
  const form = { form: messageOf(error) };
  if (!(error instanceof ApiFailure)) return form;
  if (error.code === "CLIENT_ARCHIVED" || error.code === "NOT_FOUND") {
    return { clientId: messageOf(error) };
  }
  let errors: OrderErrors = {};
  if (error.code === "VALIDATION_FAILED") {
    const parsed = issuesSchema.safeParse(error.details);
    errors = orderErrorsAt(parsed.success ? parsed.data.issues.map((i) => i.path) : []);
  }
  if (error.code === "ORDER_INCOMPLETE") {
    const parsed = incompleteSchema.safeParse(error.details);
    if (parsed.success) {
      errors = {
        ...addressErrors(parsed.data.addressProblems),
        ...unmatchedErrors(lines, parsed.data.unmatchedLines),
      };
    }
  }
  return Object.keys(errors).length > 0 ? errors : form;
}

export const MAY_NOT_BE_SAVED = "The order may not be saved.";
/** The toast once the form is gone, and with it the one safe way to ask again. */
export const MAY_EXIST = `${MAY_NOT_BE_SAVED} It may also already exist, so entering it again can make a duplicate.`;

/**
 * True when it is not known whether the order was saved. After one unclear save only an
 * answer about this very order settles it: the server looks for the order before it says
 * "archived" (409), and a body it refuses now (422) was never saved. Being signed out, or no
 * longer seeing the client, says nothing about the first try.
 */
export const saveUnclear = (error: unknown, before: boolean): boolean =>
  outcomeUnknown(error) ||
  (before && !(error instanceof ApiFailure && (error.status === 409 || error.status === 422)));

/** What the form says while the outcome is not known. */
export function unclearText(error: unknown): string {
  const next = "Check again asks once more and never makes a second order.";
  return error instanceof ApiFailure && error.status === 401
    ? `${MAY_NOT_BE_SAVED} Your session has ended: sign in again in a new tab first. ${next}`
    : `${MAY_NOT_BE_SAVED} ${next}`;
}

/** True when the sidebar is on another client, so its lists leave this client's orders out. */
export const leavesOut = (picked: string | null, clientId: string): boolean =>
  picked !== null && picked !== clientId;

/**
 * The toast after a save, from the answer alone (spec 0016 AC-18). "View" leads to the order,
 * a Ready one too: Ready to ship is oldest first, so a new one is not on top (spec 0020).
 */
export function savedToast({
  order,
  created,
}: {
  order: Pick<OrderCreateResult["order"], "id" | "number" | "status" | "blockers">;
  created: boolean;
}): { text: string; view: string } {
  const { id, number, status } = order;
  const view = viewHref(id);
  if (!created) return { text: `This order was already saved as ${number}.`, view };
  if (status === "READY_TO_SHIP") return { text: `Order ${number} is ready to ship.`, view };
  if (awaitsStockAnswer(order)) return { text: `Order ${number} saved. Checking stock.`, view };
  const label = ORDER_STATUS_LABELS[status];
  const reasons = reasonsOf(order);
  if (!reasons) return { text: `Order ${number} saved. Its status is ${label}.`, view };
  const incomplete = order.blockers.some((b) => b === "address_incomplete" || b === "sku_unmapped");
  const saved = incomplete ? "saved as incomplete" : "saved";
  return { text: `Order ${number} ${saved}. It waits in ${label}: ${reasons.all}.`, view };
}
