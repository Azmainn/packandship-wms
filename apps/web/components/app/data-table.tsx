"use client";

import { createColumnHelper, type RowData, tableFeatures, useTable } from "@tanstack/react-table";
import Link from "next/link";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { opensRow } from "@/lib/row-click";
import { headerState, rowLocked, toggleHeader, toggleRow } from "@/lib/selection";
import { cn } from "@/lib/utils";
import { BulkBar } from "./bulk-bar";
import { Pager, type PagerProps } from "./pager";
import { EmptyState, ErrorState, StaleNote } from "./states";

export type DataTableColumn<T extends RowData> = {
  id: string;
  header: ReactNode;
  /** Called as a plain function: no hooks in here. A cell with state returns a component. */
  cell: (row: T) => ReactNode;
  /** Money and counts are right aligned ("end"). */
  align?: "start" | "end";
  /** Left out below 768 px, so what matters more fits. Its value belongs elsewhere there. */
  wideOnly?: boolean;
};

export type DataTableState = "loading" | "ready" | "empty" | "error";

type DataTableSelection = {
  selectedIds: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
  /** The cap the page gives (a batch holds 100 orders, say). */
  max: number;
  /** What a row is, for the bulk bar and the cap notice: ["order", "orders"]. */
  noun?: readonly [string, string];
};

const features = tableFeatures({});

/**
 * True while the box is wider inside than out. A box that scrolls sideways must be
 * reachable with the keyboard (WCAG 2.1.1), so it then takes focus.
 */
function useScrollsX() {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  return { ref, scrolls };
}
const NO_ROWS: never[] = [];

/** 12 px beside each cell, 16 px at the two ends of a row, so an edge to edge table lines up. */
const CELL = "px-3 first:pl-4 last:pr-4";

/**
 * With the checkbox column, which takes the start of the row: 8 px on a phone, so the columns that
 * fitted beside each other without the checkboxes still do.
 */
const CELL_BESIDE_CHECKBOX = "px-2 last:pr-4 md:px-3";

/**
 * The list table (spec 0008, AC-7), built on TanStack Table in server paged mode:
 * the page fetches one page at a time and passes it in; Previous and Next run over
 * the cursor (`usePagedList`). Four states: loading, ready, empty, error.
 * Selection is by row id, so it survives paging; the header checkbox acts on this
 * page only. No sorting control: the server decides the order (newest first, but for the two
 * work tabs of the Orders queue).
 */
