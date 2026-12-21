/**
 * Filter bar rules (spec 0008, AC-9). A page passes each filter with its current value
 * and its default; a filter is active when the two differ. Pure.
 */

export type FilterValue = string | readonly string[];

export type FilterDef = {
  id: string;
  label: string;
  /** Primary filters show in the bar; the rest sit behind More filters. */
  primary: boolean;
  value: FilterValue;
  defaultValue: FilterValue;
};

function same(a: FilterValue, b: FilterValue): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  // Order does not matter, repeats do: compare sorted copies.
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

export function isActive(filter: FilterDef): boolean {
  return !same(filter.value, filter.defaultValue);
}

/** How many filters behind More filters are active (the number on the button). */
export function moreActiveCount(filters: readonly FilterDef[]): number {
  return filters.filter((f) => !f.primary && isActive(f)).length;
}

export function anyActive(filters: readonly FilterDef[]): boolean {
  return filters.some(isActive);
}

/** Every filter's default, keyed by id (Clear all). */
export function defaults(filters: readonly FilterDef[]): Record<string, FilterValue> {
  return Object.fromEntries(filters.map((f) => [f.id, f.defaultValue]));
}

export const TIME_RANGES = [
  { value: "today", label: "Today" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "lifetime", label: "Lifetime" },
] as const;

export type TimeRangeValue = (typeof TIME_RANGES)[number]["value"];
