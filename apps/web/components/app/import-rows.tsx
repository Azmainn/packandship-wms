"use client";

import { IMPORT_PREVIEWS, type ImportJob, type ImportPreview } from "@pns/shared/imports";
import Link from "next/link";
import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  importKeys,
  type ImportRowItem,
  PREVIEW_LABELS,
  readImportRows,
  reasonText,
  resultText,
} from "@/lib/imports";
import { queueHref, plainTab } from "@/lib/order-queue";
import { ORDER_PARAM } from "@/lib/orders";
import { usePagedList } from "@/lib/paged-list";
import { DataTable, type DataTableColumn } from "./data-table";

const orderHref = (id: string) => `${queueHref(plainTab("all"))}&${ORDER_PARAM}=${id}`;

const COLUMNS: DataTableColumn<ImportRowItem>[] = [
  { id: "row", header: "Row", cell: (r) => <span className="tabular-nums">{r.rowNo}</span> },
  {
    id: "reference",
    header: "Order reference",
    cell: (r) =>
      r.reference === null ? (
        <span className="text-muted-foreground">None</span>
      ) : (
        <span className="block max-w-60 truncate font-medium" title={r.reference}>
          {r.reference}
        </span>
      ),
  },
  { id: "result", header: "Result", cell: resultText },
  {
    id: "reason",
    header: "Reason",
    cell: (r) => (
      <span className="block max-w-md min-w-60 whitespace-normal">{reasonText(r.reasons)}</span>
    ),
  },
  {
    id: "order",
    header: "Order",
    cell: (r) =>
      r.order ? (
        <Link href={orderHref(r.order.id)} className="underline">
          {r.order.number}
        </Link>
      ) : null,
  },
];

const ALL = "all";

/** The rows of the file in its order, all or of one kind (spec 0025 AC-4). Never a cell. */
export function ImportRowsTable({ job }: { job: ImportJob }) {
  const [shown, setShown] = useState<ImportPreview | typeof ALL>(ALL);
  const preview = shown === ALL ? null : shown;
  // New columns or an end of the import change the rows.
  const version = JSON.stringify([job.status, job.mapping, job.counts]);
  const { list } = usePagedList({
    queryKey: importKeys.rows(job.id, preview, version),
    load: (cursor) => readImportRows(job.id, preview, cursor),
  });
  return (
    <Tabs value={shown} onValueChange={(value) => setShown(value as typeof shown)}>
      <TabsList aria-label="Rows of the file" className="px-4">
        <TabsTrigger value={ALL}>All rows</TabsTrigger>
        {IMPORT_PREVIEWS.map((kind) => (
          <TabsTrigger key={kind} value={kind}>
            {PREVIEW_LABELS[kind]}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={shown}>
        <DataTable
          label="Rows of the file"
          columns={COLUMNS}
          rowId={(row) => String(row.rowNo)}
          empty={{ title: "No rows here" }}
          {...list}
        />
      </TabsContent>
    </Tabs>
  );
}
