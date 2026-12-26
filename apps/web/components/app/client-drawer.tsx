"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { type ClientDetail, CLIENT_PARAM, setupList, shippingModeText } from "@/lib/clients";
import { inviteLink } from "@/lib/invites";
import { useClientDetail } from "@/lib/clients-query";
import { useDrawerParam } from "@/lib/drawer-param";
import { STORE_CHANNEL_LABELS } from "@/lib/status";
import { cn } from "@/lib/utils";
import { ClientActions } from "./clients-actions";
import { AddressText } from "./clients-edit-dialog";
import { DetailDrawer } from "./detail-drawer";
import { LocalDate } from "./local-date";
import { ClientStatusPill, StoreStatusPill } from "./status-pill";

function Detail({
  label,
  wide = false,
  children,
}: {
  label: string;
  /** Takes the whole row. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("grid min-w-0 content-start gap-1", wide && "col-span-2")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

/** What an Onboarding client still misses (spec 0015 AC-9). None of it blocks Activate. */
function SetupList({ client, canInvite }: { client: ClientDetail; canInvite: boolean }) {
  const setup = setupList(client);
  return (
    <section aria-labelledby="client-setup-h" className="grid gap-3">
      <h3 id="client-setup-h" className="text-sm font-semibold">
        Setup
      </h3>
      <dl className="grid gap-4">
        <Detail label="Return address">
          {setup.returnAddress}
          {client.returnAddress ? <AddressText address={client.returnAddress} /> : null}
        </Detail>
        <Detail label="Users">
          <span className="flex flex-wrap items-center gap-3">
            {setup.users}
            {setup.nobody && canInvite ? (
              <Button asChild size="sm">
                <Link href={inviteLink(client.id)}>Invite user</Link>
              </Button>
            ) : null}
          </span>
        </Detail>
        <Detail label="Sales channel">{setup.salesChannel}</Detail>
      </dl>
    </section>
  );
}

/** One line under a store's name: its shop, or its channel unless the name says it. */
function storeLine(store: ClientDetail["stores"][number]): string | null {
  const channel = STORE_CHANNEL_LABELS[store.channel];
  return store.shopDomain ?? (channel === store.name ? null : channel);
}

/**
 * The drawer's body: only text, for every role. The actions are in the footer. `inSetup`
 * says that the setup list above already shows the return address.
 */
export function ClientDetailBody({
  client,
  inSetup = false,
}: {
  client: ClientDetail;
  inSetup?: boolean;
}) {
  return (
    <div className="grid gap-6">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
        <Detail label="Code">{client.code}</Detail>
        <Detail label="Status">
          <ClientStatusPill status={client.status} />
        </Detail>
        <Detail label="Warehouse">{client.warehouse.name}</Detail>
        <Detail label="Created">
          <LocalDate iso={client.createdAt} />
        </Detail>
        <Detail label="Shipping mode">{shippingModeText(client.shippingOnly)}</Detail>
        {inSetup ? null : (
          <Detail label="Return address" wide>
            <AddressText address={client.returnAddress} />
          </Detail>
        )}
      </dl>
      <section className="grid gap-3">
        <h3 id="client-stores-h" className="text-sm font-semibold">
          Stores
        </h3>
        {client.stores.length === 0 ? (
          <p className="text-sm text-muted-foreground">No stores yet.</p>
        ) : (
          <ul className="grid gap-2" aria-labelledby="client-stores-h">
            {client.stores.map((s) => (
              <li
                key={s.id}
                className="flex items-center justify-between gap-3 border-b border-border py-2"
              >
                <span className="grid min-w-0">
                  <span className="truncate font-medium">{s.name}</span>
                  {storeLine(s) ? (
                    <span className="truncate text-xs text-muted-foreground">{storeLine(s)}</span>
                  ) : null}
                  {/* The manual store has nothing to sync with. */}
                  {s.channel === "manual" ? null : (
                    <span className="text-xs text-muted-foreground">
                      Last sync:{" "}
                      {s.lastSyncedAt ? <LocalDate iso={s.lastSyncedAt} withTime /> : "Never"}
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
 * The client drawer (spec 0009 AC-9, AC-10; spec 0015 AC-15, AC-16), opened by
 * `?client=<id>` on `/stores` and on Overview. An id out of the caller's scope, of another
 * org, missing or not a UUID all show "not available". With `canManage` it has the actions
 * its status allows, and the setup list while Onboarding; without, it is read only, and
 * "Invite user" shows for `invites.manage`.
 */
export function ClientDrawer({ canInvite, canManage }: { canInvite: boolean; canManage: boolean }) {
  const { value, close } = useDrawerParam(CLIENT_PARAM);
  const { query, state } = useClientDetail(value);
  const client = state === "ready" ? (query.data ?? null) : null;
  const settingUp = canManage && client?.status === "onboarding";
  let footer: ReactNode = null;
  if (client && canManage) {
    footer = <ClientActions key={client.id} client={client} canInvite={canInvite} />;
  } else if (client && canInvite) {
    footer = (
      <Button asChild>
        <Link href={inviteLink(client.id)}>Invite user</Link>
      </Button>
    );
  }
  return (
    <DetailDrawer
      open={state !== "closed"}
      onClose={close}
      // The one place the name shows, so a long one wraps here instead of being cut.
      title={
        client ? (
          <span className="block wrap-anywhere whitespace-normal">{client.name}</span>
        ) : (
          "Client"
        )
      }
      state={state === "closed" ? "loading" : state}
      error={query.error}
      onRetry={() => void query.refetch()}
      footer={footer}
    >
      {client ? (
        <>
          {settingUp ? <SetupList client={client} canInvite={canInvite} /> : null}
          <ClientDetailBody client={client} inSetup={settingUp} />
        </>
      ) : null}
    </DetailDrawer>
  );
}
