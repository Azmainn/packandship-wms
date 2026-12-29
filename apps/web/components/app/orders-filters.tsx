"use client";

import {
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  READINESS_BLOCKER_LABELS,
  type ReadinessBlocker,
} from "@pns/domain/browser";
import { ORDER_SEARCH_MAX, orderStoresSchema } from "@pns/shared/order-queue";
import { CaretUpDownIcon } from "@phosphor-icons/react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { fieldClass } from "@/components/ui/field-classes";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { isNotFound } from "@/lib/drawer-param";
import {
  fittingState,
  isFiltered,
  queueHref,
  type QueueState,
  queueStateOf,
  storeOptions,
  withoutFilters,
} from "@/lib/order-queue";
import { orderKeys } from "@/lib/orders";
import { skuKeys, skuSchema } from "@/lib/skus";
import { cn } from "@/lib/utils";
import { Combobox } from "./combobox";
import { OrderViewsMenu } from "./order-views-menu";
import { OrdersViewSwitch } from "./orders-by-sku";
import { FilterBar, type FilterBarItem, TimeRange } from "./filter-bar";
import { ProductPicker } from "./product-picker";

/** How long typing rests before the search runs. */
const SEARCH_DELAY_MS = 250;
/**
 * Where the search words live: this person's query cache and nowhere else, because they are a
 * customer's own (spec 0020 AC-13). They stay over a change of tab, and go with a reload.
 */
const WORDS_KEY = ["orders", "search-words"] as const;
const ALL_STORES = "all";

/** The search field's text, and the words the list is searched for once typing rests. */
export function useOrderSearch() {
  const queryClient = useQueryClient();
  const { data: words = "" } = useQuery<string>({ queryKey: WORDS_KEY, queryFn: skipToken });
  const [text, setText] = useState(words);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function run(raw: string) {
    clearTimeout(timer.current);
    queryClient.setQueryData(WORDS_KEY, raw.trim());
  }
  return {
    words,
    text,
    type: (next: string) => {
      setText(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => run(next), SEARCH_DELAY_MS);
    },
    /** Now, without the pause: on Enter. */
    run: () => run(text),
    clear: () => {
      setText("");
      run("");
    },
  };
}

/** Changing a filter is no step of its own: Back leads away from the list (AC-10). */
const show = (state: QueueState) => window.history.replaceState(null, "", queueHref(state));

/**
 * What the filters can offer, and whether those in the URL still fit. One that does not, since
 * the sidebar moved to another client, is taken out of the URL (AC-10).
 */
export function useOrderFilters(
  state: QueueState,
  { clientId, enabled }: { clientId: string | null; enabled: boolean },
) {
  const { data: stores, isPending: storesPending } = useQuery({
    queryKey: orderKeys.stores(clientId),
    queryFn: () =>
      api(`/api/v1/orders/stores${clientId ? `?clientId=${clientId}` : ""}`, {
        schema: orderStoresSchema,
      }),
    enabled,
  });
  const { skuId } = state;
  const product = useQuery({
    queryKey: skuKeys.detail(skuId ?? ""),
    queryFn: skuId ? () => api(`/api/v1/skus/${skuId}`, { schema: skuSchema }) : skipToken,
  });
  const productClientId = isNotFound(product.error) ? null : product.data?.client.id;
  const fitting = fittingState(state, { stores, productClientId, clientId });
  const href = queueHref(fitting);
  const judged = queueHref(state);
  const fits = fitting === state;
  useEffect(() => {
    // A saved view moves the URL and the pick at once, and the pick may be drawn first: then the
    // filters judged here are no longer those of the URL, and must not be written over it.
    const now = queueHref(queueStateOf(new URLSearchParams(window.location.search)));
    if (!fits && now === judged) window.history.replaceState(null, "", href);
  }, [fits, judged, href]);
  return {
    stores,
    product: product.data ?? null,
    /** Until this is false, an empty list may only come from a filter that does not fit. */
    checking:
      !fits ||
      (state.storeId !== null && storesPending) ||
      (skuId !== null && product.isPending && productClientId === undefined),
  };
}

