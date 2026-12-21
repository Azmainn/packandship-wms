"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useRef } from "react";

/**
 * The detail drawer's open state lives in one search param (spec 0008, AC-8), so a
 * link opens it and Back closes it. Opening pushes a history entry; closing goes back
 * over the entry it pushed, or replaces the URL when the drawer came from a link.
 */
export function useDrawerParam(name: string) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const pushed = useRef(false);
  const value = params.get(name);

  const href = useCallback(
    (next: string | null) => {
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
      // Moving from one open row to another replaces, so Back still closes the drawer.
      if (value !== null) {
        router.replace(href(id), { scroll: false });
        return;
      }
      pushed.current = true;
      router.push(href(id), { scroll: false });
    },
    [href, router, value],
  );

  const close = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      router.back();
    } else {
      router.replace(href(null), { scroll: false });
    }
  }, [href, router]);

  return { value, open, close, href };
}
