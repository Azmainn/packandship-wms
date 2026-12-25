import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { PausedClientsNotice } from "@/components/app/clients-paused-notice";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { HealthStatus } from "./health-status";
import { YourClients } from "./your-clients";

export default async function Home() {
  const me = await requireNav("overview");
  // Spec 0009 AC-10: by permission, never by role name. A caller who manages clients
  // has Store management instead.
  const showClients = meCan(me, "clients.read") && !meCan(me, "clients.manage");
  return (
    <AppPage
      title="Overview"
      sheets={
        showClients ? (
          <>
            <PausedClientsNotice />
            {/* The drawer reads `?client=` from the URL, which needs a Suspense edge. */}
            <Suspense>
              <YourClients canInvite={meCan(me, "invites.manage")} />
            </Suspense>
          </>
        ) : null
      }
    >
      <HealthStatus />
    </AppPage>
  );
}
