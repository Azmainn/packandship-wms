"use client";

import Link from "next/link";
import { useHydrated } from "../../lib/hydrated";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { api, messageOf } from "../../lib/api";
import { ErrorText, Field, Sheet } from "../ui";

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
      <Sheet label="Password" title="Check your email">
        <p>
          If an account uses that address, we sent it a link to set a new password. The link works
          for 30 minutes.
        </p>
        <Link href="/sign-in">Back to sign in</Link>
      </Sheet>
    );
  }
  return (
    <Sheet label="Password" title="Reset your password">
      <form method="post" onSubmit={(e) => void onSubmit(e)}>
        <ErrorText>{error}</ErrorText>
        <Field label="Email" name="email" type="email" autoComplete="username" required />
        <button className="primary" type="submit" disabled={busy || !hydrated}>
          Send reset link
        </button>
      </form>
    </Sheet>
  );
}
