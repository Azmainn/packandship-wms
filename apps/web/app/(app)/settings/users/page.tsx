import { notFound } from "next/navigation";
import { requireReadyMe } from "../../../../lib/server-api";
import { Sheet } from "../../../ui";
import { UsersList } from "./users-list";

export default async function UsersPage() {
  const me = await requireReadyMe();
  if (me.role !== "admin") notFound();
  return (
    <Sheet label="Settings" title="Users" wide>
      <UsersList myId={me.id} />
    </Sheet>
  );
}