/**
 * The filter row over the queue (AC-9): the search, the time range and the store in the row,
 * the status, the reason and the product behind More filters, and the saved views at the end. All but the
 * words live in the URL. Ready to ship starts with its view switch, and its By SKU view keeps
 * only the time range and the store (spec 0027 AC-6).
 */
export function OrdersFilters({
  state,
  search,
  known,
  clientId,
  clients,
  masked,
  onClearAll,
}: {
  state: QueueState;
  search: ReturnType<typeof useOrderSearch>;
  known: Pick<ReturnType<typeof useOrderFilters>, "stores" | "product">;
  /** The client in effect: the sidebar's pick, or the only one there is. */
  clientId: string | null;
  /** Undefined until they are known, or when they could not be loaded. */
  clients: readonly { id: string }[] | undefined;
  /** This person sees customer details in part, so a search finds order numbers only. */
  masked: boolean;
  onClearAll: () => void;
}) {
  const searchId = useId();
  // The By SKU view counts what the store and the time leave, and nothing narrower (spec 0027).
  const bySku = state.view === "by_sku";
  const options = storeOptions(known.stores, {
    withClient: (clients?.length ?? 0) > 1 && clientId === null,
  });
  if (state.storeId && !options.some(({ value }) => value === state.storeId)) {
    options.unshift({ value: state.storeId, label: known.stores ? "One store" : "Loading…" });
  }
  const filters: FilterBarItem[] = [
    {
      id: "store",
      label: "Store",
      primary: true,
      value: state.storeId ?? ALL_STORES,
      defaultValue: ALL_STORES,
      render: (id) => (
        <Combobox
          id={id}
          className="w-40"
          searchLabel="Search stores"
          options={[{ value: ALL_STORES, label: "All stores" }, ...options]}
          value={state.storeId ?? ALL_STORES}
          // Choosing the chosen one again gives null, which is every store too.
          onChange={(value) => show({ ...state, storeId: value === ALL_STORES ? null : value })}
        />
      ),
    },
    ...(state.tab === "all"
      ? [
          {
            id: "status",
            label: "Status",
            primary: false,
            value: state.status,
            defaultValue: [],
            render: (id: string) => <StatusChoices id={id} state={state} />,
          },
          {
            id: "reason",
            label: "Reason",
            primary: false,
            value: state.reason ?? "",
            defaultValue: "",
            render: (id: string) => <ReasonChoice id={id} state={state} />,
          },
        ]
      : []),
    ...(bySku
      ? []
      : [
          {
            id: "product",
            label: "Product",
            primary: false,
            value: state.skuId ?? "",
            defaultValue: "",
            render: (id: string) => (
              <ProductChoice id={id} state={state} clientId={clientId} product={known.product} />
            ),
          },
        ]),
  ];
  return (
    // The bar's own box is taken out, so the views stand at the end of its row and wrap with it.
    <div className="flex flex-wrap items-end gap-3 px-4 py-3">
      {state.tab === "ready" ? (
        <OrdersViewSwitch value={state.view} onChange={(view) => show({ ...state, view })} />
      ) : null}
      <FilterBar
        className="contents"
        filters={filters}
        onClearAll={onClearAll}
        timeRangeActive={
          state.range !== null || (!bySku && (search.words !== "" || search.text !== ""))
        }
        timeRange={
          <>
            {bySku ? null : (
              <div className="grid w-full gap-1 md:w-80" data-filter="search">
                <Label htmlFor={searchId}>Search</Label>
                <Input
                  id={searchId}
                  type="search"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={ORDER_SEARCH_MAX}
                  placeholder={
                    masked ? "Order number" : "Order number, name, email, phone, ZIP or city"
                  }
                  value={search.text}
                  onChange={(e) => search.type(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") search.run();
                  }}
                />
              </div>
            )}
            <TimeRange
              value={state.range ?? "lifetime"}
              onChange={(range) => show({ ...state, range: range === "lifetime" ? null : range })}
            />
          </>
        }
      />
      <OrderViewsMenu state={state} clientId={clientId} clients={clients} onOpen={search.clear} />
    </div>
  );
}

