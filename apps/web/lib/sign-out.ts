"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { api } from "./api";
import { writeClientCookie } from "./context";

/**
 * Sign out, the one way every button does it. Only when the server confirms: then
 * the cached answers are dropped, the client pick is cleared (spec 0008 AC-18) and
 * the browser loads the sign in page afresh, so nothing of this user stays in memory.
 * When the call fails the user stays where they are and is told, so nobody walks
 * away from a shared station believing they signed out.
 */
export function useSignOut(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    try {
      await api("/api/auth/sign-out", { body: {}, schema: z.unknown() });
    } catch {
      toast.error("Could not sign out. Try again.");
      return;
    }
    queryClient.clear();
    writeClientCookie(null);
    window.location.replace("/sign-in");
  }, [queryClient]);
}
