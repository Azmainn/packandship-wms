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
