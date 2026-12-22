"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

/**
 * One query cache per signed in user. The app layout and the security page render this
 * with `key` set to the user's id, so when a different person signs in on the same tab (no reload)
 * React mounts a fresh cache and nothing the last user loaded (their clients, their
 * team) can show, even for a moment (rules 8 and 9).
 */
export function UserQueryScope({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
