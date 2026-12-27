"use client";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, keepsLoaded } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema, selectedClientId } from "@/lib/context";
import { useDrawerParam } from "@/lib/drawer-param";
import { listState } from "@/lib/paged-list";
import { outcomeUnknown, SKU_PARAM } from "@/lib/skus";
import { useOpenForm } from "@/lib/use-open-form";
import {
  countedNow,
  countOf,
  EMPTY_DRAFT,
  leftToast,
  openingBody,
  type OpeningDraft,
  openingStockResultSchema,
  openingTotals,
  overText,
  provesUnsaved,
  quantityError,
  refusedLine,
  retryRefusal,
  saveFailure,
  setCount,
  type StockItem,
  stockItemSchema,
  stockKeys,
  stockListSchema,
  stockUrl,
  withoutCounts,
  wrongText,
} from "@/lib/stock";
import { AppPage } from "./app-page";
import { Combobox } from "./combobox";
import { ConfirmDialog } from "./confirm-dialog";
import { DataTable, type DataTableColumn } from "./data-table";
import { ProductSearch, useProductSearch } from "./product-search";
import { StockDrawer } from "./stock-drawer";
import { StockProduct } from "./stock-table";
import { EmptyState } from "./states";

const STOCK_TAB = "/inventory/stock";
const HERE = `${STOCK_TAB}/opening`;
const ALREADY_COUNTED = "OPENING_ALREADY_POSTED";

function LeaveOut({
  skuIds,
  onClick,
}: {
  skuIds: readonly string[];
  onClick: (skuIds: readonly string[]) => void;
}) {
  return (
    <Button size="sm" onClick={() => onClick(skuIds)}>
      {skuIds.length === 1 ? "Leave it out" : "Leave them out"}
    </Button>
  );
}

/**
 * One product's quantity, with its error under it. No `maxLength`: it would cut a pasted
 * number into another valid one, where a text that is too long is refused.
 */
