"use client";

import { blockingInvitesSchema, type BlockingInvites } from "@pns/shared/users";
import { useQuery } from "@tanstack/react-query";
import { DataTable, type DataTableColumn } from "@/components/app/data-table";
import { LocalDate } from "@/components/app/local-date";
import { PersonCell } from "@/components/app/person-cell";
import { Tag } from "@/components/ui/tag";
import { api } from "@/lib/api";
import { invitesKey } from "@/lib/invites";
import { roleLabel } from "@/lib/nav";
import { listState } from "@/lib/paged-list";
import { InviteActions } from "./invite-actions";

type Invite = BlockingInvites["items"][number];
type Attempt = Invite & { attempt: Invite["attempts"][number] };

/** One row per client that tried, so each row is one line; the open invite repeats. */
const attemptsOf = (items: Invite[] | undefined): Attempt[] | undefined =>
  items?.flatMap((i) => i.attempts.map((attempt) => ({ ...i, attempt })));

const columnsFor = (canManage: boolean): DataTableColumn<Attempt>[] => [
  {
    id: "person",
    header: "Person",
    cell: (i) => <PersonCell name={i.name} email={i.email} />,
  },
  {
    id: "holder",
    header: "Open invite for",
    cell: (i) => (
      <span className="inline-flex items-center gap-2">
        {i.clients.map((c) => c.name).join(", ")}
        <span className="text-muted-foreground">{roleLabel(i.role)}</span>
        <Tag>{i.status}</Tag>
      </span>
    ),
  },
  {
    // Beside the open invite, which is what they act on, so a narrow window keeps them in view.
    id: "actions",
    header: <span className="sr-only">Actions</span>,
    cell: (i) => (canManage ? <InviteActions id={i.id} email={i.email} /> : null),
  },
  {
    id: "attempt",
    header: "Also tried",
    cell: ({ attempt: a }) => `${a.clientName}, ${a.count === 1 ? "once" : `${a.count} times`}`,
  },
  {
    id: "last",
    header: "Last try",
    cell: ({ attempt: a }) => (
      <span className="text-muted-foreground">
        <LocalDate iso={a.lastAt} withTime />, {a.lastBy.name} ({a.lastBy.email}), as{" "}
        {roleLabel(a.lastRole)}
      </span>
    ),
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
      <div className="grid gap-1 px-4">
        <h2 id="blocked-h" className="text-md font-semibold">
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
        rowId={(i) => `${i.id}:${i.attempt.clientId}`}
        rows={attemptsOf(q.data?.items)}
        state={state}
        error={q.error}
        onRetry={() => void q.refetch()}
        empty={{ title: "No blocked invites" }}
      />
    </section>
  );
}
