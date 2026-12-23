"use client";

import { PlusIcon, StackIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { Combobox } from "@/components/app/combobox";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/app/data-table";
import { DetailDrawer, type DrawerState } from "@/components/app/detail-drawer";
import { FilterBar, type FilterBarItem, TimeRange } from "@/components/app/filter-bar";
import { LocalDate } from "@/components/app/local-date";
import { Money, Weight } from "@/components/app/money";
import { PageHeader } from "@/components/app/page-header";
import { Sheet } from "@/components/app/sheet";
import { ProductPhoto } from "@/components/app/product-photo";
import { OrderStatusPill } from "@/components/app/status-pill";
import { TabLinks } from "@/components/app/tab-links";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiFailure } from "@/lib/api";
import { useDrawerParam } from "@/lib/drawer-param";
import type { TimeRangeValue } from "@/lib/filters";
import { usePagedList } from "@/lib/paged-list";
import { ORDER_STATUS_DISPLAY, type OrderStatus } from "@/lib/status";
import {
  clientName,
  FAILING_ORDER,
  MISSING_ORDER,
  WIDE_ORDER,
  PAGE_SIZE,
  SHOWCASE_CLIENTS,
  SHOWCASE_ORDERS,
  type ShowcaseOrder,
} from "./showcase-data";

const DELAY = 400;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Filters = { status: string; client: string; carrier: string; notes: string };
const DEFAULTS: Filters = { status: "all", client: "", carrier: "any", notes: "any" };
type Mode = "live" | "loading" | "empty" | "error";

/** One page of made up orders after `cursor` (an index), like a cursor paged API. */
async function fetchPage(view: string, f: Filters, cursor: string | null, mode: Mode) {
  if (mode === "loading") return new Promise<never>(() => undefined);
  await wait(DELAY);
  if (mode === "error")
    throw new ApiFailure(503, "UNAVAILABLE", "The orders could not be loaded. Try again.");
  const all = SHOWCASE_ORDERS.filter(
    (o) =>
      (view !== "ready" || o.status === "READY_TO_SHIP") &&
      (f.status === "all" || o.status === f.status) &&
      (!f.client || o.clientId === f.client),
  );
  const rows = mode === "empty" ? [] : all;
  const start = cursor ? Number(cursor) : 0;
  const page = rows.slice(start, start + PAGE_SIZE);
  const next = start + PAGE_SIZE < rows.length ? String(start + PAGE_SIZE) : null;
  return { items: page, nextCursor: next };
}

const COLUMNS: DataTableColumn<ShowcaseOrder>[] = [
  { id: "number", header: "Order", cell: (o) => <span className="font-medium">{o.number}</span> },
  {
    id: "client",
    header: "Client",
    cell: (o) => <span className="block max-w-56 truncate">{clientName(o.clientId)}</span>,
  },
  { id: "status", header: "Status", cell: (o) => <OrderStatusPill status={o.status} /> },
  { id: "items", header: "Items", align: "end", cell: (o) => o.items },
  { id: "weight", header: "Weight", align: "end", cell: (o) => <Weight ounces={o.ounces} /> },
  { id: "total", header: "Total", align: "end", cell: (o) => <Money cents={o.totalCents} /> },
  { id: "placed", header: "Placed", cell: (o) => <LocalDate iso={o.placedAt} /> },
];

function OrdersList({
  view,
  filters,
  mode,
  onRetry,
  selected,
  setSelected,
  drawer,
}: {
  view: string;
  filters: Filters;
  mode: Mode;
  onRetry: () => void;
  selected: ReadonlySet<string>;
  setSelected: (next: ReadonlySet<string>) => void;
  drawer: ReturnType<typeof useDrawerParam>;
}) {
  const { list } = usePagedList({
    queryKey: ["showcase-orders", view, filters, mode],
    load: (cursor) => fetchPage(view, filters, cursor, mode),
  });

  return (
    <DataTable
      label="Orders"
      columns={COLUMNS}
      rowId={(o) => o.id}
      rowLabel={(o) => `order ${o.number}`}
      {...list}
      onRetry={onRetry}
      empty={{
        title: "No orders match",
        description: "Try another status or client, or clear the filters.",
      }}
      selection={{
        selectedIds: selected,
        onChange: setSelected,
        max: 5,
        noun: ["order", "orders"],
      }}
      drawer={drawer}
      bulkActions={
        <>
          <Button size="sm">
            <StackIcon aria-hidden />
            Create batch
          </Button>
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="danger">
                Cancel orders
              </Button>
            }
            variant="danger"
            title={`Cancel ${selected.size} ${selected.size === 1 ? "order" : "orders"}?`}
            description="The orders move to Cancelled and their stock reservations are released."
            actionLabel={selected.size === 1 ? "Cancel order" : "Cancel orders"}
            onConfirm={async () => {
              // A real page sends the dialog's idempotency key with the command.
              await wait(DELAY);
              setSelected(new Set());
            }}
          />
        </>
      }
    />
  );
}

