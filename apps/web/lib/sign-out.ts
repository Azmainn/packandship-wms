"use client";

import { toast } from "sonner";
import { z } from "zod";
import { api } from "./api";
import { writeClientCookie } from "./context";
import { checkPerson } from "./signed-in-as";

/**
 * Sign out, the one way every button does it. Only when the server confirms: then
 * the client pick is cleared (spec 0008 AC-18) and the browser loads the sign in page
 * afresh, so nothing of this user stays in memory.
 * When the call fails the user stays where they are and is told, so nobody walks
 * away from a shared station believing they signed out.
 */
export async function signOut(): Promise<void> {
  // The session may be someone else's by now, and this would end theirs.
  const person = await checkPerson();
  if (person === "leaving") return;
  if (person === "unknown") {
    toast.error("Could not sign out. Try again.");
    return;
  }
  try {
    await api("/api/auth/sign-out", { body: {}, schema: z.unknown() });
  } catch {
    toast.error("Could not sign out. Try again.");
    return;
  }
  writeClientCookie(null);
  window.location.replace("/sign-in");
}
