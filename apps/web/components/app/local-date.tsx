"use client";

import { formatDate } from "@/lib/format";
import { useHydrated } from "@/lib/hydrated";

/** A date in the browser's time zone; empty until React runs, so server and browser agree. */
export function LocalDate({ iso }: { iso: string }) {
  const hydrated = useHydrated();
  return (
    <span className="whitespace-nowrap">
      {hydrated ? formatDate(iso, Intl.DateTimeFormat().resolvedOptions().timeZone) : ""}
    </span>
  );
}
