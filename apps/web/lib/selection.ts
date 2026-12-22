/**
 * Row selection for DataTable (spec 0008, AC-7), kept by row id so it survives
 * Previous and Next. The header checkbox acts on the current page only. Pure, so the
 * cap rules are unit tested without a browser.
 */

export type HeaderState = "none" | "some" | "all";

/** A row is disabled when the cap is reached and it is not one of the picks. */
export function rowLocked(selected: ReadonlySet<string>, id: string, max: number): boolean {
  return !selected.has(id) && selected.size >= max;
}

/** Picks or clears one row. At the cap a new pick changes nothing: the same set comes back. */
export function toggleRow(
  selected: ReadonlySet<string>,
  id: string,
  max: number,
): ReadonlySet<string> {
  const next = new Set(selected);
  if (next.has(id)) {
    next.delete(id);
    return next;
  }
  if (next.size >= max) return selected;
  next.add(id);
  return next;
}

/** What the header checkbox shows for this page. */
export function headerState(
  selected: ReadonlySet<string>,
  pageIds: readonly string[],
): HeaderState {
  const picked = pageIds.filter((id) => selected.has(id)).length;
  if (picked === 0) return "none";
  return picked === pageIds.length ? "all" : "some";
}

/**
 * The header checkbox: when the whole page is picked it clears this page's rows and
 * leaves other pages alone; otherwise it picks this page's unpicked rows from the top
 * until the cap.
 */
export function toggleHeader(
  selected: ReadonlySet<string>,
  pageIds: readonly string[],
  max: number,
): ReadonlySet<string> {
  const next = new Set(selected);
  if (pageIds.length > 0 && headerState(selected, pageIds) === "all") {
    for (const id of pageIds) next.delete(id);
    return next;
  }
  for (const id of pageIds) {
    if (next.size >= max) break;
    next.add(id);
  }
  return next;
}
