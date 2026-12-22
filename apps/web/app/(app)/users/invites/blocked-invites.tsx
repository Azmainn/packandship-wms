"use client";

import { blockingInvitesSchema, type BlockingInvites } from "@pns/shared/users";
import { useQuery } from "@tanstack/react-query";
import { DataTable, type DataTableColumn } from "@/components/app/data-table";
import { LocalDate } from "@/components/app/local-date";
import { Tag } from "@/components/ui/tag";
import { api } from "@/lib/api";
import { invitesKey } from "@/lib/invites";
import { roleLabel } from "@/lib/nav";
import { listState } from "@/lib/paged-list";
import { InviteActions } from "./invite-actions";

type Blocked = BlockingInvites["items"][number];

const columnsFor = (canManage: boolean): DataTableColumn<Blocked>[] => [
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
    id: "holder",
    header: "Open invite for",
    cell: (i) => (
      <span className="grid justify-items-start gap-1">
        <span>{i.clients.map((c) => c.name).join(", ")}</span>
        <span className="flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground">
          {roleLabel(i.role)} <Tag>{i.status}</Tag>
        </span>
      </span>
    ),
  },
  {
    id: "attempts",
    header: "Also tried",
    cell: (i) => (
      <ul className="grid gap-2">
        {i.attempts.map((a) => (
          <li key={a.clientId} className="grid">
            <span>
              {a.clientName}, {a.count === 1 ? "once" : `${a.count} times`}
            </span>
            <span className="text-xs text-muted-foreground">
              Last: <LocalDate iso={a.lastAt} withTime />, {a.lastBy.name} ({a.lastBy.email}), as{" "}
              {roleLabel(a.lastRole)}
            </span>
          </li>
        ))}
      </ul>
    ),
  },
  {
    id: "actions",
    header: <span className="sr-only">Actions</span>,
    align: "end",
    cell: (i) => (canManage ? <InviteActions id={i.id} email={i.email} /> : null),
  },
];

/**
 * For admins (spec 0010): a client was told "sent", but an open invite it can't see holds
 * that email. Shown only while there is one.
 */
export function BlockedInvites({ canManage }: { canManage: boolean }) {
  const q = useQuery({
    // Under `invitesKey`, so a send, resend or revoke reloads this too.
    queryKey: [...invitesKey, "blocking"],
    queryFn: () => api("/api/v1/invites/blocking", { schema: blockingInvitesSchema }),
  });
  const state = listState(q);
  if (state === "loading" || state === "empty") return null;
  return (
    <section className="grid gap-3" aria-labelledby="blocked-h">
      <div className="grid gap-1">
        <h2 id="blocked-h" className="text-base font-semibold">
          Blocked invites
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          A client tried to invite someone who has an open invite that client can't see. They were
          told it was sent, but nothing went out. Resend the open invite, revoke it to free the
          email, or invite the person yourself with every client they need.
        </p>
        {q.data?.truncated && (
          <p className="text-sm text-muted-foreground">Only the 50 most recent are shown.</p>
        )}
      </div>
      <DataTable
        label="Blocked invites"
        columns={columnsFor(canManage)}
        rowId={(i) => i.id}
        rows={q.data?.items}
        state={state}
        error={q.error}
        onRetry={() => void q.refetch()}
        empty={{ title: "No blocked invites" }}
      />
    </section>
  );
}
