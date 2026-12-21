"use client";

import { useRouter } from "next/navigation";
import { z } from "zod";
import { api } from "../lib/api";

export function SignOutButton() {
  const router = useRouter();
  async function signOut() {
    await api("/api/auth/sign-out", { body: {}, schema: z.unknown() }).catch(() => undefined);
    router.replace("/sign-in");
    router.refresh();
  }
  return (
    <button type="button" onClick={() => void signOut()}>
      Sign out
    </button>
  );
}
