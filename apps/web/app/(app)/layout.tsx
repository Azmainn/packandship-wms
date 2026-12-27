import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { UserQueryScope } from "@/components/shell/user-query-scope";
import { SIDEBAR_COOKIE } from "@/lib/shell";
import { requireReadyMe } from "@/lib/server-api";
import { SessionRefresh } from "../session-refresh";
import { SignedInAs } from "../signed-in-as";

/**
 * Every page behind sign in, inside the shell. Signed out goes to /sign-in; missing
 * two factor to setup. The rail state comes from a cookie so the first paint is right
 * (AC-14). Only what the shell shows leaves the server: name, email, role, permissions.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await requireReadyMe();
  const rail = (await cookies()).get(SIDEBAR_COOKIE)?.value === "rail";
  // A fresh query cache per user: keyed on the id, so another person signing in on
  // this tab never sees the last one's answers.
  return (
    <UserQueryScope key={me.id}>
      <AppShell
        user={{ name: me.name, email: me.email, role: me.role }}
        permissions={me.permissions}
        initialRail={rail}
      >
        {children}
        <SessionRefresh />
        <SignedInAs id={me.id} />
      </AppShell>
    </UserQueryScope>
  );
}
