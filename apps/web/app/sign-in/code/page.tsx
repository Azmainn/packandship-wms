"use client";

import { useRouter } from "next/navigation";
import { useHydrated } from "../../../lib/hydrated";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { api, messageOf, formText } from "../../../lib/api";
import { ErrorText, Field, Sheet } from "../../ui";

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
    <Sheet label="Two factor" title={backup ? "Enter a backup code" : "Enter your code"}>
      <form method="post" onSubmit={(e) => void onSubmit(e)}>
        <ErrorText>{error}</ErrorText>
        <Field
          key={backup ? "backup" : "totp"}
          label={backup ? "Backup code" : "Six digit code from your authenticator app"}
          name="code"
          autoComplete="one-time-code"
          inputMode={backup ? "text" : "numeric"}
          autoFocus
          required
        />
        <div className="row">
          <button className="primary" type="submit" disabled={busy || !hydrated}>
            Continue
          </button>
          <button type="button" className="link" onClick={() => setBackup(!backup)}>
            {backup ? "Use the authenticator app" : "Use a backup code"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
