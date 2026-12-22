"use client";

import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tag } from "@/components/ui/tag";
import { api, messageOf, formText } from "@/lib/api";
import { useHydrated } from "@/lib/hydrated";
import { NewPasswordFields, readNewPassword } from "../../new-password";

const enableSchema = z.object({ totpURI: z.string(), backupCodes: z.array(z.string()) });
const codesSchema = z.object({ backupCodes: z.array(z.string()) });

type Setup = { qr: string; secret: string; backupCodes: string[] };

/** One titled part of the security sheet, set off from the one before by a thin line. */
export function SecuritySection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-4 border-t border-border pt-6 text-sm">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** A password field for a form that confirms a change with the current password. */
function PasswordField({ label, name = "password" }: { label: string; name?: string }) {
  return (
    <Field label={label}>
      {(control) => (
        <Input {...control} name={name} type="password" autoComplete="current-password" required />
      )}
    </Field>
  );
}

/** A form's actions, under its fields. */
function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-2 flex flex-wrap items-center gap-4">{children}</div>;
}

const formClass = "grid max-w-105 gap-4";

function BackupCodes({ codes }: { codes: string[] }) {
  return (
    <div className="grid gap-3">
      <p>Keep these backup codes somewhere safe. Each one works once, if you lose your phone.</p>
      <div
        className="grid w-fit grid-cols-2 gap-x-6 gap-y-2 rounded-control bg-secondary px-4 py-3 font-mono text-sm"
        data-testid="backup-codes"
      >
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
    </div>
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
      setCodes(null);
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
      setCodes(null); // they no longer work
      toast.success("Two factor is off");
      router.refresh();
    });
  }

  if (enabled) {
    return (
      <SecuritySection title="Two factor">
        <p className="flex flex-wrap items-center gap-2">
          <Tag>On</Tag> You enter a code from your authenticator app at every sign in.
        </p>
        <FormError>{error}</FormError>
        {codes && <BackupCodes codes={codes} />}
        <form method="post" className={formClass} onSubmit={newCodes}>
          <PasswordField label="Password, to make new backup codes" />
          <Actions>
            <Button type="submit" loading={busy} disabled={!hydrated}>
              New backup codes
            </Button>
          </Actions>
        </form>
        {!required && (
          <form method="post" className={`${formClass} mt-4`} onSubmit={turnOff}>
            <PasswordField label="Password, to turn two factor off" />
            <Actions>
              <Button type="submit" loading={busy} disabled={!hydrated}>
                Turn off
              </Button>
            </Actions>
          </form>
        )}
      </SecuritySection>
    );
  }

  if (setup) {
    return (
      <SecuritySection title="Two factor">
        <p>Scan this with your authenticator app, then type the six digit code it shows.</p>
        {/* eslint-disable-next-line @next/next/no-img-element -- a data URL drawn in the browser */}
        <img src={setup.qr} alt="QR code for your authenticator app" width={192} height={192} />
        <p className="text-muted-foreground">
          Can&apos;t scan? Enter this key:{" "}
          <code className="font-mono text-foreground" data-testid="totp-secret">
            {setup.secret}
          </code>
        </p>
        <BackupCodes codes={setup.backupCodes} />
        <form method="post" className={`${formClass} mt-4`} onSubmit={confirm}>
          <FormError>{error}</FormError>
          <Field label="Six digit code">
            {(control) => (
              <Input
                {...control}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
              />
            )}
          </Field>
          <Actions>
            <Button variant="primary" type="submit" loading={busy} disabled={!hydrated}>
              Turn on two factor
            </Button>
          </Actions>
        </form>
      </SecuritySection>
    );
  }

  return (
    <SecuritySection title="Two factor">
      <p className="flex flex-wrap items-center gap-2">
        <Tag>Off</Tag> {required ? "Required for your role." : "Recommended."}
      </p>
      <form method="post" className={formClass} onSubmit={start}>
        <FormError>{error}</FormError>
        <PasswordField label="Password" />
        <Actions>
          <Button variant="primary" type="submit" loading={busy} disabled={!hydrated}>
            Set up two factor
          </Button>
        </Actions>
      </form>
    </SecuritySection>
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
    <SecuritySection title="Password">
      <form method="post" className={formClass} onSubmit={(e) => void onSubmit(e)}>
        <FormError>{error}</FormError>
        <PasswordField label="Current password" name="current" />
        <NewPasswordFields />
        <Actions>
          <Button type="submit" loading={busy} disabled={!hydrated}>
            Change password
          </Button>
        </Actions>
      </form>
    </SecuritySection>
  );
}
