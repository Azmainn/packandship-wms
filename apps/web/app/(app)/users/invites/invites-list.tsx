"use client";

import { inviteListSchema, type InviteList } from "@pns/shared/users";
import { DataTable, type DataTableColumn } from "@/components/app/data-table";
import { Tag } from "@/components/ui/tag";
import { api } from "@/lib/api";
import { invitesKey } from "@/lib/invites";
import { roleLabel } from "@/lib/nav";
import { pageUrl, usePagedList } from "@/lib/paged-list";
import { InviteActions } from "./invite-actions";

type Invite = InviteList["items"][number];

/** The invites sent, with resend and revoke (spec 0004 AC-12). */
export function InvitesList({ canManage }: { canManage: boolean }) {
  const { list } = usePagedList({
    queryKey: invitesKey,
    load: (cursor) => api(pageUrl("/api/v1/invites", cursor), { schema: inviteListSchema }),
  });

  const columns: DataTableColumn<Invite>[] = [
    {
      id: "person",
      header: "Person",
      cell: (i) => (
        <span className="grid">
          <span className="font-medium">{i.name}</span>
          <span className="text-xs text-muted-foreground">{i.email}</span>
        </span>
      ),
    },
    {
      id: "role",
      header: "Role",
      cell: (i) => `${roleLabel(i.role)}${i.kind === "recovery" ? " (recovery)" : ""}`,
    },
    { id: "status", header: "Status", cell: (i) => <Tag>{i.status}</Tag> },
    {
      id: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "end",
      cell: (i) => {
        const open = i.status === "pending" || i.status === "sent" || i.status === "expired";
        return canManage && open ? <InviteActions id={i.id} email={i.email} /> : null;
      },
    },
  ];

  return (
    <section className="grid gap-3" aria-labelledby="sent-h">
      <h2 id="sent-h" className="text-base font-semibold">
        Sent
      </h2>
      <DataTable
        label="Invites"
        columns={columns}
        rowId={(i) => i.id}
        {...list}
        empty={{ title: "No invites yet" }}
      />
    </section>
  );
}
