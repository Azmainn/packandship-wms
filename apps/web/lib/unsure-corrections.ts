"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

const KEY = ["stock-corrections-unsure"] as const;
const NONE: ReadonlySet<string> = new Set();

/**
 * The products whose last correction got no clear answer: it may have been saved, and a new
 * form has a new key, so entering it again could save it twice. Kept with the person's other
 * data in the browser and not in the drawer, because Back takes the drawer away. It stays
 * until the next clear answer. The history cannot settle it: a movement does not say which
 * request made it, and one that is not there yet may still come.
 */
export function useUnsureCorrections() {
  const queryClient = useQueryClient();
  // Never asked from a server: the query is only the place, and tells every reader.
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: () => NONE,
    initialData: NONE,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const read = () => queryClient.getQueryData<ReadonlySet<string>>(KEY) ?? NONE;
  return {
    has: (skuId: string) => data.has(skuId),
    /** As it is now, also for a form that is no longer on screen. */
    now: (skuId: string) => read().has(skuId),
    set: (skuId: string, unsure: boolean) => {
      const next = new Set(read());
      if (unsure) next.add(skuId);
      else next.delete(skuId);
      queryClient.setQueryData<ReadonlySet<string>>(KEY, next);
    },
  };
}
