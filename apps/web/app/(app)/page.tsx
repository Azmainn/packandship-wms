import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { PausedClientsNotice } from "@/components/app/clients-paused-notice";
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
          <YourClients canInvite={meCan(me, "invites.manage")} />
        </Suspense>
      </>
    ) : null;
  return showHealth ? (
    <AppPage title="Overview" sheets={clients}>
      <HealthStatus />
    </AppPage>
  ) : (
    <AppPage title="Overview">
      <div className="grid grid-cols-1 gap-4">{clients}</div>
    </AppPage>
  );
}
