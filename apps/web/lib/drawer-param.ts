"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback } from "react";

/** The mark this hook leaves in the state of a history entry it pushed. */
const MARK = "pnsDrawer";

function markedFor(name: string): boolean {
  const state: unknown = window.history.state;
  return (
    typeof state === "object" && state !== null && (state as Record<string, unknown>)[MARK] === name
  );
}

/**
 * The detail drawer's open state lives in one search param (spec 0008, AC-8), so a
 * link opens it and Back closes it. Opening pushes one history entry; closing goes
 * back over that entry, or replaces the URL when the drawer came from a link. Moving
 * from one open row to another replaces, so Back still closes the drawer.
 *
 * Whether this hook pushed the current entry is written into that entry's own state
 * (Next.js keeps native `pushState` and `replaceState` in step with its router and
 * `useSearchParams`). So every call of the hook agrees, and the mark comes back with
 * the entry on Back and Forward: open, Back, Forward, close still goes back.
 */
export function useDrawerParam(name: string) {
  const pathname = usePathname();
  const params = useSearchParams();
  const value = params.get(name);

  const href = useCallback(
    (next: string | null): string => {
      const p = new URLSearchParams(params.toString());
      if (next === null) p.delete(name);
      else p.set(name, next);
      const q = p.toString();
      return q ? `${pathname}?${q}` : pathname;
    },
    [name, params, pathname],
  );

  const open = useCallback(
    (id: string) => {
      if (value !== null) {
        // Keep whatever mark the open entry has.
        window.history.replaceState(markedFor(name) ? { [MARK]: name } : null, "", href(id));
        return;
      }
      window.history.pushState({ [MARK]: name }, "", href(id));
    },
    [href, name, value],
  );

  const close = useCallback(() => {
    if (markedFor(name)) window.history.back();
    else window.history.replaceState(null, "", href(null));
  }, [href, name]);

  return { value, href, open, close };
}
