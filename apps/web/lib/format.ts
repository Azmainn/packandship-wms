/**
 * Pure display formatters (spec 0008, AC-24). Numbers in, text out: a page decides
 * what a missing value shows. Money is integer cents; weight is decimal ounces; dates
 * take the IANA time zone as an explicit input, so server and browser agree.
 */

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** `123456` → `$1,234.56`; `-500` → `-$5.00`. */
export function formatMoney(cents: number): string {
  if (!Number.isInteger(cents)) throw new RangeError(`money must be integer cents, got ${cents}`);
  // `-0` would read `-$0.00`.
  return usd.format(cents === 0 ? 0 : cents / 100);
}

/**
 * Ounces (decimal) → `1 lb 4 oz`. Rounds to 0.1 oz first, then splits into pounds
 * (16 oz) and ounces; a zero part is dropped, and zero shows `0 oz`.
 */
export function formatWeight(ounces: number): string {
  if (!Number.isFinite(ounces) || ounces < 0) {
    throw new RangeError(`weight must be a non-negative number of ounces, got ${ounces}`);
  }
  const tenths = Math.round(ounces * 10);
  const pounds = Math.floor(tenths / 160);
  const rest = (tenths % 160) / 10;
  const parts: string[] = [];
  if (pounds > 0) parts.push(`${pounds} lb`);
  if (rest > 0 || pounds === 0) parts.push(`${rest} oz`);
  return parts.join(" ");
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string, withTime: boolean): Intl.DateTimeFormat {
  const key = `${timeZone}|${withTime}`;
  let f = dateFormats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "numeric",
      ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
    });
    dateFormats.set(key, f);
  }
  return f;
}

function toDate(iso: string): Date {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new RangeError(`not a timestamp: ${iso}`);
  return d;
}

/** `2026-12-21T20:04:00Z` in `America/New_York` → `Dec 21, 2026`. */
export function formatDate(iso: string, timeZone: string): string {
  return formatter(timeZone, false).format(toDate(iso));
}

/** `2026-12-21T20:04:00Z` in `America/New_York` → `Dec 21, 2026, 3:04 PM`. */
export function formatDateTime(iso: string, timeZone: string): string {
  return formatter(timeZone, true).format(toDate(iso));
}
