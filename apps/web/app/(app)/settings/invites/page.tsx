import { notFound } from "next/navigation";
import { meCan } from "../../../../lib/api";
import { requireReadyMe } from "../../../../lib/server-api";
import { Sheet } from "../../../ui";
import { InvitesManager } from "./invites-manager";

export default async function InvitesPage() {
  const me = await requireReadyMe();
  if (!meCan(me, "invites.read")) notFound();
  return (
    <Sheet label="Settings" title="Invites" wide>
      {/* Staff roles only for an all clients caller who may invite (the API checks again). */}
      <InvitesManager
        canManage={meCan(me, "invites.manage")}
        canInviteStaff={meCan(me, "invites.manage") && me.clientIds === "all"}
      />
    </Sheet>
  );
}