function QuantityField({
  sku,
  text,
  refused,
  settle,
  onChange,
}: {
  sku: StockItem["sku"];
  text: string;
  /** What the server said about this product in the last save. */
  refused: string | null;
  /** Under that: the way to its stock, when it already has some. */
  settle: ReactNode;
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
        className="w-28 text-right tabular-nums"
        value={text}
        onChange={(e) => onChange(sku, e.target.value)}
      />
      {error ? (
        <span id={id} className="text-xs whitespace-normal text-destructive-text">
          {error}
        </span>
      ) : null}
      {error !== null && error === refused ? settle : null}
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
  settle,
  onChange,
}: {
  clientId: string;
  q: string;
  draft: OpeningDraft;
  refusal: { skuIds: readonly string[]; message: string } | null;
  /** The way to a refused product's stock, or nothing for another refusal. */
  settle: ((skuId: string) => ReactNode) | null;
  onChange: (sku: StockItem["sku"], text: string) => void;
}) {
  const query = useInfiniteQuery({
    queryKey: stockKeys.uncounted(clientId, q),
    queryFn: ({ pageParam }) =>
      api(stockUrl(pageParam, { q, clientId, uncounted: true, limit: 100 }), {
        schema: stockListSchema,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    // Someone who comes back here must not see, even for a moment, what they just counted.
    gcTime: 0,
  });
  const listed = query.data?.pages.flatMap((p) => p.items);
  // A refused product is often gone from this list (that is why it was refused). It stays on
  // top until the person decides, so what the server said shows beside it.
  const gone = (refusal?.skuIds ?? []).filter((id) => !listed?.some((i) => i.sku.id === id));
  const items = listed && [
    ...gone.flatMap((id) => {
      const count = draft.get(id);
      return count ? [{ sku: count.sku }] : [];
    }),
    ...listed,
  ];
  const columns: DataTableColumn<Pick<StockItem, "sku">>[] = [
    {
      id: "product",
      header: "Product",
      cell: (i) => (
        <StockProduct
          sku={i.sku}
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
          refused={refusal?.skuIds.includes(i.sku.id) ? refusal.message : null}
          settle={settle?.(i.sku.id)}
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
        // Beside rows that stay; a 403 or 404 takes them away, and then this is the list's own.
        error={query.isFetchNextPageError && keepsLoaded(query) ? null : query.error}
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
            Show more
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * Opening stock (spec 0017 AC-22): one client, its products that are not counted yet, and a
 * quantity beside each. One save holds at most 200 products and is all or nothing. Nothing is
 * sent again by itself. After a save with no answer the same counts keep their key, also when
 * the dialog was closed in between, so pressing again finds the first save and never doubles it.
 */
export function OpeningStockForm({ canCorrect }: { canCorrect: boolean }) {
  const drawer = useDrawerParam(SKU_PARAM);
  const router = useRouter();
  const queryClient = useQueryClient();
  const search = useProductSearch();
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

  // Each of these belongs to one client: the sidebar can change the client under the page.
  /** What the last save was refused for: the products it can't take, in the draft until left out. */
  const [refused, setRefused] = useState<{
    clientId: string;
    code: string;
    message: string;
    skuIds: readonly string[];
  } | null>(null);
  /** Whose button was pressed with a count that is not right, maybe out of view. */
  const [checkedFor, setCheckedFor] = useState<string | null>(null);
  const [leftOut, setLeftOut] = useState<{ clientId: string; count: number } | null>(null);
  /** Shown on this client after another one was saved: these counts still wait. */
  const [stillToSave, setStillToSave] = useState<{ clientId: string; saved: string } | null>(null);
  const here = <T extends { clientId: string }>(note: T | null) =>
    note && note.clientId === client?.id ? note : null;
  const stillIn = here(refused)?.skuIds.filter((id) => draft.has(id)) ?? [];
  const refusal = refused && stillIn.length > 0 ? { ...refused, skuIds: stillIn } : null;

  /** The key of each body whose save got no answer: the same body is sent with it again. */
  const [unsure, setUnsure] = useState<ReadonlyMap<string, { key: string; clientId: string }>>(
    new Map(),
  );
  const maybeSaved = client !== null && unsure.has(JSON.stringify(openingBody(client.id, draft)));

  function change(sku: StockItem["sku"], text: string) {
    if (!client) return;
    const id = client.id;
    setDrafts((all) => new Map(all).set(id, setCount(all.get(id) ?? EMPTY_DRAFT, sku, text)));
    setLeftOut(null);
  }

  /** Only when the person presses: nothing they typed goes away by itself. */
  function leaveOut(skuIds: readonly string[]) {
    if (!client) return;
    const id = client.id;
    setDrafts((all) => new Map(all).set(id, withoutCounts(all.get(id) ?? EMPTY_DRAFT, skuIds)));
    setLeftOut({ clientId: id, count: skuIds.length });
  }

  /** What the dialog names and sends: fixed when it opens, so a retry sends the same. */
  const [review, setReview] = useState<{
    client: { id: string; name: string };
    draft: OpeningDraft;
  } | null>(null);
  const [reviewing, setReviewing] = useState(false);

  // Counts live only on this page, so a read that finds the session ended must not leave it.
  // With none typed there is nothing to lose, and the page goes to sign in like any other. A
  // save on its way may still end in a toast, which going to sign in would wipe away.
  const saving = useRef(false);
  useOpenForm(
    [...drafts.values()].some((d) => d.size > 0),
    () => saving.current,
  );

  // A save can outlive its page: Back leaves it while the request is on its way.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stillHere = () => mounted.current && window.location.pathname === HERE;

  async function save(newKey: string) {
    if (!review) return;
    const body = openingBody(review.client.id, review.draft);
    const sent = JSON.stringify(body);
    const earlierKey = unsure.get(sent)?.key;
    // Other counts of this client may have been saved: then no message says that none was.
    const maybeEarlier = [...unsure.values()].some((u) => u.clientId === review.client.id);
    const idempotencyKey = earlierKey ?? newKey;
    const refreshLists = () =>
      queryClient.invalidateQueries({ queryKey: stockKeys.lists, refetchType: "active" });
    saving.current = true;
    try {
      await api("/api/v1/stock/opening", {
        body,
        schema: openingStockResultSchema,
        idempotencyKey,
      });
    } catch (failure) {
      const error = maybeEarlier ? retryRefusal(failure) : failure;
      const settled = provesUnsaved(error);
      // A plain no to a second try does not say what became of the first.
      const unknown = outcomeUnknown(error) || (earlierKey !== undefined && !settled);
      if (unknown) {
        setUnsure((all) =>
          new Map(all).set(sent, { key: idempotencyKey, clientId: review.client.id }),
        );
        void refreshLists();
      } else if (settled) {
        // Settled: "may be saved already" is no longer true of these counts.
        setUnsure((all) => {
          const rest = new Map(all);
          rest.delete(sent);
          return rest;
        });
      }
      const line = refusedLine(error, body);
      let skuIds = line ? [line.skuId] : [];
      if (line?.code === ALREADY_COUNTED && stillHere()) {
        // The answer names one product. Ask which others have a count too, so the person
        // settles them in one go; without an answer the one it named is enough to go on.
        const others = await countedNow(
          review.draft.keys(),
          (skuId) => api(`/api/v1/stock/${skuId}`, { schema: stockItemSchema }),
          () => !stillHere(),
        ).catch(() => []);
        skuIds = [...new Set([line.skuId, ...others])];
      }
      saving.current = false;
      if (line) void refreshLists();
      if (!stillHere()) {
        toast.error(
          leftToast(error, unknown, {
            saved: "The opening stock",
            look: "Look at the Stock tab to see what was saved.",
          }),
        );
        return;
      }
      if (!line) throw saveFailure(error, "stock"); // the dialog shows it
      const { code, message } = line;
      setRefused({ clientId: body.clientId, code, message, skuIds });
      return;
    }
    // A list still on its way may hold the numbers from before this save: its answer is
    // dropped, or it would put them back on screen.
    await queryClient.cancelQueries({ queryKey: stockKeys.lists });
    toast.success("Opening stock saved");
    saving.current = false;
    // Only what was saved goes: counts typed for another client are nobody's to drop.
    const saved = review.client;
    setDrafts((all) => {
      const rest = new Map(all);
      rest.delete(saved.id);
      return rest;
    });
    const waiting = clients.find((c) => c.id !== saved.id && (drafts.get(c.id)?.size ?? 0) > 0);
    if (stillHere() && waiting) {
      setChosen(waiting.id);
      setStillToSave({ clientId: waiting.id, saved: saved.name });
      // The search was for the saved client's products and could hide these.
      search.clear();
      void refreshLists();
    } else if (stillHere()) {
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
          disabled={!client || totals.products === 0 || totals.over > 0}
          onClick={() => {
            if (!client) return;
            setLeftOut(null);
            setStillToSave(null);
            setCheckedFor(client.id);
            if (totals.wrong.length > 0) return;
            setRefused(null);
            setReview({ client: { id: client.id, name: client.name }, draft });
            setReviewing(true);
          }}
        >
          Review and save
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
                onChange={(id) => setChosen(id ?? clientId)}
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
          <ProductSearch search={search} />
          {here(stillToSave) ? (
            <p role="status" className="px-4 pb-3 text-sm">
              {stillToSave!.saved} is saved. The counts you typed for {client.name} are not saved
              yet.
            </p>
          ) : null}
          {refusal ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 px-4 pb-3 text-sm">
              <span className="text-destructive-text">
                Nothing was saved.{" "}
                {refusal.skuIds.length === 1
                  ? draft.get(refusal.skuIds[0]!)!.sku.sku
                  : countOf(refusal.skuIds.length, "product")}{" "}
                {refusal.code !== ALREADY_COUNTED
                  ? "can't be counted."
                  : refusal.skuIds.length === 1
                    ? "already has a count."
                    : "already have a count."}
              </span>
              <LeaveOut skuIds={refusal.skuIds} onClick={leaveOut} />
            </div>
          ) : null}
          {checkedFor === client.id && totals.wrong.length > 0 ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 px-4 pb-3 text-sm">
              <span className="text-destructive-text">{wrongText(totals.wrong)}</span>
              {/* A product counted or archived since is in no list, so its field is gone. */}
              <LeaveOut skuIds={totals.wrong.map((sku) => sku.id)} onClick={leaveOut} />
            </div>
          ) : null}
          {maybeSaved ? (
            <p role="status" className="px-4 pb-3 text-sm">
              The last save got no answer, so these counts may be saved already. Review and save
              again to find out: nothing is saved twice.
            </p>
          ) : null}
          {here(leftOut) ? (
            <p role="status" className="px-4 pb-3 text-sm">
              {countOf(leftOut!.count, "product")} left out.
            </p>
          ) : null}
          <UncountedProducts
            // Another client is another list: nothing of the last one stays on screen.
            key={client.id}
            clientId={client.id}
            q={search.q}
            draft={draft}
            refusal={refusal}
            settle={
              refusal?.code === ALREADY_COUNTED
                ? (skuId) => (
                    // Over this page, so nothing typed is lost.
                    <Button size="sm" onClick={() => drawer.open(skuId)}>
                      {canCorrect ? "Correct it" : "See its stock"}
                    </Button>
                  )
                : null
            }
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
            {totals.over > 0 ? (
              <span role="status">{overText(totals.over)}</span>
            ) : (
              <span className="text-muted-foreground">An empty field is skipped.</span>
            )}
          </div>
        </>
      ) : context.isPending || (context.isError && !context.data) ? null : (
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
        title="Save opening stock?"
        description={
          review && reviewed
            ? `This records ${countOf(reviewed.units, "unit")} of ${countOf(reviewed.products, "product")} as the opening stock of ${review.client.name}.`
            : ""
        }
        actionLabel="Save opening stock"
        onConfirm={save}
      />
      {/* This page is for `stock.work`, which also sees the history. */}
      <StockDrawer seesHistory canCorrect={canCorrect} />
    </AppPage>
  );
}
