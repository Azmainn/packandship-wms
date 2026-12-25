import {
  type HandlingFlag,
  SKU_BARCODE_MAX,
  SKU_BARCODES_MAX,
  SKU_CODE_MAX,
  SKU_NAME_MAX,
  skuCreateInputSchema,
  skuEditInputSchema,
} from "@pns/domain/browser";
import { type Sku, skuListSchema, skuSchema } from "@pns/shared/skus";
import { z } from "zod";
import { ApiFailure, messageOf } from "./api";
import { pageUrl } from "./paged-list";

/**
 * The product screens' pure parts (spec 0014, Screens): the URL params, the weight split,
 * the form's values and its errors. The API shapes are the shared Zod schemas the API
 * itself answers with.
 */
export { type Sku, skuListSchema, skuSchema };

/** The drawer's search param: `/inventory?sku=<id>`. */
export const SKU_PARAM = "sku";
/** The search text's param: `/inventory?q=<text>`. */
export const SEARCH_PARAM = "q";
export const SEARCH_MAX = 100;

export interface SkuFilter {
  q: string;
  /** The sidebar's client pick; null is every client the caller has. */
  clientId: string | null;
}

/** Query keys, all under the per user cache (`UserQueryScope`). */
export const skuKeys = {
  lists: ["skus", "list"] as const,
  list: (f: SkuFilter) => ["skus", "list", f.clientId, f.q] as const,
  detail: (id: string) => ["skus", "detail", id] as const,
};

/** The search text as the API reads it: trimmed, never longer than it accepts. */
export const searchText = (raw: string | null): string =>
  (raw ?? "").trim().slice(0, SEARCH_MAX).trim();

/** The URL of one page of the product list. A filter that is not set is left out. */
export function skusUrl(cursor: string | null, { q, clientId }: SkuFilter): string {
  const extra = new URLSearchParams({ ...(q ? { q } : {}), ...(clientId ? { clientId } : {}) });
  const base = pageUrl("/api/v1/skus", cursor);
  return extra.size > 0 ? `${base}&${extra.toString()}` : base;
}

/** `10 × 8.5 × 3 in`, or null when the product has no dimensions. */
export const dimensionsText = (p: Pick<Sku, "lengthIn" | "widthIn" | "heightIn">): string | null =>
  p.lengthIn === null || p.widthIn === null || p.heightIn === null
    ? null
    : `${p.lengthIn} × ${p.widthIn} × ${p.heightIn} in`;

