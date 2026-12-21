import { notFound } from "next/navigation";
import { meCan } from "../../../../lib/api";
import { requireReadyMe } from "../../../../lib/server-api";
import { Sheet } from "../../../ui";
import { UsersList } from "./users-list";

export default async function UsersPage() {
  const me = await requireReadyMe();
  if (!meCan(me, "users.read")) notFound();
  return (
    <Sheet label="Settings" title="Users" wide>
      <UsersList myId={me.id} canReset={meCan(me, "users.reset_two_factor")} />
    </Sheet>
  );
}
