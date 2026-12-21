"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => undefined;

/**
 * False in the server HTML, true once React runs in the browser. Forms keep their
 * submit button disabled until then: a submit before that would be a plain browser
 * GET that puts the email (or password) in the address bar.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
