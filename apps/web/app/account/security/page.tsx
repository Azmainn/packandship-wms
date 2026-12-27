import Link from "next/link";
import { Sheet, SheetTitle } from "@/components/app/sheet";
import { requireMe } from "@/lib/server-api";
import { SessionRefresh } from "../../session-refresh";
import { SignedInAs } from "../../signed-in-as";
import { SignOutButton } from "../../sign-out-button";
import { ChangePassword, SecuritySection, TwoFactor } from "./security-forms";

/**
 * Two factor setup, backup codes and password change. Signed in is enough: a role
 * that needs two factor comes here before anything else works (AC-5). It sits outside
 * the app shell, so a blocked user sees nothing they can't use yet.
 */
export default async function SecurityPage() {
  const me = await requireMe();
  const blocked = me.mfa.required && !me.mfa.enabled;
  return (
    <main className="px-4 py-16">
      <Sheet size="wide">
        <SheetTitle eyebrow="Account">Sign in and security</SheetTitle>
        <div className="-mt-2 mb-6 grid gap-2 text-sm">
          <p className="text-muted-foreground">{me.email}</p>
          {blocked ? (
            <p>Your role needs two factor. Set it up below to continue.</p>
          ) : (
            <p>
              <Link href="/" className="underline underline-offset-4">
                Back to the app
              </Link>
            </p>
          )}
        </div>
        <div className="grid gap-8">
          <TwoFactor enabled={me.mfa.enabled} required={me.mfa.required} />
          <ChangePassword />
          <SecuritySection title="Sign out">
            <div>
              <SignOutButton />
            </div>
          </SecuritySection>
        </div>
        <SessionRefresh />
        <SignedInAs id={me.id} />
      </Sheet>
    </main>
  );
}
