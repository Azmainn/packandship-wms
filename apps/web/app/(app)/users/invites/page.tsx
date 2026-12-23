import { Suspense } from "react";
import { AppPage } from "@/components/app/app-page";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { UserTabs } from "../tabs";
import { BlockedInvites } from "./blocked-invites";
import { InviteForm } from "./invite-form";
import { InvitesList } from "./invites-list";

export default async function InvitesPage() {
  const me = await requireNav("users", "invites.read");
  const canManage = meCan(me, "invites.manage");
  return (
    <AppPage title="User management" tabs={<UserTabs me={me} active="invites" />} flush>
      <div className="grid gap-8">
        {meCan(me, "audit.read") && <BlockedInvites canManage={canManage} />}
        {canManage && (
          // The form reads `clientId` and `role` from the URL (spec 0009 AC-9).
          <Suspense>
            {/* Staff roles only for an all clients caller (the API checks again). */}
            <div className="px-4">
              <InviteForm canInviteStaff={me.clientIds === "all"} />
            </div>
          </Suspense>
        )}
        <InvitesList canManage={canManage} />
      </div>
    </AppPage>
  );
}
