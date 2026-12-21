"use client";

import { useHydrated } from "../../../lib/hydrated";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { api, messageOf, formText } from "../../../lib/api";
import { NewPasswordFields, readNewPassword } from "../../new-password";
import { ErrorText, Field } from "../../ui";

const enableSchema = z.object({ totpURI: z.string(), backupCodes: z.array(z.string()) });
const codesSchema = z.object({ backupCodes: z.array(z.string()) });

type Setup = { qr: string; secret: string; backupCodes: string[] };

function BackupCodes({ codes }: { codes: string[] }) {
  return (
    <>
      <p>Keep these backup codes somewhere safe. Each one works once, if you lose your phone.</p>
      <div className="codes" data-testid="backup-codes">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
    </>
  );
}

/** Set up two factor (QR, then a first code), or make new backup codes. */
export function TwoFactor({ enabled, required }: { enabled: boolean; required: boolean }) {
  const router = useRouter();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const password = (e: FormEvent<HTMLFormElement>) =>
    formText(new FormData(e.currentTarget), "password");

  function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const pw = password(e);
    void run(async () => {
      const res = await api("/api/auth/two-factor/enable", {
        body: { password: pw },
        schema: enableSchema,
      });
      // The QR is drawn here in the browser: the secret never goes to another service.
      const qr = await QRCode.toDataURL(res.totpURI, { margin: 1, width: 192 });
      const secret = new URL(res.totpURI).searchParams.get("secret") ?? "";
      setSetup({ qr, secret, backupCodes: res.backupCodes });
    });
  }

  function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = formText(new FormData(e.currentTarget), "code").trim();
    void run(async () => {
      await api("/api/auth/two-factor/verify-totp", { body: { code }, schema: z.unknown() });
      toast.success("Two factor is on");
      setSetup(null);
      router.refresh();
    });
  }

  function newCodes(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const pw = password(e);
    void run(async () => {
      const res = await api("/api/auth/two-factor/generate-backup-codes", {
        body: { password: pw },
        schema: codesSchema,
      });
      setCodes(res.backupCodes);
      toast.success("New backup codes made. The old ones no longer work.");
    });
  }

  function turnOff(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const pw = password(e);
    void run(async () => {
      await api("/api/auth/two-factor/disable", { body: { password: pw }, schema: z.unknown() });
      toast.success("Two factor is off");
      router.refresh();
    });
  }

  if (enabled) {
    return (
      <section>
        <h2>Two factor</h2>
        <p>
          <span className="pill">On</span> You enter a code from your authenticator app at every
          sign in.
        </p>
        <ErrorText>{error}</ErrorText>
        {codes && <BackupCodes codes={codes} />}
        <form method="post" onSubmit={newCodes}>
          <Field
            label="Password, to make new backup codes"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
          <button type="submit" disabled={busy || !hydrated}>
            New backup codes
          </button>
        </form>
        {!required && (
          <form method="post" onSubmit={turnOff} style={{ marginTop: 16 }}>
            <Field
              label="Password, to turn two factor off"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
            <button type="submit" disabled={busy || !hydrated}>
              Turn off
            </button>
          </form>
        )}
      </section>
    );
  }

  if (setup) {
    return (
      <section>
        <h2>Two factor</h2>
        <p>Scan this with your authenticator app, then type the six digit code it shows.</p>
        {/* eslint-disable-next-line @next/next/no-img-element -- a data URL drawn in the browser */}
        <img src={setup.qr} alt="QR code for your authenticator app" width={192} height={192} />
        <p className="muted">
          Can&apos;t scan? Enter this key: <code data-testid="totp-secret">{setup.secret}</code>
        </p>
        <BackupCodes codes={setup.backupCodes} />
        <form method="post" onSubmit={confirm} style={{ marginTop: 16 }}>
          <ErrorText>{error}</ErrorText>
          <Field
            label="Six digit code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
          />
          <button className="primary" type="submit" disabled={busy || !hydrated}>
            Turn on two factor
          </button>
        </form>
      </section>
    );
  }

  return (
    <section>
      <h2>Two factor</h2>
      <p>
        <span className="pill">Off</span> {required ? "Required for your role." : "Recommended."}
      </p>
      <form method="post" onSubmit={start}>
        <ErrorText>{error}</ErrorText>
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
        <button className="primary" type="submit" disabled={busy || !hydrated}>
          Set up two factor
        </button>
      </form>
    </section>
  );
}

/** Change password; the API ends every other session (spec 0004). */
export function ChangePassword() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    const read = readNewPassword(form);
    if ("error" in read) return setError(read.error);
    setBusy(true);
    setError("");
    try {
      await api("/api/auth/change-password", {
        body: { currentPassword: form.get("current"), newPassword: read.password },
        schema: z.unknown(),
      });
      formEl.reset();
      toast.success("Password changed. Other devices were signed out.");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Password</h2>
      <form method="post" onSubmit={(e) => void onSubmit(e)}>
        <ErrorText>{error}</ErrorText>
        <Field
          label="Current password"
          name="current"
          type="password"
          autoComplete="current-password"
          required
        />
        <NewPasswordFields />
        <button type="submit" disabled={busy || !hydrated}>
          Change password
        </button>
      </form>
    </section>
  );
}
