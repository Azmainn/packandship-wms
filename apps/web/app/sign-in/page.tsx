"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useHydrated } from "../../lib/hydrated";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { api, messageOf } from "../../lib/api";
import { ErrorText, Field, Sheet } from "../ui";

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
    <Sheet label="Pack and Ship" title="Sign in">
      <form method="post" onSubmit={(e) => void onSubmit(e)}>
        <ErrorText>{error}</ErrorText>
        <Field label="Email" name="email" type="email" autoComplete="username" required />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
        <div className="row">
          <button className="primary" type="submit" disabled={busy || !hydrated}>
            Sign in
          </button>
          <Link href="/forgot-password" className="muted">
            Forgot password?
          </Link>
        </div>
      </form>
    </Sheet>
  );
}
