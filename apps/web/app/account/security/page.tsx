import Link from "next/link";
import { requireMe } from "../../../lib/server-api";
import { SessionRefresh } from "../../session-refresh";
import { SignOutButton } from "../../sign-out-button";
import { Sheet } from "../../ui";
import { ChangePassword, TwoFactor } from "./security-forms";

/**
 * Two factor setup, backup codes and password change. Signed in is enough: a role
 * that needs two factor comes here before anything else works (AC-5).
 */
export default async function SecurityPage() {
  const me = await requireMe();
  const blocked = me.mfa.required && !me.mfa.enabled;
  return (
    <Sheet label="Account" title="Sign in and security" wide>
      <p className="muted">{me.email}</p>
      {blocked ? (
        <p>Your role needs two factor. Set it up below to continue.</p>
      ) : (
        <p>
          <Link href="/">Back to the app</Link>
        </p>
      )}
      <TwoFactor enabled={me.mfa.enabled} required={me.mfa.required} />
      <ChangePassword />
      <h2>Sign out</h2>
      <SignOutButton />
      <SessionRefresh />
    </Sheet>
  );
}
