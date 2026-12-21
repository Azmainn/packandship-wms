"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { Sheet, SheetTitle } from "@/components/app/sheet";
import { Button } from "@/components/ui/button";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, messageOf, formText } from "@/lib/api";
import { useHydrated } from "@/lib/hydrated";

/** The second sign in step: a code from the authenticator app, or a backup code. */
export default function SignInCodePage() {
  const router = useRouter();
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = formText(new FormData(e.currentTarget), "code").trim();
    setBusy(true);
    setError("");
    try {
      await api(
        backup ? "/api/auth/two-factor/verify-backup-code" : "/api/auth/two-factor/verify-totp",
        {
          body: { code },
          schema: z.unknown(),
        },
      );
      router.replace("/");
      router.refresh();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <main className="px-4 py-16">
      <Sheet size="narrow">
        <SheetTitle eyebrow="Two factor">
          {backup ? "Enter a backup code" : "Enter your code"}
        </SheetTitle>
        <form method="post" className="grid gap-4" onSubmit={(e) => void onSubmit(e)}>
          <FormError>{error}</FormError>
          <Field
            key={backup ? "backup" : "totp"}
            label={backup ? "Backup code" : "Six digit code from your authenticator app"}
          >
            {(control) => (
              <Input
                {...control}
                name="code"
                autoComplete="one-time-code"
                inputMode={backup ? "text" : "numeric"}
                autoFocus
                required
              />
            )}
          </Field>
          <div className="mt-2 flex flex-wrap items-center gap-4">
            <Button variant="primary" type="submit" loading={busy} disabled={!hydrated}>
              Continue
            </Button>
            <button
              type="button"
              className="cursor-pointer text-sm underline underline-offset-4"
              onClick={() => setBackup(!backup)}
            >
              {backup ? "Use the authenticator app" : "Use a backup code"}
            </button>
          </div>
        </form>
      </Sheet>
    </main>
  );
}
