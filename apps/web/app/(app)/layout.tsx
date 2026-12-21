import Link from "next/link";
import type { ReactNode } from "react";
import { meCan } from "../../lib/api";
import { requireReadyMe } from "../../lib/server-api";
import { SessionRefresh } from "../session-refresh";
import { SignOutButton } from "../sign-out-button";

/** Every page behind sign in. Signed out goes to /sign-in; missing two factor to setup. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await requireReadyMe();
  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <p className="label px-3 pb-3">Pack and Ship</p>
        <Link href="/">Overview</Link>
        {meCan(me, "invites.read") && <Link href="/settings/invites">Invites</Link>}
        {meCan(me, "users.read") && <Link href="/settings/users">Users</Link>}
        <Link href="/account/security">Account</Link>
        <div className="mt-6 px-3">
          <p className="muted mb-2 break-all">{me.email}</p>
          <SignOutButton />
        </div>
      </nav>
      <div>{children}</div>
      <SessionRefresh />
    </div>
  );
}
