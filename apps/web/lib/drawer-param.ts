"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect } from "react";

/**
 * Which drawer params were opened by a push in this tab. Module level, not a ref,
 * because a page often calls the hook twice (the list opens, the drawer closes) and
 * both must agree whether closing should go back over the pushed entry.
 */
const pushed = new Set<string>();

/**
 * The detail drawer's open state lives in one search param (spec 0008, AC-8), so a
 * link opens it and Back closes it. Opening pushes one history entry; closing goes
 * back over that entry, or replaces the URL when the drawer came from a link. Moving
 * from one open row to another replaces, so Back still closes the drawer.
 */
export function useDrawerParam(name: string) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const value = params.get(name);

  // Back (or any navigation) closed it: the pushed entry is gone.
  useEffect(() => {
    if (value === null) pushed.delete(name);
  }, [name, value]);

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
      if (value !== null) {
        router.replace(href(id), { scroll: false });
        return;
      }
      pushed.add(name);
      router.push(href(id), { scroll: false });
    },
    [href, name, router, value],
  );

  const close = useCallback(() => {
    if (pushed.has(name)) {
      pushed.delete(name);
      router.back();
    } else {
      router.replace(href(null), { scroll: false });
    }
  }, [href, name, router]);

  return { value, open, close, href };
}
