"use client";

import type { Role } from "@pns/domain";
import type { Me } from "@pns/shared";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type ComponentProps, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useDrawerParam } from "@/lib/drawer-param";
import {
  ORDER_PARAM,
  type OrderFilter,
  orderKeys,
  orderListSchema,
  ordersCall,
  wordsRefused,
} from "@/lib/orders";
import {
  bulkActionsFor,
  isFiltered,
  ORDER_SELECTION_MAX,
  NOTHING_PICKED,
  pickedOrders,
  plainTab,
  queueEmpty,
  queueHref,
  type QueueState,
  queueStateOf,
  selectionOn,
} from "@/lib/order-queue";
import { ACTION_LABELS, type BulkAction, type PickedOrder } from "@/lib/order-actions";
import { usePagedList } from "@/lib/paged-list";
import { OrderBulkDialog } from "./order-action-bulk";
import { OrderDrawer } from "./order-drawer";
import { OrdersBySku } from "./orders-by-sku";
import { clearFilters, OrdersFilters, useOrderFilters, useOrderSearch } from "./orders-filters";
import { OrdersTable } from "./orders-table";
import { useClientFilter } from "./use-client-filter";

/** The browser's clock, moved on once a minute, so an open page does not show old ages. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** An empty list's words, and its buttons. */
function emptyOf(
  state: QueueState,
  at: Parameters<typeof queueEmpty>[1],
  /** Not given while nothing can be cleared yet. */
  onClear?: () => void,
) {
  const { title, description, actions = [] } = queueEmpty(state.tab, at);
  const buttons = {
    openAll: (
      <Button key="openAll" asChild>
        <Link href={queueHref(plainTab("all"))}>Open All orders</Link>
      </Button>
    ),
    searchAll: (
      <Button key="searchAll" asChild>
        <Link href={queueHref({ ...state, tab: "all" })}>Search all orders</Link>
      </Button>
    ),
    clear: (
      <Button key="clear" onClick={onClear}>
        Clear all
      </Button>
    ),
  };
  return {
    title,
    description,
    action:
      actions.length > 0 ? (
        <div className="flex flex-wrap justify-center gap-2">
          {actions.map((action) => buttons[action])}
        </div>
      ) : undefined,
  };
}

/**
 * The checkboxes and the bulk bar of the table, only for someone who has a bulk action here
 * (spec 0020 AC-20, spec 0023 AC-10): a checkbox that leads nowhere is not drawn.
 */
export function bulkProps(
  actions: readonly BulkAction[],
  selectedIds: ReadonlySet<string>,
  onChange: (ids: ReadonlySet<string>) => void,
  onRun: (action: BulkAction) => void,
): Pick<ComponentProps<typeof OrdersTable>, "selection" | "bulkActions" | "rowLabel"> {
  if (actions.length === 0) return {};
  return {
    selection: { selectedIds, onChange, max: ORDER_SELECTION_MAX, noun: ["order", "orders"] },
    rowLabel: ({ number }) => `order ${number}`,
    bulkActions: actions.map((action) => (
      <Button key={action} data-bulk-action={action} onClick={() => onRun(action)}>
        {ACTION_LABELS[action]}
      </Button>
    )),
  };
}

function OrdersList({
  me,
  filter,
  checking,
  oneClient,
  emptyAt,
  onClear,
  drawer,
  masked,
}: {
  me: Pick<Me, "permissions">;
  masked: boolean;
  filter: OrderFilter;
  /** A filter of the URL may not fit: an empty list says nothing yet. */
  checking: boolean;
  oneClient: boolean;
  drawer: ReturnType<typeof useDrawerParam>;
  emptyAt: { client: string | null; canCreate: boolean };
  onClear: () => void;
}) {
  const { list } = usePagedList({
    queryKey: orderKeys.list(filter),
    load: (cursor) => {
      const { path, ...call } = ordersCall(cursor, filter);
      return api(path, { schema: orderListSchema, ...call });
    },
  });
  const [held, setHeld] = useState(() => selectionOn(NOTHING_PICKED, filter));
  /** The open bulk action, with the orders as the person saw them. */
  const [bulk, setBulk] = useState<{ action: BulkAction; orders: PickedOrder[] } | null>(null);
  // Another list starts with nothing picked: put right while rendering, like the list's pages.
  const picked = selectionOn(held, filter);
  if (picked !== held) {
    setHeld(picked);
    setBulk(null);
  }
  const pick = (ids: Iterable<string>) => pickedOrders(picked.orders, ids, list.rows);
  const tooLong = wordsRefused(list.error);
  const shown = tooLong
    ? ({ ...list, rows: [], state: "empty", error: null } as const)
    : checking && list.state === "empty"
      ? ({ ...list, rows: undefined, state: "loading" } as const)
      : list;
  return (
    <>
      <OrdersTable
        {...shown}
        {...bulkProps(
          bulkActionsFor(me, filter.tab),
          new Set(picked.orders.keys()),
          (ids) => setHeld({ ...picked, orders: pick(ids) }),
          (action) => setBulk({ action, orders: [...pick(picked.orders.keys()).values()] }),
        )}
        tab={filter.tab}
        oneClient={oneClient}
        masked={masked}
        now={useNow()}
        empty={emptyOf(
          filter,
          {
            ...emptyAt,
            filtered: isFiltered(filter),
            search: filter.words ? { masked, tooLong } : null,
          },
          onClear,
        )}
        drawer={drawer}
      />
      {bulk ? (
        <OrderBulkDialog
          {...bulk}
          onSettled={(leftIds) => setHeld({ ...picked, orders: pick(leftIds) })}
          onClose={() => setBulk(null)}
        />
      ) : null}
    </>
  );
}

