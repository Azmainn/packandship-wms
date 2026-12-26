"use client";

import { STOCK_LINES_MAX } from "@pns/domain/browser";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, messageOf } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";
import { listState } from "@/lib/paged-list";
import { outcomeUnknown } from "@/lib/skus";
import {
  countOf,
  EMPTY_DRAFT,
  openingBody,
  type OpeningDraft,
  openingStockResultSchema,
  openingTotals,
  quantityError,
  refusedLine,
  setCount,
  type StockItem,
  stockKeys,
  stockListSchema,
  stockUrl,
  withoutCount,
} from "@/lib/stock";
import { AppPage } from "./app-page";
import { Combobox } from "./combobox";
import { ConfirmDialog } from "./confirm-dialog";
import { DataTable, type DataTableColumn } from "./data-table";
import { StockSearch, useStockSearch } from "./stock-search";
import { StockProduct } from "./stock-table";
import { EmptyState } from "./states";

const STOCK_TAB = "/inventory/stock";
const HERE = `${STOCK_TAB}/opening`;

/** One product's quantity, with its error under it. */
function QuantityField({
  sku,
  text,
  refused,
  onChange,
}: {
  sku: StockItem["sku"];
  text: string;
  /** What the server said about this product in the last post. */
  refused: string | null;
  onChange: (sku: StockItem["sku"], text: string) => void;
}) {
  const id = useId();
  const error = quantityError(text) ?? refused;
  return (
    <span className="inline-grid w-28 justify-items-end gap-1 py-1 md:w-40">
      <Input
        aria-label={`Quantity of ${sku.name}, ${sku.sku}`}
        aria-describedby={error ? id : undefined}
        aria-invalid={error ? true : undefined}
        inputMode="numeric"
        autoComplete="off"
        maxLength={10}
        className="w-28 text-right tabular-nums"
        value={text}
        onChange={(e) => onChange(sku, e.target.value)}
      />
      {error ? (
        <span id={id} className="text-xs whitespace-normal text-destructive-text">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The client's products that are not counted yet, a page at a time, each with its quantity
 * field. What is typed lives in the page above, so a search or another page never loses it.
 */
function UncountedProducts({
  clientId,
  q,
  draft,
  refusal,
  onChange,
}: {
  clientId: string;
  q: string;
  draft: OpeningDraft;
  refusal: { skuId: string; message: string } | null;
  onChange: (sku: StockItem["sku"], text: string) => void;
}) {
  const query = useInfiniteQuery({
    queryKey: stockKeys.uncounted(clientId, q),
    queryFn: ({ pageParam }) =>
      api(stockUrl(pageParam, { q, clientId, uncounted: true }), { schema: stockListSchema }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    // Someone who comes back here must not see, even for a moment, what they just counted.
    gcTime: 0,
  });
  const items = query.data?.pages.flatMap((p) => p.items);
  const columns: DataTableColumn<StockItem>[] = [
    {
      id: "product",
      header: "Product",
      cell: (i) => (
        <StockProduct
          item={i}
          second={<span className="block truncate text-xs text-muted-foreground">{i.sku.sku}</span>}
        />
      ),
    },
    {
      id: "quantity",
      header: "Quantity",
      align: "end",
      cell: (i) => (
        <QuantityField
          sku={i.sku}
          text={draft.get(i.sku.id)?.text ?? ""}
          refused={refusal?.skuId === i.sku.id ? refusal.message : null}
          onChange={onChange}
        />
      ),
    },
  ];
  return (
    <>
      <DataTable
        label="Products to count"
        columns={columns}
        rows={items}
        rowId={(i) => i.sku.id}
        state={listState({
          data: items && { items },
          isError: query.isError,
          error: query.error,
        })}
        // A page that could not be added says so at its own button, below.
        error={query.isFetchNextPageError ? null : query.error}
        onRetry={() => void query.refetch()}
        empty={
          q
            ? {
                title: "No products match your search",
                description: "Products that already have a count are not listed here.",
              }
            : {
                title: "Nothing to count",
                description:
                  "Every product of this client has a count, or the client is shipping only.",
              }
        }
      />
      {query.hasNextPage ? (
        <div className="flex flex-wrap items-center justify-center gap-3 px-4 pt-3 text-sm">
          {query.isFetchNextPageError ? (
            <span role="alert">The next products could not be loaded.</span>
          ) : null}
          <Button loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            Load more
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * Opening stock (spec 0017 AC-22): one client, its products that are not counted yet, and a
 * quantity beside each. One post holds at most 200 products and is all or nothing. Nothing is
 * sent again by itself: an unanswered post keeps the dialog open, and trying again sends the
 * same key, so the server posts it once.
 */
export function OpeningStockForm() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const search = useStockSearch();
  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const [stored] = useClientPick();
  const clients = context.data?.clients ?? [];
  const only = clients.length === 1 ? clients[0]! : null;
  const [chosen, setChosen] = useState<string | null>(null);
  const clientId = chosen ?? only?.id ?? selectedClientId(clients, stored);
  const client = clients.find((c) => c.id === clientId) ?? null;

  // One set of counts per client: a look at another client loses nothing, and never mixes them.
  const [drafts, setDrafts] = useState<ReadonlyMap<string, OpeningDraft>>(new Map());
  const draft = (client && drafts.get(client.id)) ?? EMPTY_DRAFT;
  const totals = openingTotals(draft);
  const [refusal, setRefusal] = useState<{ skuId: string; sku: string; message: string } | null>(
    null,
  );
  /** Said when the button is pressed with a count that is not right, maybe out of view. */
  const [checked, setChecked] = useState(false);

  function change(sku: StockItem["sku"], text: string) {
    if (!client) return;
    const id = client.id;
    setDrafts((all) => new Map(all).set(id, setCount(all.get(id) ?? EMPTY_DRAFT, sku, text)));
    if (refusal?.skuId === sku.id) setRefusal(null);
  }

  /** What the dialog names and sends: fixed when it opens, so a retry sends the same. */
  const [review, setReview] = useState<{
    client: { id: string; name: string };
    draft: OpeningDraft;
  } | null>(null);
  const [reviewing, setReviewing] = useState(false);

  // A post can outlive its page: Back leaves it while the request is on its way.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stillHere = () => mounted.current && window.location.pathname === HERE;

  async function post(idempotencyKey: string) {
    if (!review) return;
    const body = openingBody(review.client.id, review.draft);
    const refreshLists = () =>
      queryClient.invalidateQueries({ queryKey: stockKeys.lists, refetchType: "active" });
    try {
      await api("/api/v1/stock/opening", {
        body,
        schema: openingStockResultSchema,
        idempotencyKey,
        unsure:
          "No answer came back, so this may or may not have been posted. Try again: the same stock is never posted twice.",
      });
    } catch (error) {
      const unknown = outcomeUnknown(error);
      if (unknown) void refreshLists();
      if (!stillHere()) {
        toast.error(
          `${unknown ? "The opening stock may not be posted." : "Opening stock not posted."} ${messageOf(error)}`,
        );
        return;
      }
      const line = refusedLine(error, body);
      if (!line) throw error; // the dialog shows it, and keeps its key
      setRefusal({ ...line, sku: review.draft.get(line.skuId)!.sku });
      return;
    }
    // A list still on its way may hold the numbers from before this post: its answer is
    // dropped, or it would put them back on screen.
    await queryClient.cancelQueries({ queryKey: stockKeys.lists });
    toast.success("Opening stock posted");
    if (stillHere()) {
      // Not read again on this page, which is about to close.
      void queryClient.invalidateQueries({ queryKey: stockKeys.lists, refetchType: "none" });
      router.push(STOCK_TAB);
    } else {
      void refreshLists();
    }
  }

  const reviewed = review && openingTotals(review.draft);
  return (
    <AppPage
      title="Opening stock"
      flush
      action={
        <Button
          variant="primary"
          disabled={!client || totals.products === 0 || totals.tooMany}
          onClick={() => {
            if (!client) return;
            setChecked(true);
            if (totals.wrong.length > 0) return;
            setRefusal(null);
            setReview({ client: { id: client.id, name: client.name }, draft });
            setReviewing(true);
          }}
        >
          Review and post
        </Button>
      }
    >
      <div className="max-w-80 px-4 pt-3">
        {only ? (
          <div className="grid gap-1">
            <span className="text-xs text-muted-foreground">Client</span>
            <span>{only.name}</span>
          </div>
        ) : (
          <Field
            label="Client"
            error={
              context.isError && !context.data
                ? "Your clients could not be loaded. Reload the page to try again."
                : undefined
            }
          >
            {(control) => (
              <Combobox
                {...control}
                options={clients.map((c) => ({ value: c.id, label: c.name }))}
                value={client?.id ?? null}
                // Picking the chosen one again keeps it.
                onChange={(id) => {
                  setChosen(id ?? clientId);
                  setRefusal(null);
                  setChecked(false);
                }}
                placeholder={context.isPending ? "Loading…" : "Choose a client"}
                searchLabel="Search clients"
                disabled={clients.length === 0}
              />
            )}
          </Field>
        )}
      </div>
      {client ? (
        <>
          <StockSearch search={search} />
          {refusal ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 px-4 pb-3 text-sm">
              <span className="text-destructive-text">
                Nothing was posted. {refusal.sku}: {refusal.message}
              </span>
              {/* Its row may be gone from the list, and then its field cannot be emptied. */}
              <Button
                size="sm"
                onClick={() => {
                  setDrafts((all) =>
                    new Map(all).set(
                      client.id,
                      withoutCount(all.get(client.id) ?? EMPTY_DRAFT, refusal.skuId),
                    ),
                  );
                  setRefusal(null);
                }}
              >
                Leave it out
              </Button>
            </div>
          ) : null}
          {checked && totals.wrong.length > 0 ? (
            <p role="alert" className="px-4 pb-3 text-sm text-destructive-text">
              Fix the quantity of {totals.wrong.slice(0, 3).join(", ")}
              {totals.wrong.length > 3 ? ` and ${totals.wrong.length - 3} more` : ""} first.
            </p>
          ) : null}
          <UncountedProducts
            // Another client is another list: nothing of the last one stays on screen.
            key={client.id}
            clientId={client.id}
            q={search.q}
            draft={draft}
            refusal={refusal}
            onChange={change}
          />
          {/* In view however long the list is; it counts what a search hides too. */}
          <div
            data-slot="opening-totals"
            className="sticky bottom-0 mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-card px-4 py-3 text-sm tabular-nums"
          >
            <span className="font-medium">
              {countOf(totals.products, "product")}, {countOf(totals.units, "unit")}
            </span>
            {totals.tooMany ? (
              <span role="status">
                At most {STOCK_LINES_MAX} products per post. Post these first.
              </span>
            ) : (
              <span className="text-muted-foreground">An empty field is skipped.</span>
            )}
          </div>
        </>
      ) : context.isPending ? null : (
        <EmptyState
          title={clients.length === 0 ? "No clients yet" : "Choose a client"}
          description={
            clients.length === 0
              ? "Stock is counted per client."
              : "Then type how many units of each product are on the shelf."
          }
        />
      )}
      <ConfirmDialog
        open={reviewing}
        onOpenChange={setReviewing}
        title="Post opening stock?"
        description={
          review && reviewed
            ? `This records ${countOf(reviewed.units, "unit")} of ${countOf(reviewed.products, "product")} as the opening stock of ${review.client.name}.`
            : ""
        }
        actionLabel="Post opening stock"
        onConfirm={post}
      />
    </AppPage>
  );
}
