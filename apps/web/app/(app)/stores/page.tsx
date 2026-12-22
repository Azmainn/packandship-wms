import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { NewClientDialog } from "./new-client-dialog";
import { StoresClients } from "./stores-clients";

/**
 * Store management (spec 0009 AC-8): the clients in the caller's scope with the one
 * main action "New client". The nav row needs `clients.manage` (spec 0008), so any
 * other role gets the not found page.
 */
export default async function StoresPage() {
  const me = await requireNav("stores");
  return (
    <AppPage
      title="Store management"
      action={
        // The dialog opens the new client's drawer, which reads the URL.
        <Suspense>
          <NewClientDialog />
        </Suspense>
      }
    >
      <Suspense>
        <StoresClients canInvite={meCan(me, "invites.manage")} />
      </Suspense>
    </AppPage>
  );
}
