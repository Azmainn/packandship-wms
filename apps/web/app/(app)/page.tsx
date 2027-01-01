import { roleKind } from "@pns/domain/browser";
import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { PausedClientsNotice } from "@/components/app/clients-paused-notice";
import { NeedsAttention } from "@/components/app/needs-attention";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { HealthStatus } from "./health-status";
import { YourClients } from "./your-clients";

export default async function Home() {
  const me = await requireNav("overview");
  // By permission, never by role name. A caller who manages clients has Store management
  // instead (spec 0009 AC-10); only one who reads the audit log sees how the system is
  // doing (owner, 26 Dec 2026).
  const showHealth = meCan(me, "audit.read");
  const clients =
    meCan(me, "clients.read") && !meCan(me, "clients.manage") ? (
      <>
        <PausedClientsNotice />
        {/* The drawer reads `?client=` from the URL, which needs a Suspense edge. */}
        <Suspense>
          <YourClients
            canInvite={meCan(me, "invites.manage")}
            canMatch={meCan(me, "catalog.manage")}
            // A client user is always given a client, so an empty list means that every one of
            // them is archived (spec 0024 AC-10).
            whenEmpty={
              roleKind(me.role) === "client"
                ? "Your account has no active client right now, so there is nothing to show. Ask the warehouse team to give you access."
                : undefined
            }
          />
        </Suspense>
      </>
    ) : null;
  const sheets = (
    <>
      {meCan(me, "exceptions.read") ? <NeedsAttention /> : null}
      {clients}
    </>
  );
  return showHealth ? (
    <AppPage title="Overview" sheets={sheets}>
      <HealthStatus />
    </AppPage>
  ) : (
    <AppPage title="Overview">
      <div className="grid grid-cols-1 gap-4">{sheets}</div>
    </AppPage>
  );
}
