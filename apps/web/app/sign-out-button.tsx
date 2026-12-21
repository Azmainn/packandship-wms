"use client";

import { useRouter } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { writeClientCookie } from "@/lib/context";

export function SignOutButton() {
  const router = useRouter();
  async function signOut() {
    await api("/api/auth/sign-out", { body: {}, schema: z.unknown() }).catch(() => undefined);
    writeClientCookie(null); // the client pick is cleared at sign out (spec 0008 AC-18)
    router.replace("/sign-in");
    router.refresh();
  }
  return <Button onClick={() => void signOut()}>Sign out</Button>;
}
