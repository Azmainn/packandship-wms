"use client";

import Link from "next/link";
import { useHydrated } from "../../lib/hydrated";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { api, messageOf } from "../../lib/api";
import { useFragmentToken } from "../../lib/fragment-token";
import { NewPasswordFields, readNewPassword } from "../new-password";
import { ErrorText, Sheet } from "../ui";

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
      });
      setDone(true);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (token === undefined) return null;
  if (token === null) {
    return (
      <Sheet label="Password" title="This link doesn't work">
        <p>Ask for a new link and use the newest email.</p>
        <Link href="/forgot-password">Send a new link</Link>
      </Sheet>
    );
  }
  if (done) {
    return (
      <Sheet label="Password" title="Password changed">
        <p>You were signed out everywhere. Sign in with your new password.</p>
        <Link href="/sign-in">Sign in</Link>
      </Sheet>
    );
  }
  return (
    <Sheet label="Password" title="Set a new password">
      <form method="post" onSubmit={(e) => void onSubmit(e)}>
        <ErrorText>{error}</ErrorText>
        <NewPasswordFields />
        <button className="primary" type="submit" disabled={busy || !hydrated}>
          Save password
        </button>
      </form>
    </Sheet>
  );
}
