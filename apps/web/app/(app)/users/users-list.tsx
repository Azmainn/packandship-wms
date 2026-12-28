"use client";

import { type User, userListSchema } from "@pns/shared/users";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/app/data-table";
import { PersonCell } from "@/components/app/person-cell";
import { Tag } from "@/components/ui/tag";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { roleLabel } from "@/lib/nav";
import { pageUrl, usePagedList } from "@/lib/paged-list";
import { type UserManager, userStatusLabel } from "@/lib/users";
import { UserActions } from "./user-actions";

/**
 * Users the caller may see, with the admin's two factor reset (spec 0004 AC-13) and the row
 * menu to deactivate, reactivate and edit (spec 0024 AC-10).
 */
export function UsersList({ me, canReset }: { me: UserManager; canReset: boolean }) {
  const { list, refetch } = usePagedList({
    queryKey: ["users"],
    load: (cursor) => api(pageUrl("/api/v1/users", cursor), { schema: userListSchema }),
  });

  // A failure stays in the dialog (ConfirmDialog shows it); success closes it.
  async function reset(u: User) {
    await api(`/api/v1/users/${u.id}/two-factor/reset`, { body: {}, schema: z.unknown() });
    toast.success(`Two factor reset. ${u.email} got a link to set up again.`);
    await refetch();
  }

  const columns: DataTableColumn<User>[] = [
    {
      id: "person",
      header: "Person",
      cell: (u) => <PersonCell name={u.name} email={u.email} />,
    },
    { id: "role", header: "Role", cell: (u) => roleLabel(u.role) },
    { id: "status", header: "Status", cell: (u) => <Tag>{userStatusLabel(u.status)}</Tag> },
    { id: "mfa", header: "Two factor", cell: (u) => (u.mfaEnabled ? "On" : "Off") },
    {
      id: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "end",
      cell: (u) => (
        <span className="inline-flex items-center gap-2">
          {/* Only an active account can be reset (the server refuses any other). */}
          {canReset && u.mfaEnabled && u.status === "active" && u.id !== me.id ? (
            <ConfirmDialog
              title="Reset two factor?"
              description={`${u.name} can no longer sign in with their current codes and gets an email link to set up two factor again.`}
              actionLabel="Reset two factor"
              variant="danger"
              onConfirm={() => reset(u)}
              trigger={<Button size="sm">Reset two factor</Button>}
            />
          ) : null}
          <UserActions user={u} me={me} onChanged={refetch} />
        </span>
      ),
    },
  ];

  return (
    <DataTable
      label="Users"
      columns={columns}
      rowId={(u) => u.id}
      {...list}
      empty={{ title: "No users yet" }}
    />
  );
}
