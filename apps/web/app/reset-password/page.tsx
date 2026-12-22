"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { Sheet, SheetTitle } from "@/components/app/sheet";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/field";
import { api, messageOf } from "@/lib/api";
import { forgetFragmentToken, useFragmentToken } from "@/lib/fragment-token";
import { useHydrated } from "@/lib/hydrated";
import { NewPasswordFields, readNewPassword } from "../new-password";

export default function ResetPasswordPage() {
  const token = useFragmentToken();
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const read = readNewPassword(new FormData(e.currentTarget));
    if ("error" in read) return setError(read.error);
    setBusy(true);
    setError("");
    try {
      await api("/api/auth/reset-password", {
        body: { token, newPassword: read.password },
        schema: z.unknown(),
        unsure:
          "No answer came back. Try to sign in with the new password. If that doesn't work, open the link in your email again.",
      });
      forgetFragmentToken();
      setDone(true);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <main className="px-4 py-16">
        <Sheet size="narrow">
          <SheetTitle eyebrow="Password">Password changed</SheetTitle>
          <div className="grid gap-4 text-sm">
            <p>You were signed out everywhere. Sign in with your new password.</p>
            <Link href="/sign-in" className="w-fit underline underline-offset-4">
              Sign in
            </Link>
          </div>
        </Sheet>
      </main>
    );
  }
  if (token === undefined) return null;
  if (token === null) {
    return (
      <main className="px-4 py-16">
        <Sheet size="narrow">
          <SheetTitle eyebrow="Password">This link doesn&apos;t work</SheetTitle>
          <div className="grid gap-4 text-sm">
            <p>Ask for a new link and use the newest email.</p>
            <Link href="/forgot-password" className="w-fit underline underline-offset-4">
              Send a new link
            </Link>
          </div>
        </Sheet>
      </main>
    );
  }
  return (
    <main className="px-4 py-16">
      <Sheet size="narrow">
        <SheetTitle eyebrow="Password">Set a new password</SheetTitle>
        <form method="post" className="grid gap-4" onSubmit={(e) => void onSubmit(e)}>
          <FormError>{error}</FormError>
          <NewPasswordFields />
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <Button variant="primary" type="submit" loading={busy} disabled={!hydrated}>
              Save password
            </Button>
          </div>
        </form>
      </Sheet>
    </main>
  );
}
