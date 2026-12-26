"use client";

import { useCallback, useSyncExternalStore } from "react";
import { CLIENT_COOKIE, readCookie, writeClientCookie } from "@/lib/context";

const EVENT = "pns-client-change";

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  // Another tab may have changed the cookie, and that sends no event: look on coming back.
  window.addEventListener("focus", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("focus", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

/**
 * The client picked on this device (cookie `pns_client`), as stored. Use
 * `selectedClientId` from `lib/context.ts` to accept it only when it is in the
 * caller's list. Null on the server and before hydration.
 */
export function useClientPick(): [string | null, (id: string | null) => void] {
  const stored = useSyncExternalStore(
    subscribe,
    () => readCookie(CLIENT_COOKIE),
    () => null,
  );
  const set = useCallback((id: string | null) => {
    writeClientCookie(id);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [stored, set];
}
