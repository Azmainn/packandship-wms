"use client";

import { useSyncExternalStore } from "react";

let taken: string | null = null;

/**
 * Takes the token from the URL fragment (`#t=…`) and removes it from the address
 * bar, so it never reaches a server log, the history or a Referer header. A later
 * read gives the same token until it is used or a new fragment arrives. Don't call
 * `router.refresh()` while such a page stays open: Next remembers the first URL and puts
 * the fragment back.
 */
function snapshot(): string | null {
  const t = new URLSearchParams(window.location.hash.slice(1)).get("t");
  if (t !== null) {
    taken = t.length >= 20 ? t : null;
    // Keep the router's own state: without it, Back to this page changes only the URL.
    const { pathname, search } = window.location;
    window.history.replaceState(window.history.state, "", pathname + search);
  }
  return taken;
}

/** Forgets the token once its link has been used, so going back doesn't offer it again. */
export function forgetFragmentToken(): void {
  taken = null;
}

const subscribe = () => () => undefined;

/** The link token: `undefined` while rendering on the server, `null` when missing. */
export function useFragmentToken(): string | null | undefined {
  return useSyncExternalStore(subscribe, snapshot, () => undefined);
}
