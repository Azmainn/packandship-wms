"use client";

import { inviteListSchema, type InviteList } from "@pns/shared/users";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/app/data-table";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { api, messageOf } from "@/lib/api";
import { invitesKey } from "@/lib/invites";
import { roleLabel } from "@/lib/nav";
import { pageUrl, usePagedList } from "@/lib/paged-list";

type Invite = InviteList["items"][number];

/** The invites sent, with resend and revoke (spec 0004 AC-12). */
export function InvitesList({ canManage }: { canManage: boolean }) {
  const [resending, setResending] = useState<string | null>(null);
  const { list, refetch } = usePagedList({
    queryKey: invitesKey,
    load: (cursor) => api(pageUrl("/api/v1/invites", cursor), { schema: inviteListSchema }),
  });

  async function resend(id: string) {
    setResending(id);
    try {
      await api(`/api/v1/invites/${id}/resend`, { body: {}, schema: z.unknown() });
      toast.success("A new link was sent. The old one stops working.");
      await refetch();
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setResending(null);
    }
  }

  // Revoking is destructive, so it is confirmed in a dialog; a failure stays there.
  async function revoke(id: string) {
    await api(`/api/v1/invites/${id}/revoke`, { body: {}, schema: z.unknown() });
    toast.success("Invite revoked");
    await refetch();
  }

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
        if (!canManage || !open) return null;
        return (
          <span className="inline-flex gap-2">
            <Button
              size="sm"
              loading={resending === i.id}
              disabled={resending !== null}
              onClick={() => void resend(i.id)}
            >
              Resend
            </Button>
            <ConfirmDialog
              title="Revoke this invite?"
              description={`The link sent to ${i.email} stops working at once.`}
              actionLabel="Revoke invite"
              variant="danger"
              onConfirm={() => revoke(i.id)}
              trigger={<Button size="sm">Revoke</Button>}
            />
          </span>
        );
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
