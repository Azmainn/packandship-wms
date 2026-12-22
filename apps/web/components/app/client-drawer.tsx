"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { type ClientDetail, CLIENT_PARAM, inviteLink } from "@/lib/clients";
import { useClientDetail } from "@/lib/clients-query";
import { useDrawerParam } from "@/lib/drawer-param";
import { formatDate } from "@/lib/format";
import { useHydrated } from "@/lib/hydrated";
import { STORE_CHANNEL_LABELS } from "@/lib/status";
import { DetailDrawer } from "./detail-drawer";
import { ClientStatusPill, StoreStatusPill } from "./status-pill";

function CreatedDate({ iso }: { iso: string }) {
  const hydrated = useHydrated();
  // The browser's zone, after hydration, so server and browser never disagree.
  return <>{hydrated ? formatDate(iso, Intl.DateTimeFormat().resolvedOptions().timeZone) : ""}</>;
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The drawer's body: read only, no edit control (AC-9). */
export function ClientDetailBody({ client }: { client: ClientDetail }) {
  return (
    <div className="grid gap-6">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
        <Detail label="Code">{client.code}</Detail>
        <Detail label="Status">
          <ClientStatusPill status={client.status} />
        </Detail>
        <Detail label="Warehouse">{client.warehouse.name}</Detail>
        <Detail label="Created">
          <CreatedDate iso={client.createdAt} />
        </Detail>
      </dl>
      <section className="grid gap-3" aria-labelledby="client-stores-h">
        <h3 id="client-stores-h" className="text-sm font-semibold">
          Stores
        </h3>
        {client.stores.length === 0 ? (
          <p className="text-sm text-muted-foreground">No stores yet.</p>
        ) : (
          <ul className="grid gap-2" aria-label="Stores">
            {client.stores.map((s) => (
              <li
                key={s.id}
                className="flex items-center justify-between gap-3 border-b border-border py-2"
              >
                <span className="grid min-w-0">
                  <span className="truncate font-medium">{s.name}</span>
                  {/* The channel, unless the name already says it (the manual store). */}
                  {STORE_CHANNEL_LABELS[s.channel] !== s.name && (
                    <span className="text-xs text-muted-foreground">
                      {STORE_CHANNEL_LABELS[s.channel]}
                    </span>
                  )}
                </span>
                <StoreStatusPill status={s.status} />
              </li>
            ))}
          </ul>
        )}
        {client.storesTruncated ? (
          <p className="text-xs text-muted-foreground">
            Showing the first {client.stores.length} stores.
          </p>
        ) : null}
      </section>
    </div>
  );
}

/**
 * The read only client drawer (spec 0009 AC-9, AC-10), opened by `?client=<id>` on
 * `/stores` and on Overview. An id out of the caller's scope, of another org, missing
 * or not a UUID all show "not available". "Invite user" shows for `invites.manage`.
 */
export function ClientDrawer({ canInvite }: { canInvite: boolean }) {
  const { value, close } = useDrawerParam(CLIENT_PARAM);
  const { query, state } = useClientDetail(value);
  const client = state === "ready" ? (query.data ?? null) : null;
  return (
    <DetailDrawer
      open={state !== "closed"}
      onClose={close}
      title={client ? client.name : "Client"}
      state={state === "closed" ? "loading" : state}
      error={query.error}
      onRetry={() => void query.refetch()}
      footer={
        canInvite && client ? (
          <Button asChild>
            <Link href={inviteLink(client.id)}>Invite user</Link>
          </Button>
        ) : null
      }
    >
      {client ? <ClientDetailBody client={client} /> : null}
    </DetailDrawer>
  );
}
