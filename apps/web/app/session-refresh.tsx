"use client";

import { useEffect } from "react";

/**
 * Server components read the session but can't pass a renewed cookie on to the
 * browser. One browser call per page load lets Better Auth send it, so an active
 * client's 7 day session keeps sliding (spec 0004).
 */
export function SessionRefresh() {
  useEffect(() => {
    void fetch("/api/auth/get-session", { credentials: "same-origin", cache: "no-store" }).catch(
      () => undefined,
    );
  }, []);
  return null;
}
