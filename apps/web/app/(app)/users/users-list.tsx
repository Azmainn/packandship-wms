"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { DataTable, type DataTableColumn, type DataTableState } from "@/components/app/data-table";
import { Tag } from "@/components/ui/tag";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useCursorPages } from "@/lib/cursor-pages";
import { roleLabel } from "@/lib/nav";

const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  status: z.string(),
  mfaEnabled: z.boolean(),
});
const listSchema = z.object({ items: z.array(userSchema), nextCursor: z.string().nullable() });
type User = z.infer<typeof userSchema>;
const PAGE_SIZE = 50;

/** Users the caller may see, with the admin's two factor reset (spec 0004 AC-13). */
export function UsersList({ myId, canReset }: { myId: string; canReset: boolean }) {
  const { cursor, loaded, failed, pager } = useCursorPages();
  const q = useQuery({
    queryKey: ["users", cursor],
    queryFn: () => {
      const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      return api(`/api/v1/users?limit=${PAGE_SIZE}${query}`, { schema: listSchema });
    },
    retry: false,
  });
  useEffect(() => {
    if (q.data) loaded(q.data.nextCursor);
    else if (q.isError) failed();
  }, [q.data, q.isError, loaded, failed]);

  // A failure stays in the dialog (ConfirmDialog shows it); success closes it.
  async function reset(u: User) {
    await api(`/api/v1/users/${u.id}/two-factor/reset`, { body: {}, schema: z.unknown() });
    toast.success(`Two factor reset. ${u.email} got a link to set up again.`);
    await q.refetch();
  }

  const columns: DataTableColumn<User>[] = [
    {
      id: "person",
      header: "Person",
      cell: (u) => (
        <span className="grid">
          <span className="font-medium">{u.name}</span>
          <span className="text-xs text-muted-foreground">{u.email}</span>
        </span>
      ),
    },
    { id: "role", header: "Role", cell: (u) => roleLabel(u.role) },
    { id: "status", header: "Status", cell: (u) => <Tag>{u.status}</Tag> },
    { id: "mfa", header: "Two factor", cell: (u) => (u.mfaEnabled ? "On" : "Off") },
    {
      id: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "end",
      cell: (u) =>
        canReset && u.mfaEnabled && u.id !== myId ? (
          <ConfirmDialog
            title="Reset two factor?"
            description={`${u.name} can no longer sign in with their current codes and gets an email link to set up two factor again.`}
            actionLabel="Reset two factor"
            variant="danger"
            onConfirm={() => reset(u)}
            trigger={<Button size="sm">Reset two factor</Button>}
          />
        ) : null,
    },
  ];

  const state: DataTableState = q.isPending
    ? "loading"
    : q.isError
      ? "error"
      : q.data.items.length === 0
        ? "empty"
        : "ready";

  return (
    <DataTable
      label="Users"
      columns={columns}
      rows={q.data?.items}
      rowId={(u) => u.id}
      state={state}
      error={q.error}
      onRetry={() => void q.refetch()}
      empty={{ title: "No users yet" }}
      pager={pager}
    />
  );
}
