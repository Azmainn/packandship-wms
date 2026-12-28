import { type NormalizedShipTo, normalizeShipTo } from "../orders/address";
import type { ImportField, ImportMapping } from "./columns";
import { countryCode } from "./countries";
import { unguardCell } from "./csv";

/** Why a row of an order file can't be read (spec 0025 AC-3, AC-5). */
export const IMPORT_ROW_ERRORS = [
  "REFERENCE_MISSING",
  "SKU_MISSING",
  "QUANTITY_MISSING",
  "QUANTITY_INVALID",
  "COUNTRY_UNKNOWN",
  "DATE_INVALID",
  "VALUE_TOO_LONG",
  "TOO_MANY_CELLS",
  "TOO_MANY_LINES",
  "ROWS_DISAGREE",
  "ORDER_HAS_ERRORS",
] as const;
export type ImportRowError = (typeof IMPORT_ROW_ERRORS)[number];

/** How each reads, in the error file and on the screen. The only such map. */
export const IMPORT_ROW_ERROR_LABELS: Record<ImportRowError, string> = {
  REFERENCE_MISSING: "The order reference is missing",
  SKU_MISSING: "The SKU code is missing",
  QUANTITY_MISSING: "The quantity is missing",
  QUANTITY_INVALID: "The quantity is not a whole number from 1 to 100,000",
  COUNTRY_UNKNOWN: "The country is not a two letter code or an English name we know",
  DATE_INVALID: "The placed date is not a date we can read (use YYYY-MM-DD or MM/DD/YYYY)",
  VALUE_TOO_LONG: "A value is too long",
  TOO_MANY_CELLS:
    "The row has more cells than the header (put a value that holds a comma in quotes)",
  TOO_MANY_LINES: "The order has more than 500 lines",
  ROWS_DISAGREE: "The rows of this order have different addresses",
  ORDER_HAS_ERRORS: "Another row of this order can't be read",
};

export interface ImportCells {
  rowNo: number;
  cells: readonly string[];
}

/** One row as its columns say it. */
export interface ImportRow {
  rowNo: number;
  reference: string | null;
  sku: string | null;
  /** Null when it is missing or no whole number. Its range is checked with the whole order. */
  quantity: number | null;
  title: string | null;
  shipTo: NormalizedShipTo;
  placedAt: Date | null;
  service: string | null;
  tags: string[];
  errors: ImportRowError[];
}

/** The rows of one order. */
export interface ImportGroup {
  /** Null for a row that names no order; it stands alone. */
  reference: string | null;
  rows: ImportRow[];
}

/** Marks that show nothing and come along when a cell is pasted; one would hide a repeat. */
const UNSEEN = /[\u00ad\u200b\u2060\ufeff]/g;
const clean = (cell: string | undefined): string | null =>
  unguardCell((cell ?? "").replace(UNSEEN, "").trim()).trim() || null;

const DATE =
  /^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2}))(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?: ?([AP]M))?(?: ?(Z|UTC|[+-]\d{2}:?\d{2}))?)?$/i;

/**
 * A date as `YYYY-MM-DD` or, the US way, `MM/DD/YYYY`, with or without a time; undefined when
 * it is none. A date alone is noon UTC, so it reads as the same day all over the US. A time
 * without a zone is UTC.
 */
