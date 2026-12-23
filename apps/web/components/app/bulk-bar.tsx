"use client";

import { type ReactNode, useEffect } from "react";
import { Button } from "@/components/ui/button";

/**
 * The bulk bar (spec 0008, AC-7): only when at least one row is picked, fixed to the
 * bottom of the window in line with the frame, with the count across every page and
 * Clear. While it shows, the page reserves its height (`data-bulk-bar` on <html> sets
 * scroll padding and a bottom padding in globals.css), so it never covers the focused
 * row. It keeps one line: on a phone, actions that do not fit scroll sideways inside it.
 */
function BulkBar({
  count,
  noun = ["row", "rows"],
  onClear,
  children,
}: {
  count: number;
  noun?: readonly [string, string];
  onClear: () => void;
  /** The bulk actions. */
  children?: ReactNode;
}) {
  const shown = count > 0;
  useEffect(() => {
    if (!shown) return;
    const root = document.documentElement;
    root.dataset.bulkBar = "";
    return () => {
      delete root.dataset.bulkBar;
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <div
      data-slot="bulk-bar"
      role="region"
      aria-label="Selection"
      className="fixed right-0 bottom-0 left-(--shell-inset) z-40 flex h-(--bulk-bar-h) items-center gap-3 overflow-x-auto border-t border-sheet-line bg-card px-4 md:right-2"
    >
      <p aria-live="polite" className="shrink-0 text-sm font-medium tabular-nums">
        {count} {count === 1 ? noun[0] : noun[1]} selected
      </p>
      <Button variant="ghost" size="sm" onClick={onClear}>
        Clear
      </Button>
      <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

export { BulkBar };