/** A typed number: null when empty, NaN when it is not a plain decimal (the rule refuses it). */
function typedNumber(text: string): number | null {
  const t = text.trim();
  if (t === "") return null;
  return /^(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN;
}

/** Decimal ounces as the form's two fields: `20.5` is 1 lb 4.5 oz. */
export function splitWeight(weightOz: number | null): { pounds: string; ounces: string } {
  if (weightOz === null) return { pounds: "", ounces: "" };
  const hundredths = Math.round(weightOz * 100);
  return {
    pounds: String(Math.floor(hundredths / 1600)),
    ounces: String((hundredths % 1600) / 100),
  };
}

/**
 * Pounds × 16 + ounces. Null when both are empty. NaN (refused by the rule) when a field is
 * not a number, pounds is not whole, or ounces has more than 2 decimals.
 */
export function joinWeight(pounds: string, ounces: string): number | null {
  const lb = typedNumber(pounds);
  const oz = typedNumber(ounces);
  if (lb === null && oz === null) return null;
  if (lb !== null && !Number.isInteger(lb)) return NaN;
  if (oz !== null && Number(oz.toFixed(2)) !== oz) return NaN;
  // Added as hundredths, so 1 lb 0.1 oz is 16.1 and not a hair beside it.
  return ((lb ?? 0) * 1600 + Math.round((oz ?? 0) * 100)) / 100;
}

/** What the form holds: text as typed, so nothing is lost or changed under the person. */
export interface SkuDraft {
  clientId: string | null;
  sku: string;
  name: string;
  barcodes: readonly string[];
  /** Typed in the barcode field and not added yet. */
  pendingBarcode: string;
  pounds: string;
  ounces: string;
  lengthIn: string;
  widthIn: string;
  heightIn: string;
  handlingFlags: readonly HandlingFlag[];
  reorderLevel: string;
  safetyStock: string;
}

export const EMPTY_SKU_DRAFT: SkuDraft = {
  clientId: null,
  sku: "",
  name: "",
  barcodes: [],
  pendingBarcode: "",
  pounds: "",
  ounces: "",
  lengthIn: "",
  widthIn: "",
  heightIn: "",
  handlingFlags: [],
  reorderLevel: "",
  safetyStock: "0",
};

const asText = (v: number | null): string => (v === null ? "" : String(v));

/** The form filled with a stored product. */
export function draftOf(p: Sku): SkuDraft {
  return {
    clientId: p.client.id,
    sku: p.sku,
    name: p.name,
    barcodes: p.barcodes,
    pendingBarcode: "",
    ...splitWeight(p.weightOz),
    lengthIn: asText(p.lengthIn),
    widthIn: asText(p.widthIn),
    heightIn: asText(p.heightIn),
    handlingFlags: p.handlingFlags,
    reorderLevel: asText(p.reorderLevel),
    safetyStock: String(p.safetyStock),
  };
}

/** The draft with the typed barcode moved into the list (Enter, or a save before Enter). */
export function withPendingBarcode(d: SkuDraft): SkuDraft {
  const barcode = d.pendingBarcode.trim();
  if (barcode === "") return { ...d, pendingBarcode: "" };
  const barcodes = d.barcodes.includes(barcode) ? d.barcodes : [...d.barcodes, barcode];
  return { ...d, barcodes, pendingBarcode: "" };
}

/** The form's fields that can carry an error; `form` is for the whole form. */
export type SkuField =
  | "clientId"
  | "sku"
  | "name"
  | "barcodes"
  | "weightOz"
  | "lengthIn"
  | "widthIn"
  | "heightIn"
  | "handlingFlags"
  | "reorderLevel"
  | "safetyStock";
export type SkuErrors = Partial<Record<SkuField | "form", string>> & {
  /** The barcode in the list that the error is about. */
  barcodeIndex?: number;
};

const DIMENSION_ERROR = "Enter all three, each over 0 and up to 999.99.";
const STOCK_ERROR = "Enter a whole number from 0 to 1,000,000.";
export const FIELD_ERRORS: Record<SkuField, string> = {
  clientId: "Choose a client.",
  sku: `Enter a SKU of 1 to ${SKU_CODE_MAX} characters on one line.`,
  name: `Enter a name of 1 to ${SKU_NAME_MAX} characters on one line.`,
  barcodes: `Use up to ${SKU_BARCODES_MAX} different barcodes, each 1 to ${SKU_BARCODE_MAX} characters.`,
  weightOz: "Enter whole pounds and ounces with up to 2 decimals, over 0 and under 625 lb.",
  lengthIn: DIMENSION_ERROR,
  widthIn: DIMENSION_ERROR,
  heightIn: DIMENSION_ERROR,
  handlingFlags: "Choose from the list.",
  reorderLevel: STOCK_ERROR,
  safetyStock: STOCK_ERROR,
};

/** Issue paths (`barcodes.2`) as errors under the fields they name. */
function errorsAt(paths: readonly string[]): SkuErrors {
  const out: SkuErrors = {};
  for (const path of paths) {
    const [head = "", index] = path.split(".");
    if (!Object.hasOwn(FIELD_ERRORS, head)) continue;
    const field = head as SkuField;
    out[field] = FIELD_ERRORS[field];
    if (field === "barcodes" && index !== undefined) out.barcodeIndex ??= Number(index);
  }
  return out;
}

/** The draft's values as the API takes them, not checked yet. */
const valuesOf = (d: SkuDraft) => ({
  sku: d.sku,
  name: d.name,
  barcodes: d.barcodes,
  weightOz: joinWeight(d.pounds, d.ounces),
  lengthIn: typedNumber(d.lengthIn),
  widthIn: typedNumber(d.widthIn),
  heightIn: typedNumber(d.heightIn),
  handlingFlags: d.handlingFlags,
  reorderLevel: typedNumber(d.reorderLevel),
  // Left empty is none held back, the same as a product made without it.
  safetyStock: typedNumber(d.safetyStock) ?? 0,
});

const refused = (error: z.ZodError) => ({
  ok: false as const,
  errors: errorsAt(error.issues.map((i) => i.path.join("."))),
});

/** The body of a new product, checked with the API's own rule before the call. */
export function readNew(d: SkuDraft) {
  const parsed = skuCreateInputSchema.safeParse({ clientId: d.clientId, ...valuesOf(d) });
  return parsed.success ? { ok: true as const, body: parsed.data } : refused(parsed.error);
}

/** Equal, with a list compared as a set: order is not a change in barcodes or flags. */
const same = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((v) => b.includes(v))
    : Object.is(a, b);

const DIMENSION_KEYS = ["lengthIn", "widthIn", "heightIn"] as const;

/**
 * The body of an edit: only the fields that differ from `stored`, checked with the API's own
 * rule (AC-16). `stored` is the product the draft was filled from, never a newer answer. A
 * field the person left alone is neither checked nor sent, so it cannot undo someone else's
 * change, and an old value that a later rule refuses does not block a change to another
 * field. Empty when nothing differs.
 *
 * `unsure` holds the fields of an earlier save whose outcome is not known: the server may
 * hold those values now, so they are sent again even when they match `stored`.
 */
export function readEdit(stored: Sku, d: SkuDraft, unsure: ReadonlySet<string> = new Set()) {
  const now = valuesOf(d);
  const was = valuesOf(draftOf(stored));
  const keys = Object.keys(now) as (keyof typeof now)[];
  const touched = new Set<string>(keys.filter((k) => unsure.has(k) || !same(now[k], was[k])));
  // The three dimensions travel together.
  if (DIMENSION_KEYS.some((k) => touched.has(k))) DIMENSION_KEYS.forEach((k) => touched.add(k));
  if (touched.size === 0) return { ok: true as const, body: {} };
  const parsed = skuEditInputSchema.safeParse(
    Object.fromEntries(Object.entries(now).filter(([k]) => touched.has(k))),
  );
  if (!parsed.success) return refused(parsed.error);
  const { sku, name, ...rest } = parsed.data;
  // A space typed at either end is trimmed away, and then it is no change.
  const send = (k: "sku" | "name", v: string | undefined): v is string =>
    v !== undefined && (unsure.has(k) || v !== stored[k]);
  return {
    ok: true as const,
    body: {
      ...rest,
      ...(send("sku", sku) ? { sku } : {}),
      ...(send("name", name) ? { name } : {}),
    },
  };
}

/**
 * True when a save that failed may still have been done: no answer in time, a lost
 * connection, an answer that could not be read, or an error of the server's own. Any 4xx is
 * a plain no.
 */
export const outcomeUnknown = (error: unknown): boolean =>
  !(error instanceof ApiFailure) || error.status >= 500;

const issuesSchema = z.object({ issues: z.array(z.object({ path: z.string() })) });
const takenSchema = z.object({ index: z.number().int().min(0) });

/**
 * A refused save under the field it names (AC-15, AC-16): `422` by its issue paths, a taken
 * code under SKU, a taken barcode under Barcodes with its place in the list. The client's
 * own refusals show under Client on a new product; an edit has no such field, so they show
 * on the form, like anything else.
 */
export function saveErrors(error: unknown, sent: { barcodes: readonly string[]; isNew: boolean }) {
  const form = (): SkuErrors => ({ form: messageOf(error) });
  if (!(error instanceof ApiFailure)) return form();
  if (error.code === "SKU_CODE_TAKEN") {
    return { sku: "This client already has a product with this SKU." } satisfies SkuErrors;
  }
  if (error.code === "BARCODE_TAKEN") {
    const at = takenSchema.safeParse(error.details);
    const barcode = at.success ? sent.barcodes[at.data.index] : undefined;
    return {
      barcodes: barcode
        ? `${barcode} is already on another product of this client.`
        : "One of these is already on another product of this client.",
      ...(at.success ? { barcodeIndex: at.data.index } : {}),
    } satisfies SkuErrors;
  }
  if (sent.isNew && (error.code === "CLIENT_ARCHIVED" || error.code === "NOT_FOUND")) {
    return { clientId: messageOf(error) } satisfies SkuErrors;
  }
  if (error.code === "VALIDATION_FAILED") {
    const parsed = issuesSchema.safeParse(error.details);
    const errors = errorsAt(parsed.success ? parsed.data.issues.map((i) => i.path) : []);
    if (Object.keys(errors).length > 0) return errors;
  }
  return form();
}
