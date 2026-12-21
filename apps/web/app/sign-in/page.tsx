"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { Sheet, SheetTitle } from "@/components/app/sheet";
import { Button } from "@/components/ui/button";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, messageOf } from "@/lib/api";
import { useHydrated } from "@/lib/hydrated";

const signInSchema = z.object({ twoFactorRedirect: z.boolean().optional() }).loose();

export default function SignInPage() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const res = await api("/api/auth/sign-in/email", {
        body: { email: form.get("email"), password: form.get("password") },
        schema: signInSchema,
      });
      router.replace(res.twoFactorRedirect ? "/sign-in/code" : "/");
      router.refresh();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <main className="px-4 py-16">
      <Sheet size="narrow">
        <SheetTitle eyebrow="Pack&Ship">Sign in</SheetTitle>
        <form method="post" className="grid gap-4" onSubmit={(e) => void onSubmit(e)}>
          <FormError>{error}</FormError>
          <Field label="Email">
            {(control) => (
              <Input {...control} name="email" type="email" autoComplete="username" required />
            )}
          </Field>
          <Field label="Password">
            {(control) => (
              <Input
                {...control}
                name="password"
                type="password"
                autoComplete="current-password"
                required
              />
            )}
          </Field>
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <Button variant="primary" type="submit" loading={busy} disabled={!hydrated}>
              Sign in
            </Button>
            <Link href="/forgot-password" className="text-sm underline underline-offset-4">
              Forgot password?
            </Link>
          </div>
        </form>
      </Sheet>
    </main>
  );
}
