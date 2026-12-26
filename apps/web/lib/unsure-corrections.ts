"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

const KEY = ["stock-corrections-unsure"] as const;
/** Per product the keys of its open saves, the oldest first. */
type OpenSaves = ReadonlyMap<string, readonly string[]>;
const NONE: OpenSaves = new Map();

/** A save that went through ends the ones started before it too: this one was entered knowing them. */
export const openAfterSaved = (keys: readonly string[], key: string): readonly string[] =>
  keys.slice(keys.indexOf(key) + 1);

/**
 * The products with a correction that has no clear answer: it may have been saved, and a new
 * form has a new key, so entering it again could save it twice. A save counts from the moment
 * it starts, since Back can take the form away while it runs, and until its clear answer. Each
 * one is kept by its key, so the answer to one says nothing about another. The history cannot
 * settle it: a movement does not say which request made it, and one that is not there yet may
 * still come.
 *
 * Kept in this tab's memory, not in the drawer, because Back takes the drawer away. It does not
 * outlive a reload or signing out, and a second tab does not know it. A page that loads afresh
 * reads the history afresh too.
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
  // As it is now, also for a form that is no longer on screen.
  const read = () => queryClient.getQueryData<OpenSaves>(KEY) ?? NONE;
  const keysOf = (skuId: string) => read().get(skuId) ?? [];
  const write = (skuId: string, keys: readonly string[]) => {
    const next = new Map(read());
    if (keys.length > 0) next.set(skuId, keys);
    else next.delete(skuId);
    queryClient.setQueryData<OpenSaves>(KEY, next);
  };
  return {
    has: (skuId: string) => data.has(skuId),
    /** Whether another save than this one is still open. */
    hasOther: (skuId: string, key: string) => keysOf(skuId).some((k) => k !== key),
    /** The save started, or ended with no clear answer. */
    open: (skuId: string, key: string) => {
      if (!keysOf(skuId).includes(key)) write(skuId, [...keysOf(skuId), key]);
    },
    /** A clear no: nothing of this save was kept. */
    refused: (skuId: string, key: string) =>
      write(
        skuId,
        keysOf(skuId).filter((k) => k !== key),
      ),
    saved: (skuId: string, key: string) => write(skuId, openAfterSaved(keysOf(skuId), key)),
  };
}