export function readPlacedDate(text: string): Date | undefined {
  const m = DATE.exec(text);
  if (!m) return undefined;
  const year = Number(m[1] ?? (m[6]!.length === 2 ? `20${m[6]}` : m[6]));
  const month = Number(m[2] ?? m[4]);
  const day = Number(m[3] ?? m[5]);
  let hour = m[7] === undefined ? 12 : Number(m[7]);
  const minute = Number(m[8] ?? 0);
  const second = Number(m[9] ?? 0);
  const half = m[10]?.toUpperCase();
  if (half && (hour < 1 || hour > 12)) return undefined;
  if (half) hour = (hour % 12) + (half === "PM" ? 12 : 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  // JavaScript rolls 30 February over to March.
  const same =
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    minute < 60 &&
    second < 60;
  if (!same) return undefined;
  const zone = /^([+-])(\d{2}):?(\d{2})$/.exec(m[11] ?? "");
  if (!zone) return date;
  const minutes = Number(zone[2]) * 60 + Number(zone[3]);
  return new Date(date.getTime() - (zone[1] === "-" ? -1 : 1) * minutes * 60_000);
}

function readRow(
  { rowNo, cells }: ImportCells,
  mapping: ImportMapping,
  file: { columns: number; warehouseCountry: string },
): ImportRow {
  const value = (field: ImportField) => {
    const column = mapping[field];
    return column === undefined ? null : clean(cells[column]);
  };
  const errors: ImportRowError[] = [];
  const reference = value("reference");
  if (!reference) errors.push("REFERENCE_MISSING");
  const sku = value("sku");
  if (!sku) errors.push("SKU_MISSING");

  const count = value("quantity");
  // `2.0` is how some spreadsheets write a whole number.
  const quantity = count && /^\d+(?:\.0+)?$/.test(count) ? Number(count) : null;
  if (!count) errors.push("QUANTITY_MISSING");
  else if (quantity === null) errors.push("QUANTITY_INVALID");

  const countryText = value("country");
  const country = countryText ? countryCode(countryText) : file.warehouseCountry;
  if (!country) errors.push("COUNTRY_UNKNOWN");

  const dateText = value("placedDate");
  const placedAt = dateText ? readPlacedDate(dateText) : null;
  if (placedAt === undefined) errors.push("DATE_INVALID");

  // A value with a comma and no quotes moves every value after it one column on.
  if (cells.slice(file.columns).some((cell) => clean(cell))) errors.push("TOO_MANY_CELLS");

  return {
    rowNo,
    reference,
    sku,
    quantity,
    title: value("title"),
    shipTo: normalizeShipTo({
      name: value("name"),
      company: value("company"),
      address1: value("address1"),
      address2: value("address2"),
      city: value("city"),
      region: value("region"),
      postalCode: value("postalCode"),
      country,
      email: value("email"),
      phone: value("phone"),
    }),
    placedAt: placedAt ?? null,
    service: value("service"),
    tags: [
      ...new Set(
        (value("tags") ?? "")
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      ),
    ],
    errors,
  };
}

/**
 * The rows of a file as orders, in the file's order (spec 0025 AC-3): the rows with one
 * reference are one order. They must agree on every address field, else each of them says so.
 */
export function groupImportRows(
  rows: readonly ImportCells[],
  mapping: ImportMapping,
  file: {
    /** How many columns the header has. */
    columns: number;
    warehouseCountry: string;
  },
): ImportGroup[] {
  const groups: ImportGroup[] = [];
  const byReference = new Map<string, ImportGroup>();
  for (const cells of rows) {
    const row = readRow(cells, mapping, file);
    const known = row.reference === null ? undefined : byReference.get(row.reference);
    if (known) {
      known.rows.push(row);
      continue;
    }
    const group = { reference: row.reference, rows: [row] };
    groups.push(group);
    if (row.reference !== null) byReference.set(row.reference, group);
  }
  for (const { rows: own } of groups) {
    const [first] = own;
    const differs = own.some((row) =>
      Object.entries(row.shipTo).some(
        ([field, value]) => value !== first!.shipTo[field as keyof NormalizedShipTo],
      ),
    );
    if (differs) for (const row of own) row.errors.push("ROWS_DISAGREE");
  }
  return groups;
}

/**
 * The reasons of each row of one order once any of them can't be read. The good rows wait with
 * the bad one: an order made without it would ship short, and its reference would then be taken.
 */
export const orderErrors = (rows: readonly ImportRowError[][]): ImportRowError[][] =>
  rows.map((errors) => (errors.length > 0 ? [...new Set(errors)] : ["ORDER_HAS_ERRORS"]));
