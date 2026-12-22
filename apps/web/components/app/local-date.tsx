"use client";

import { formatDate, formatDateTime } from "@/lib/format";
import { useHydrated } from "@/lib/hydrated";

/** A date (with the time, if asked) in the browser's time zone; empty until React runs, so server and browser agree. */
export function LocalDate({ iso, withTime = false }: { iso: string; withTime?: boolean }) {
  const hydrated = useHydrated();
  const format = withTime ? formatDateTime : formatDate;
  return (
    <span className="whitespace-nowrap">
      {hydrated ? format(iso, Intl.DateTimeFormat().resolvedOptions().timeZone) : ""}
    </span>
  );
}
