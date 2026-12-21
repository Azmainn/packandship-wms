"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { Sheet, SheetTitle } from "@/components/app/sheet";
import { Button } from "@/components/ui/button";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, messageOf } from "@/lib/api";
import { useHydrated } from "@/lib/hydrated";

export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/auth/request-password-reset", {
        body: { email: new FormData(e.currentTarget).get("email") },
        schema: z.unknown(),
      });
      setSent(true);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <main className="px-4 py-16">
        <Sheet size="narrow">
          <SheetTitle eyebrow="Password">Check your email</SheetTitle>
          <div className="grid gap-4 text-sm">
            <p>
              If an account uses that address, we sent it a link to set a new password. The link
              works for 30 minutes.
            </p>
            <Link href="/sign-in" className="w-fit underline underline-offset-4">
              Back to sign in
            </Link>
          </div>
        </Sheet>
      </main>
    );
  }
  return (
    <main className="px-4 py-16">
      <Sheet size="narrow">
        <SheetTitle eyebrow="Password">Reset your password</SheetTitle>
        <form method="post" className="grid gap-4" onSubmit={(e) => void onSubmit(e)}>
          <FormError>{error}</FormError>
          <Field label="Email">
            {(control) => (
              <Input {...control} name="email" type="email" autoComplete="username" required />
            )}
          </Field>
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <Button variant="primary" type="submit" loading={busy} disabled={!hydrated}>
              Send reset link
            </Button>
          </div>
        </form>
      </Sheet>
    </main>
  );
}