/** One tab's list, and over it the drawer of the order the URL names (spec 0018 AC-19). */
export function OrdersPanel({
  canCreate,
  role,
  permissions,
  masked,
  canNote,
  canEdit,
}: {
  canCreate: boolean;
  role: Role;
  permissions: Me["permissions"];
  /** This person sees customer details in part only. */
  masked: boolean;
  canNote: boolean;
  canEdit: boolean;
}) {
  const drawer = useDrawerParam(ORDER_PARAM);
  const state = queueStateOf(useSearchParams());
  return (
    <>
      <PickedList
        me={{ permissions }}
        state={state}
        canCreate={canCreate}
        drawer={drawer}
        masked={masked}
      />
      <OrderDrawer
        drawer={drawer}
        role={role}
        masked={masked}
        canNote={canNote}
        canEdit={canEdit}
        permissions={permissions}
      />
    </>
  );
}

/**
 * The list of a tab (spec 0016 AC-13). The sidebar's client pick narrows it; it is only a
 * filter, the server decides what the caller may see.
 */
function PickedList({
  me,
  state,
  canCreate,
  drawer,
  masked,
}: {
  me: Pick<Me, "permissions">;
  state: QueueState;
  canCreate: boolean;
  drawer: ReturnType<typeof useDrawerParam>;
  masked: boolean;
}) {
  const { context, clients, stored, clientId } = useClientFilter();
  const search = useOrderSearch();
  // The caller's one client is in effect without a pick.
  const inEffect = clientId ?? (clients.length === 1 ? clients[0]!.id : null);
  const known = useOrderFilters(state, { clientId: inEffect, enabled: !context.isPending });
  const onClear = () => clearFilters(state, search);
  const filters = (
    <OrdersFilters
      state={state}
      search={search}
      known={known}
      clientId={inEffect}
      clients={context.data?.clients}
      masked={masked}
      onClearAll={onClear}
    />
  );
  // The caller's one client is no narrowing: there is nothing else to choose.
  const narrowedTo =
    clients.length > 1 ? (clients.find((c) => c.id === clientId)?.name ?? null) : null;
  const cards = (
    <OrdersBySku
      state={state}
      clientId={clientId}
      waiting={context.isPending || known.checking}
      withClient={clients.length > 1 && narrowedTo === null}
      // The list behind a card holds what the card counted, so no words may narrow it.
      onOpen={search.clear}
    />
  );
  if (context.isPending) {
    // Until the clients are known, the pick is not: asking now would show, for a moment,
    // the orders of every client.
    return (
      <>
        {filters}
        {state.view === "by_sku" ? (
          cards
        ) : (
          <OrdersTable
            tab={state.tab}
            rows={undefined}
            state="loading"
            oneClient={false}
            masked={masked}
            now={0}
            empty={{ title: "" }}
          />
        )}
      </>
    );
  }
  return (
    <>
      {filters}
      {context.isError && !context.data && stored !== null ? (
        // Without the client list the pick cannot be checked, so it is not used: say so.
        <div role="status" className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
          Your clients could not be loaded, so this list is not narrowed to the one you picked.
          <Button size="sm" onClick={() => void context.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      {state.view === "by_sku" ? (
        cards
      ) : (
        <OrdersList
          me={me}
          filter={{ ...state, clientId, words: search.words }}
          checking={known.checking}
          oneClient={clients.length === 1}
          masked={masked}
          emptyAt={{ client: narrowedTo, canCreate }}
          onClear={onClear}
          drawer={drawer}
        />
      )}
    </>
  );
}
