"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useHydrated } from "../../lib/hydrated";
import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import { api, messageOf } from "../../lib/api";
import { useFragmentToken } from "../../lib/fragment-token";
import { NewPasswordFields, readNewPassword } from "../new-password";
import { ErrorText, Sheet } from "../ui";

const previewSchema = z.object({ email: z.string(), orgName: z.string(), kind: z.string() });
const acceptSchema = z.object({ mfaSetupRequired: z.boolean() }).loose();
type Preview = z.infer<typeof previewSchema>;

type State = { step: "loading" } | { step: "invalid" } | { step: "ready"; preview: Preview };

/** Accept an invite or a two factor recovery link: choose a password, get signed in (AC-1). */
export default function InvitePage() {
  const router = useRouter();
  const token = useFragmentToken();
  const [loaded, setLoaded] = useState<State>({ step: "loading" });
  const state: State = token === null ? { step: "invalid" } : loaded;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  useEffect(() => {
    if (!token) return;
    api("/api/v1/invites/preview", { body: { token }, schema: previewSchema })
      .then((preview) => setLoaded({ step: "ready", preview }))
      .catch(() => setLoaded({ step: "invalid" }));
  }, [token]);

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
      });
      router.replace(res.mfaSetupRequired ? "/account/security" : "/");
      router.refresh();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  if (state.step === "loading") return null;
  if (state.step === "invalid") {
    return (
      <Sheet label="Invite" title="This link doesn't work">
        <p>
          It may have expired, been replaced by a newer email, or been used already. Ask the person
          who invited you to send it again.
        </p>
        <Link href="/sign-in">Go to sign in</Link>
      </Sheet>
    );
  }
  const recovery = state.preview.kind === "recovery";
  return (
    <Sheet
      label={state.preview.orgName}
      title={recovery ? "Set up your account again" : "Join Pack and Ship"}
    >
      <p className="muted">{state.preview.email}</p>
      <form method="post" onSubmit={(e) => void onSubmit(e)}>
        <ErrorText>{error}</ErrorText>
        <NewPasswordFields />
        <button className="primary" type="submit" disabled={busy || !hydrated}>
          {recovery ? "Save and continue" : "Create account"}
        </button>
      </form>
    </Sheet>
  );
}
