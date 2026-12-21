import Link from "next/link";
import type { ReactNode } from "react";
import { requireReadyMe } from "../../lib/server-api";
import { SessionRefresh } from "../session-refresh";
import { SignOutButton } from "../sign-out-button";

/** Every page behind sign in. Signed out goes to /sign-in; missing two factor to setup. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await requireReadyMe();
  const canInvite = me.role === "admin" || me.role === "client_admin";
  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <p className="label" style={{ padding: "0 12px 12px" }}>
          Pack and Ship
        </p>
        <Link href="/">Overview</Link>
        {canInvite && <Link href="/settings/invites">Invites</Link>}
        {me.role === "admin" && <Link href="/settings/users">Users</Link>}
        <Link href="/account/security">Account</Link>
        <div style={{ marginTop: 24, padding: "0 12px" }}>
          <p className="muted" style={{ margin: "0 0 8px", wordBreak: "break-all" }}>
            {me.email}
          </p>
          <SignOutButton />
        </div>
      </nav>
      <div>{children}</div>
      <SessionRefresh />
    </div>
  );
}
