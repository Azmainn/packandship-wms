"use client";

import Link from "next/link";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ClientDetail, CLIENT_PARAM, setupList, shippingModeText } from "@/lib/clients";
import { inviteLink } from "@/lib/invites";
import { useClientDetail } from "@/lib/clients-query";
import { recordIdParam, useDrawerParam } from "@/lib/drawer-param";
import { cn } from "@/lib/utils";
import { ClientActions } from "./clients-actions";
import { AddressText } from "./clients-edit-dialog";
import { type StoreDialog, StoreDialogs } from "./clients-store-dialogs";
import { ClientStores, type StoreChannelAccess } from "./clients-stores";
import { DetailDrawer } from "./detail-drawer";
import { LocalDate } from "./local-date";
import { ClientStatusPill } from "./status-pill";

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

/**
 * The drawer's body: only text, for every role, but for the stores of a client that
 * `manageStores` is given for. The client's own actions are in the footer. `inSetup` says
 * that the setup list above already shows the return address.
 */
export function ClientDetailBody({
  client,
  inSetup = false,
  manageStores,
  storeChannel,
}: {
  client: ClientDetail;
  inSetup?: boolean;
  /** Opens a store's form or question. Left out: the stores are read only. */
  manageStores?: ((dialog: StoreDialog) => void) | undefined;
  /** The way to the stores' sales channels, for who may connect or match (spec 0022). */
  storeChannel?: StoreChannelAccess | undefined;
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
      <ClientStores client={client} manage={manageStores} channel={storeChannel} />
    </div>
  );
}

/**
 * The client drawer (spec 0009 AC-9, AC-10; spec 0015 AC-15, AC-16), opened by
 * `?client=<id>` on `/stores` and on Overview. An id out of the caller's scope, of another
 * org, missing or not a UUID all show "not available". With `canManage` it has the actions
 * its status allows, and the setup list while Onboarding; without, it is read only, and
 * "Invite user" shows for `invites.manage`. `canMatch` shows the products of a connected
 * store (spec 0022 AC-13); the server decides again on every call.
 */
export function ClientDrawer({
  canInvite,
  canManage,
  canMatch,
}: {
  canInvite: boolean;
  canManage: boolean;
  canMatch: boolean;
}) {
  const { value, close } = useDrawerParam(CLIENT_PARAM);
  const { query, state } = useClientDetail(value);
  const client = state === "ready" ? (query.data ?? null) : null;
  const settingUp = canManage && client?.status === "onboarding";
  const openId = recordIdParam(value);
  /** The store form or question that is open, and the client it is about. */
  const [storeDialog, setStoreDialog] = useState<{ clientId: string; what: StoreDialog } | null>(
    null,
  );
  // Back, or another client: it goes with the drawer it was opened from.
  if (storeDialog && storeDialog.clientId !== openId) setStoreDialog(null);
  // An archived client is only restored.
  const openStore =
    client && client.status !== "archived"
      ? (what: StoreDialog) => setStoreDialog({ clientId: client.id, what })
      : undefined;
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
    <>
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
            <ClientDetailBody
              client={client}
              inSetup={settingUp}
              manageStores={canManage ? openStore : undefined}
              storeChannel={openStore && { connect: canManage, match: canMatch, open: openStore }}
            />
          </>
        ) : null}
      </DetailDrawer>
      {storeDialog && storeDialog.clientId === openId ? (
        // Beside the drawer, not in it: a read that changes the drawer keeps what is typed.
        <StoreDialogs
          clientId={storeDialog.clientId}
          dialog={storeDialog.what}
          onClose={() => setStoreDialog(null)}
        />
      ) : null}
    </>
  );
}