/** Several statuses at once; none is every status. */
function StatusChoices({ id, state }: { id: string; state: QueueState }) {
  return (
    <div id={id} role="group" aria-label="Status" className="grid grid-cols-2 gap-x-2">
      {ORDER_STATUSES.map((status) => (
        <div key={status} className="flex min-h-(--control-sm-h) items-center gap-1">
          <Checkbox
            id={`${id}-${status}`}
            checked={state.status.includes(status)}
            onCheckedChange={(on) =>
              show({
                ...state,
                status: ORDER_STATUSES.filter((s) =>
                  s === status ? on === true : state.status.includes(s),
                ),
              })
            }
          />
          <label htmlFor={`${id}-${status}`} className="flex-1 cursor-pointer text-sm">
            {ORDER_STATUS_LABELS[status]}
          </label>
        </div>
      ))}
    </div>
  );
}

/** The reasons offered; a link or a view may name any other, which then shows as chosen. */
const REASONS: readonly ReadinessBlocker[] = ["outside_area"];
const ANY_REASON = "any";

function ReasonChoice({ id, state }: { id: string; state: QueueState }) {
  const offered =
    state.reason && !REASONS.includes(state.reason) ? [...REASONS, state.reason] : REASONS;
  return (
    <Select
      value={state.reason ?? ANY_REASON}
      onValueChange={(value) =>
        show({ ...state, reason: offered.find((reason) => reason === value) ?? null })
      }
    >
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ANY_REASON}>Any reason</SelectItem>
        {offered.map((reason) => (
          <SelectItem key={reason} value={reason}>
            {READINESS_BLOCKER_LABELS[reason]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * One product, found with the search of the New order form. Products belong to a client, so
 * without one in effect there is nothing to choose from; a product from a link still shows.
 */
function ProductChoice({
  id,
  state,
  clientId,
  product,
}: {
  id: string;
  state: QueueState;
  clientId: string | null;
  product: { name: string; sku: string } | null;
}) {
  const [open, setOpen] = useState(false);
  const onlyId = useId();
  const { skuId, onlySku } = state;
  const label = skuId
    ? product
      ? `${product.sku} · ${product.name}`
      : "One product"
    : clientId
      ? "All products"
      : "Pick a client in the sidebar first";
  return (
    <div className="grid gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            // As the other choices: a button named "Product" would not say what is chosen.
            role="combobox"
            aria-expanded={open}
            aria-describedby={onlySku ? onlyId : undefined}
            disabled={clientId === null}
            className={cn(
              fieldClass,
              "flex cursor-pointer items-center justify-between gap-2 text-left",
            )}
          >
            <span className="truncate">{label}</span>
            <CaretUpDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        {clientId ? (
          <PopoverContent
            aria-label="Choose a product"
            className="w-(--radix-popover-trigger-width) min-w-56 p-0"
          >
            <ProductPicker
              clientId={clientId}
              onPick={({ id: picked }) => {
                // Orders that hold it, others beside it too, as before any card.
                show({ ...state, skuId: picked, onlySku: false });
                setOpen(false);
              }}
            />
          </PopoverContent>
        ) : null}
      </Popover>
      {onlySku ? (
        <p id={onlyId} className="text-sm text-muted-foreground">
          Only this product: orders that hold others too are left out.
        </p>
      ) : null}
      {skuId ? (
        <Button
          size="sm"
          className="justify-self-start"
          onClick={() => show({ ...state, skuId: null, onlySku: false })}
        >
          Show all products
        </Button>
      ) : null}
    </div>
  );
}

/** Every filter and the words back to their start, on the same tab and view. */
export function clearFilters(
  state: QueueState,
  search: Pick<ReturnType<typeof useOrderSearch>, "clear">,
) {
  search.clear();
  if (isFiltered(state)) show(withoutFilters(state));
}
