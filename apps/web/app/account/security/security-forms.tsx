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

/**
 * One form of this page, with a busy and error state of its own, so an error only ever
 * shows on the form it came from. `submit` returns a message when it refuses the input.
 */
function SecurityForm({
  action,
  primary = false,
  blocked = false,
  submit,
  children,
}: {
  action: string;
  primary?: boolean;
  /** Another form is running that this one must not overlap. */
  blocked?: boolean;
  submit: (form: FormData) => Promise<string | void>;
  children: ReactNode;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hydrated = useHydrated();

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    setBusy(true);
    setError("");
    try {
      const refused = await submit(new FormData(formEl));
      if (refused) setError(refused);
      else formEl.reset();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="post" className="grid max-w-105 gap-4" onSubmit={(e) => void onSubmit(e)}>
      <FormError>{error}</FormError>
      {children}
      <div className="mt-2">
        <Button
          variant={primary ? "primary" : "secondary"}
          type="submit"
          loading={busy}
          disabled={!hydrated || (blocked && !busy)}
        >
          {action}
        </Button>
      </div>
    </form>
  );
}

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
  // New codes and Turn off never overlap: codes that arrive after two factor was turned
  // off would show as current once it is set up again.
  const [running, setRunning] = useState(false);
  const alone = (submit: (form: FormData) => Promise<void>) => async (form: FormData) => {
    setRunning(true);
    try {
      await submit(form);
    } finally {
      setRunning(false);
    }
  };

  async function start(form: FormData) {
    const res = await api("/api/auth/two-factor/enable", {
      body: { password: formText(form, "password") },
      schema: enableSchema,
    });
    // The QR is drawn here in the browser: the secret never goes to another service.
    const qr = await QRCode.toDataURL(res.totpURI, { margin: 1, width: 192 });
    const secret = new URL(res.totpURI).searchParams.get("secret") ?? "";
    setCodes(null);
    setSetup({ qr, secret, backupCodes: res.backupCodes });
  }

  async function confirm(form: FormData) {
    const code = formText(form, "code").trim();
    await api("/api/auth/two-factor/verify-totp", { body: { code }, schema: z.unknown() });
    toast.success("Two factor is on");
    setSetup(null);
    router.refresh();
  }

  async function newCodes(form: FormData) {
    const res = await api("/api/auth/two-factor/generate-backup-codes", {
      body: { password: formText(form, "password") },
      schema: codesSchema,
    });
    setCodes(res.backupCodes);
    toast.success("New backup codes made. The old ones no longer work.");
  }

  async function turnOff(form: FormData) {
    await api("/api/auth/two-factor/disable", {
      body: { password: formText(form, "password") },
      schema: z.unknown(),
    });
    setCodes(null); // they no longer work
    toast.success("Two factor is off");
    router.refresh();
  }

  if (enabled) {
    return (
      <SecuritySection title="Two factor">
        <p className="flex flex-wrap items-center gap-2">
          <Tag>On</Tag> You enter a code from your authenticator app at every sign in.
        </p>
        {codes && <BackupCodes codes={codes} />}
        <SecurityForm action="New backup codes" blocked={running} submit={alone(newCodes)}>
          <PasswordField label="Password, to make new backup codes" />
        </SecurityForm>
        {!required && (
          <div className="mt-4">
            <SecurityForm action="Turn off" blocked={running} submit={alone(turnOff)}>
              <PasswordField label="Password, to turn two factor off" />
            </SecurityForm>
          </div>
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
        <div className="mt-4">
          <SecurityForm action="Turn on two factor" primary submit={confirm}>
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
          </SecurityForm>
        </div>
      </SecuritySection>
    );
  }

  return (
    <SecuritySection title="Two factor">
      <p className="flex flex-wrap items-center gap-2">
        <Tag>Off</Tag> {required ? "Required for your role." : "Recommended."}
      </p>
      <SecurityForm action="Set up two factor" primary submit={start}>
        <PasswordField label="Password" />
      </SecurityForm>
    </SecuritySection>
  );
}

/** Change password; the API ends every other session (spec 0004). */
export function ChangePassword() {
  async function change(form: FormData) {
    const read = readNewPassword(form);
    if ("error" in read) return read.error;
    await api("/api/auth/change-password", {
      body: { currentPassword: form.get("current"), newPassword: read.password },
      schema: z.unknown(),
    });
    toast.success("Password changed. Other devices were signed out.");
  }

  return (
    <SecuritySection title="Password">
      <SecurityForm action="Change password" submit={change}>
        <PasswordField label="Current password" name="current" />
        <NewPasswordFields />
      </SecurityForm>
    </SecuritySection>
  );
}