function OrderDrawer() {
  const { value, close } = useDrawerParam("order");
  const failedOnce = useRef(false);
  const q = useQuery({
    queryKey: ["showcase-order", value],
    enabled: value !== null,
    queryFn: async () => {
      await wait(DELAY);
      if (value === FAILING_ORDER && !failedOnce.current) {
        failedOnce.current = true;
        throw new ApiFailure(503, "UNAVAILABLE", "The order could not be loaded. Try again.");
      }
      const o = SHOWCASE_ORDERS.find((x) => x.id === value && x.id !== MISSING_ORDER);
      return o ?? null;
    },
  });
  const order = q.data ?? null;
  const state: DrawerState = q.isPending
    ? "loading"
    : q.isError
      ? "error"
      : order
        ? "ready"
        : "unavailable";
  return (
    <DetailDrawer
      open={value !== null}
      onClose={close}
      wide={value === WIDE_ORDER}
      title={order ? `Order ${order.number}` : "Order"}
      state={state}
      error={q.error}
      onRetry={() => void q.refetch()}
      footer={<Button variant="primary">Buy label</Button>}
    >
      {order ? (
        <div className="grid gap-6">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
            <div className="grid gap-1">
              <dt className="text-xs text-muted-foreground">Status</dt>
              <dd>
                <OrderStatusPill status={order.status} />
              </dd>
            </div>
            <div className="grid gap-1">
              <dt className="text-xs text-muted-foreground">Client</dt>
              <dd>{clientName(order.clientId)}</dd>
            </div>
            <div className="grid gap-1">
              <dt className="text-xs text-muted-foreground">Weight</dt>
              <dd>
                <Weight ounces={order.ounces} />
              </dd>
            </div>
            <div className="grid gap-1">
              <dt className="text-xs text-muted-foreground">Total</dt>
              <dd>
                <Money cents={order.totalCents} />
              </dd>
            </div>
          </dl>
          <div className="grid gap-3">
            <h3 className="text-sm font-semibold">Items</h3>
            <ul className="grid gap-3">
              {Array.from({ length: order.items }, (_, i) => (
                <li key={i} className="flex items-center gap-3">
                  <ProductPhoto
                    src={i === 0 ? "/design-system/sample-product.webp" : null}
                    alt=""
                  />
                  <span className="grid">
                    <span>Sample item {i + 1}</span>
                    <span className="text-xs text-muted-foreground">SKU-{100 + i}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </DetailDrawer>
  );
}

const STATUSES = Object.keys(ORDER_STATUS_DISPLAY) as OrderStatus[];

/**
 * A made up Orders screen built only from the parts (spec 0008, step 9): page header
 * with tabs and one main action, filter bar with a time range, the table with
 * selection, paging and a bulk bar, and the detail drawer.
 */
export function ShowcaseOrders() {
  const params = useSearchParams();
  const view = params.get("view") === "all" ? "all" : "ready";
  const drawer = useDrawerParam("order");
  const [filters, setFilters] = useState<Filters>(DEFAULTS);
  const [range, setRange] = useState<TimeRangeValue>("week");
  const [mode, setMode] = useState<Mode>("live");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const set = (k: keyof Filters) => (v: string) => setFilters((f) => ({ ...f, [k]: v }));

  const items: FilterBarItem[] = useMemo(
    () => [
      {
        id: "status",
        label: "Status",
        primary: true,
        value: filters.status,
        defaultValue: DEFAULTS.status,
        render: (id) => (
          <Select value={filters.status} onValueChange={set("status")}>
            <SelectTrigger id={id} className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {ORDER_STATUS_DISPLAY[s].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ),
      },
      {
        id: "client",
        label: "Client",
        primary: true,
        value: filters.client,
        defaultValue: DEFAULTS.client,
        render: (id) => (
          <Combobox
            id={id}
            className="w-56"
            options={SHOWCASE_CLIENTS}
            value={filters.client || null}
            onChange={(v) => set("client")(v ?? "")}
            placeholder="All clients"
            searchLabel="Search clients"
          />
        ),
      },
      {
        id: "carrier",
        label: "Carrier",
        primary: false,
        value: filters.carrier,
        defaultValue: DEFAULTS.carrier,
        render: (id) => (
          <Select value={filters.carrier} onValueChange={set("carrier")}>
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any carrier</SelectItem>
              <SelectItem value="usps">USPS</SelectItem>
              <SelectItem value="ups">UPS</SelectItem>
            </SelectContent>
          </Select>
        ),
      },
      {
        id: "notes",
        label: "Notes",
        primary: false,
        value: filters.notes,
        defaultValue: DEFAULTS.notes,
        render: (id) => (
          <Select value={filters.notes} onValueChange={set("notes")}>
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">With or without notes</SelectItem>
              <SelectItem value="yes">Has notes</SelectItem>
              <SelectItem value="no">No notes</SelectItem>
            </SelectContent>
          </Select>
        ),
      },
    ],
    [filters],
  );

  return (
    <Sheet className="p-0 pb-4">
      <PageHeader
        title="Orders"
        tabs={
          <TabLinks
            label="Order views"
            items={[
              {
                href: "/design-system?view=ready",
                label: "Ready to ship",
                active: view === "ready",
              },
              { href: "/design-system?view=all", label: "All orders", active: view === "all" },
            ]}
          />
        }
        action={
          <Button variant="primary">
            <PlusIcon aria-hidden />
            New order
          </Button>
        }
      />
      <FilterBar
        className="px-4 pb-3"
        filters={items}
        timeRange={<TimeRange value={range} onChange={setRange} />}
        timeRangeActive={range !== "week"}
        onClearAll={() => {
          setFilters(DEFAULTS);
          setRange("week");
        }}
      />
      <div className="flex flex-wrap items-center gap-3 border-y border-border px-4 py-2">
        <Label htmlFor="table-mode" className="text-xs">
          Showcase only: show the table as
        </Label>
        <Select value={mode} onValueChange={(v) => setMode(v as Mode)}>
          <SelectTrigger id="table-mode" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="live">Live</SelectItem>
            <SelectItem value="loading">Loading</SelectItem>
            <SelectItem value="empty">Empty</SelectItem>
            <SelectItem value="error">Error</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <OrdersList
        view={view}
        filters={filters}
        mode={mode}
        onRetry={() => setMode("live")}
        selected={selected}
        setSelected={setSelected}
        drawer={drawer}
      />
      <OrderDrawer />
    </Sheet>
  );
}
