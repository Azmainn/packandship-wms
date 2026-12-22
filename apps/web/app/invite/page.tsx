"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import { Sheet, SheetTitle } from "@/components/app/sheet";
import { ErrorState } from "@/components/app/states";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/field";
import { api, ApiFailure, messageOf } from "@/lib/api";
import { forgetFragmentToken, useFragmentToken } from "@/lib/fragment-token";
import { useHydrated } from "@/lib/hydrated";
import { NewPasswordFields, readNewPassword } from "../new-password";

const previewSchema = z.object({ email: z.string(), orgName: z.string(), kind: z.string() });
const acceptSchema = z.object({ mfaSetupRequired: z.boolean() }).loose();
type Preview = z.infer<typeof previewSchema>;

type State =
  | { step: "loading" }
  | { step: "invalid" }
  | { step: "failed"; error: unknown }
  | { step: "ready"; preview: Preview };

/** The API's answers for a link that is dead (410) or no link at all (400, 422). */
const DEAD_LINK = new Set([400, 410, 422]);

/** Accept an invite or a two factor recovery link: choose a password, get signed in (AC-1). */
export default function InvitePage() {
  const router = useRouter();
  const token = useFragmentToken();
  const [loaded, setLoaded] = useState<State>({ step: "loading" });
  // A loaded form stays up while the app opens, though its link is used by then.
  const state: State = token === null && loaded.step !== "ready" ? { step: "invalid" } : loaded;
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  useEffect(() => {
    if (!token) return;
    api("/api/v1/invites/preview", { body: { token }, schema: previewSchema, readOnly: true })
      .then((preview) => setLoaded({ step: "ready", preview }))
      .catch((error: unknown) =>
        setLoaded(
          error instanceof ApiFailure && DEAD_LINK.has(error.status)
            ? { step: "invalid" }
            : { step: "failed", error },
        ),
      );
  }, [token, attempt]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (state.step !== "ready" || !token) return;
    const read = readNewPassword(new FormData(e.currentTarget));
    if ("error" in read) return setError(read.error);
    setBusy(true);
    setError("");
    try {
      const res = await api("/api/v1/invites/accept", {
        body: { token, password: read.password },
        schema: acceptSchema,
        unsure:
          "No answer came back. Try to sign in with this password. If that doesn't work, open the link in your email again.",
      });
      forgetFragmentToken();
      router.replace(res.mfaSetupRequired ? "/account/security" : "/");
      router.refresh();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  if (state.step === "loading") return null;
  if (state.step === "failed") {
    return (
      <main className="px-4 py-16">
        <Sheet size="narrow">
          <SheetTitle eyebrow="Invite">Your invite could not be loaded</SheetTitle>
          <ErrorState
            title="Try again in a moment"
            error={state.error}
            onRetry={() => {
              setLoaded({ step: "loading" });
              setAttempt((n) => n + 1);
            }}
          />
        </Sheet>
      </main>
    );
  }
  if (state.step === "invalid") {
    return (
      <main className="px-4 py-16">
        <Sheet size="narrow">
          <SheetTitle eyebrow="Invite">This link doesn&apos;t work</SheetTitle>
          <div className="grid gap-4 text-sm">
            <p>
              It may have expired, been replaced by a newer email, or been used already. Ask the
              person who invited you to send it again.
            </p>
            <Link href="/sign-in" className="w-fit underline underline-offset-4">
              Go to sign in
            </Link>
          </div>
        </Sheet>
      </main>
    );
  }
  const recovery = state.preview.kind === "recovery";
  return (
    <main className="px-4 py-16">
      <Sheet size="narrow">
        <SheetTitle eyebrow={state.preview.orgName}>
          {recovery ? "Set up your account again" : "Join Pack&Ship"}
        </SheetTitle>
        <p className="-mt-2 mb-6 text-sm text-muted-foreground">{state.preview.email}</p>
        <form method="post" className="grid gap-4" onSubmit={(e) => void onSubmit(e)}>
          <FormError>{error}</FormError>
          <NewPasswordFields />
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <Button variant="primary" type="submit" loading={busy} disabled={!hydrated}>
              {recovery ? "Save and continue" : "Create account"}
            </Button>
          </div>
        </form>
      </Sheet>
    </main>
  );
}