function DataTable<T extends RowData>({
  label,
  columns,
  rows,
  rowId,
  state,
  error,
  onRetry,
  empty,
  selection,
  pager,
  drawer,
  rowLabel,
  bulkActions,
  loadingRows = 5,
}: {
  /** Names the table for screen readers ("Orders"). */
  label: string;
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[] | undefined;
  rowId: (row: T) => string;
  state: DataTableState;
  /** With rows on screen (a refresh that failed), a note above them. */
  error?: unknown;
  onRetry?: () => void;
  empty: { title: ReactNode; description?: ReactNode; action?: ReactNode };
  selection?: DataTableSelection;
  pager?: PagerProps;
  /**
   * What `useDrawerParam` returns: a row opens its record. The first cell becomes the
   * link, for the keyboard, screen readers and a new tab; a click elsewhere in the row
   * does the same.
   */
  drawer?: { href: (id: string) => string; open: (id: string) => void };
  /** Names a row for its checkbox ("Order #1001"). */
  rowLabel?: (row: T) => string;
  bulkActions?: ReactNode;
  loadingRows?: number;
}) {
  const capId = useId();
  const cell = selection ? CELL_BESIDE_CHECKBOX : CELL;
  const { ref: boxRef, scrolls } = useScrollsX();
  const headerBox = useRef<HTMLButtonElement>(null);
  const data = state === "ready" && rows ? (rows as T[]) : (NO_ROWS as T[]);

  const tableColumns = useMemo(() => {
    const helper = createColumnHelper<typeof features, T>();
    return helper.columns(columns.map((c) => helper.display({ id: c.id })));
  }, [columns]);

  const table = useTable({
    features,
    columns: tableColumns,
    data,
    getRowId: (row: T) => rowId(row),
  });

  const pageRows = table.getRowModel().rows;
  const pageIds = pageRows.map((r) => r.id);
  // Headers and cells are called here, not handed to TanStack's FlexRender: it treats a
  // function as a component type, so a page that builds its columns inline would lose
  // every cell's focus and open dialog each time it renders.
  const byId = new Map(columns.map((c) => [c.id, c]));
  const colCount = columns.length + (selection ? 1 : 0);

  const sel = selection?.selectedIds;
  const atCap = selection ? selection.selectedIds.size >= selection.max : false;
  const noun = selection?.noun ?? ["row", "rows"];
  const head = sel ? headerState(sel, pageIds) : "none";

  // When the selection empties (Clear, or a bulk action that finished), the bulk bar
  // and its buttons go away; focus would drop to the page, so it moves to the header
  // checkbox, the nearest control that acts on the selection.
  const count = sel?.size ?? 0;
  const lastCount = useRef(count);
  useEffect(() => {
    const was = lastCount.current;
    lastCount.current = count;
    if (was === 0 || count > 0) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      headerBox.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [count]);

  return (
    <div data-slot="data-table" data-state={state} className="grid gap-3">
      {selection && atCap ? (
        <p id={capId} role="status" className="px-4 text-sm text-muted-foreground">
          You can select up to {selection.max} {selection.max === 1 ? noun[0] : noun[1]} at a time.
        </p>
      ) : null}
      {error && (state === "ready" || state === "empty") ? (
        <div className="px-4">
          <StaleNote what="list" onRetry={onRetry} />
        </div>
      ) : null}
      {/* A wide table scrolls sideways inside its own box; the page does not (AC-22). */}
      <div
        ref={boxRef}
        className="relative overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        {...(scrolls
          ? { tabIndex: 0, role: "region", "aria-label": `${label}, scrolls sideways` }
          : {})}
      >
        <table
          aria-label={label}
          aria-busy={state === "loading" || undefined}
          className="w-full border-collapse text-sm"
        >
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id} className="h-8 border-b border-border">
                {selection ? (
                  <th scope="col" className="w-8 pr-1 pl-3 text-left md:w-10">
                    <Checkbox
                      ref={headerBox}
                      aria-label={`Select all ${noun[1]} on this page`}
                      disabled={state !== "ready" || pageIds.length === 0}
                      checked={head === "all" ? true : head === "some" ? "indeterminate" : false}
                      onCheckedChange={() => {
                        selection.onChange(
                          toggleHeader(selection.selectedIds, pageIds, selection.max),
                        );
                      }}
                    />
                  </th>
                ) : null}
                {group.headers.map((h) => (
                  <th
                    key={h.id}
                    scope="col"
                    className={cn(
                      cell,
                      "text-xs font-normal whitespace-nowrap text-muted-foreground",
                      byId.get(h.column.id)?.wideOnly && "hidden md:table-cell",
                      byId.get(h.column.id)?.align === "end" ? "text-right" : "text-left",
                    )}
                  >
                    {byId.get(h.column.id)?.header}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {state === "loading"
              ? Array.from({ length: loadingRows }, (_, i) => (
                  <tr key={i} className="h-(--row-h) border-b border-border">
                    {Array.from({ length: colCount }, (_, j) => (
                      <td
                        key={j}
                        className={cn(
                          cell,
                          columns[j - (selection ? 1 : 0)]?.wideOnly && "hidden md:table-cell",
                        )}
                      >
                        <Skeleton className="h-4 w-full" />
                      </td>
                    ))}
                  </tr>
                ))
              : null}
            {state === "empty" ? (
              <tr>
                <td colSpan={colCount}>
                  <EmptyState
                    title={empty.title}
                    description={empty.description}
                    action={empty.action}
                  />
                </td>
              </tr>
            ) : null}
            {state === "error" ? (
              <tr>
                <td colSpan={colCount}>
                  <ErrorState error={error} {...(onRetry ? { onRetry } : {})} />
                </td>
              </tr>
            ) : null}
            {pageRows.map((row) => {
              const picked = sel?.has(row.id) ?? false;
              const locked = selection
                ? rowLocked(selection.selectedIds, row.id, selection.max)
                : false;
              return (
                <tr
                  key={row.id}
                  data-row-id={row.id}
                  data-selected={picked || undefined}
                  onClick={
                    drawer
                      ? (e) => {
                          if (!opensRow(e.currentTarget, e.target as Element)) return;
                          // The drawer gives focus back to the link when it closes.
                          e.currentTarget.querySelector("a")?.focus();
                          drawer.open(row.id);
                        }
                      : undefined
                  }
                  className={cn(
                    "h-(--row-h) border-b border-border transition-colors data-selected:bg-selected",
                    drawer && "cursor-pointer hover:bg-accent data-selected:hover:bg-selected",
                  )}
                >
                  {selection ? (
                    <td className="w-8 pr-1 pl-3 md:w-10" onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        aria-label={`Select ${rowLabel ? rowLabel(row.original) : row.id}`}
                        checked={picked}
                        disabled={locked}
                        aria-describedby={locked ? capId : undefined}
                        title={locked ? `Up to ${selection.max} ${noun[1]} at a time` : undefined}
                        onCheckedChange={() => {
                          selection.onChange(
                            toggleRow(selection.selectedIds, row.id, selection.max),
                          );
                        }}
                      />
                    </td>
                  ) : null}
                  {row.getAllCells().map((c, i) => (
                    <td
                      key={c.id}
                      className={cn(
                        cell,
                        "align-middle whitespace-nowrap",
                        byId.get(c.column.id)?.wideOnly && "hidden md:table-cell",
                        byId.get(c.column.id)?.align === "end"
                          ? "text-right tabular-nums"
                          : "text-left",
                      )}
                    >
                      {drawer && i === 0 ? (
                        <Link
                          href={drawer.href(row.id)}
                          prefetch={false}
                          // Safari does not focus a clicked link; the drawer gives focus back to it.
                          onClick={(e) => e.currentTarget.focus()}
                          onNavigate={(e) => {
                            // Only the URL changes; the page is not loaded again.
                            e.preventDefault();
                            drawer.open(row.id);
                          }}
                          className="inline-flex min-h-6 min-w-6 items-center rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                        >
                          {byId.get(c.column.id)?.cell(row.original)}
                        </Link>
                      ) : (
                        byId.get(c.column.id)?.cell(row.original)
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {/* An empty later page keeps Previous, so the user is never stranded. */}
      {pager && (state !== "empty" || pager.hasPrevious) ? <Pager {...pager} /> : null}
      {selection ? (
        <BulkBar
          count={selection.selectedIds.size}
          noun={noun}
          onClear={() => selection.onChange(new Set())}
        >
          {bulkActions}
        </BulkBar>
      ) : null}
    </div>
  );
}

export { DataTable };
