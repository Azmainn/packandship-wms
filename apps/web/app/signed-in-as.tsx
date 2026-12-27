"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { checkPerson, signedInAsMark, wasStartedAfresh } from "@/lib/signed-in-as";

/**
 * Marks the page with the person it was drawn for (`lib/signed-in-as.ts`), and asks who is
 * signed in each time somebody comes back to it. For someone else the page starts afresh. The
 * same person after a new sign in, or nobody, changes nothing.
 */
export function SignedInAs({ id }: { id: string }) {
  useEffect(() => {
    // After this tick, for the Toaster has to be there to hear it.
    const saying = setTimeout(() => {
      if (wasStartedAfresh()) {
        toast.info("Someone else signed in on this computer, so this page was reloaded.", {
          duration: 10_000,
        });
      }
    });
    let asking = false;
    const ask = () => {
      if (asking || document.visibilityState === "hidden") return;
      asking = true;
      void checkPerson().finally(() => (asking = false));
    };
    window.addEventListener("focus", ask);
    // Also when Back brings a kept page to life.
    const revived = (e: PageTransitionEvent) => {
      if (e.persisted) ask();
    };
    window.addEventListener("pageshow", revived);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearTimeout(saying);
      window.removeEventListener("focus", ask);
      window.removeEventListener("pageshow", revived);
      document.removeEventListener("visibilitychange", ask);
    };
  }, []);
  return <span hidden {...signedInAsMark(id)} />;
}
