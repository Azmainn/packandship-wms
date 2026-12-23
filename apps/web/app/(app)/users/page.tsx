import { AppPage } from "@/components/app/app-page";
import { meCan } from "@/lib/api";
import { requireNav } from "@/lib/server-api";
import { UserTabs } from "./tabs";
import { UsersList } from "./users-list";

export default async function UsersPage() {
  const me = await requireNav("users");
  return (
    <AppPage title="User management" tabs={<UserTabs me={me} active="users" />} flush>
      <UsersList myId={me.id} canReset={meCan(me, "users.reset_two_factor")} />
    </AppPage>
  );
}
