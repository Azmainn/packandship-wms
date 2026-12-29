"use client";

import type { ImportJob } from "@pns/shared/imports";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { messageOf } from "@/lib/api";
import { drawerStateOf, recordIdParam } from "@/lib/drawer-param";
import {
  countsOf,
  failureText,
  importKeys,
  mappingWith,
  readErrorFile,
  readImport,
  rowsDone,
  saveMapping,
  startImport,
  startProblem,
} from "@/lib/imports";
import { plainTab, queueHref } from "@/lib/order-queue";
import { orderKeys, plural } from "@/lib/orders";
import { ImportColumns } from "./import-columns";
import { DownloadButton } from "./import-download";
import { ImportRowsTable } from "./import-rows";
import { LocalDate } from "./local-date";
import { EmptyState, ErrorState, StaleNote } from "./states";
import { useClientFilter } from "./use-client-filter";

/** How often a running import is looked at. */
const LOOK_MS = 2_000;

const ANOTHER_FILE = (
  <Button asChild>
    <Link href="/orders/import">Import another file</Link>
  </Button>
);

/** The four numbers, which add up to the rows of the file (AC-4). */
export function ImportCounts({ job }: { job: ImportJob }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 lg:grid-cols-4">
      {countsOf(job).map(({ label, count, note }) => (
        <div key={label} className="grid content-start gap-1">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="grid gap-1">
            <span className="text-lg font-semibold tabular-nums">
              {count.toLocaleString("en-US")}
            </span>
            {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One uploaded file: preview, columns, start, progress and result (spec 0025). */
export function ImportPanel({ id: rawId }: { id: string }) {
  const id = recordIdParam(rawId);
  const queryClient = useQueryClient();
  const { clients } = useClientFilter();
  const query = useQuery({
    queryKey: importKeys.detail(id ?? ""),
    queryFn: () => readImport(id!),
    enabled: id !== null,
    refetchInterval: ({ state }) => (state.data?.status === "importing" ? LOOK_MS : false),
  });
  const job = query.data;
  const status = job?.status;
  const [busy, setBusy] = useState<"mapping" | "start" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // One key for this page: a repeat after no answer is the same start.
  const [key] = useState(() => crypto.randomUUID());

  useEffect(() => {
    // Its orders are there now, or some of them.
    if (status === "done" || status === "failed") {
      void queryClient.invalidateQueries({ queryKey: orderKeys.lists });
    }
  }, [status, queryClient]);

  const state = drawerStateOf(rawId, query);
  if (state === "unavailable" || id === null) {
    return (
      <EmptyState
        title="This import is not available"
        description="It may belong to a client you can't see, or the link is wrong."
        action={ANOTHER_FILE}
      />
    );
  }
  if (state === "error") {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (!job) {
    return (
      <div className="grid gap-4 p-4" aria-busy="true">
        <Skeleton className="h-6 w-60" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  /** Runs one write; whatever came of it, the page then shows the import as it is. */
  async function change(what: "mapping" | "start", write: () => Promise<ImportJob>) {
    setBusy(what);
    setProblem(null);
    const queryKey = importKeys.detail(id!);
    // A read from before the write must not come in after its answer.
    await queryClient.cancelQueries({ queryKey });
    try {
      queryClient.setQueryData(queryKey, await write());
      // The numbers may be the same and a reason not.
      void queryClient.invalidateQueries({ queryKey: importKeys.allRows(id!) });
    } catch (error) {
      setProblem(messageOf(error));
      await queryClient.invalidateQueries({ queryKey });
    }
    setBusy(null);
  }
  const start = () => change("start", () => startImport(id, key));
  const remap = (mapping: Parameters<typeof saveMapping>[1]) =>
    change("mapping", () => saveMapping(id, mapping));

  const cantStart = startProblem(job);
  const client = clients.find((c) => c.id === job.clientId);
  const done = rowsDone(job);
  // Told only while it says something new: a start that someone else made is not a problem.
  const shownProblem = status === "importing" || status === "done" ? null : problem;
  return (
    <div className="grid gap-6 pt-4">
      <section aria-label="The file" className="grid gap-4 px-4">
        <div className="grid gap-1">
          <h2 className="truncate text-md font-semibold">{job.fileName || "Order file"}</h2>
          <p className="text-sm text-muted-foreground">
            {client ? `${client.name} · ` : ""}
            {plural(job.rowCount, "row")} · uploaded <LocalDate iso={job.createdAt} withTime />
          </p>
        </div>
        {query.isError ? <StaleNote what="import" onRetry={() => void query.refetch()} /> : null}
        <ImportCounts job={job} />

        {status === "importing" ? (
          <div className="grid max-w-lg gap-2">
            <Progress
              aria-label="Import progress"
              value={job.rowCount === 0 ? 0 : (done / job.rowCount) * 100}
            />
            <p role="status" className="text-sm">
              Importing. {done.toLocaleString("en-US")} of {plural(job.rowCount, "row")} done. You
              can leave this page; the import goes on.
            </p>
          </div>
        ) : null}
        {status === "done" ? (
          <p role="status" className="text-sm">
            The import is done.
          </p>
        ) : null}
        {status === "failed" ? <FormError>{failureText(job)}</FormError> : null}
        {job.purged ? (
          <p className="text-sm">
            The rows of this file were deleted 30 days after the upload. The numbers stay.
          </p>
        ) : null}
        <FormError>{shownProblem}</FormError>
        {status === "previewed" && !job.purged && cantStart ? (
          <p className="text-sm">{cantStart}</p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {status === "previewed" && !job.purged ? (
            <Button
              variant="primary"
              loading={busy === "start"}
              disabled={cantStart !== null || busy === "mapping"}
              onClick={() => void start()}
            >
              Start import
            </Button>
          ) : null}
          {status === "failed" && !job.purged ? (
            <Button variant="primary" loading={busy === "start"} onClick={() => void start()}>
              Start again
            </Button>
          ) : null}
          {status === "done" ? (
            <Button asChild variant="primary">
              <Link href={queueHref(plainTab("all"))}>Open All orders</Link>
            </Button>
          ) : null}
          {status === "previewed" && !job.purged ? (
            <Button
              loading={busy === "mapping"}
              disabled={busy === "start"}
              onClick={() =>
                void remap(mappingWith(job.mapping, "reference", job.mapping.reference))
              }
            >
              Check again
            </Button>
          ) : null}
          {(job.counts.error > 0 || job.outcomes.error > 0) && !job.purged ? (
            <DownloadButton
              label="Download error file"
              name="import-errors.csv"
              read={() => readErrorFile(id)}
            />
          ) : null}
          {status === "importing" ? null : ANOTHER_FILE}
        </div>
      </section>

      {status === "previewed" && !job.purged ? (
        <section aria-labelledby="import-columns-h" className="grid gap-4 px-4">
          <div className="grid gap-1">
            <h2 id="import-columns-h" className="text-md font-semibold">
              Columns
            </h2>
            <p className="text-sm text-muted-foreground">
              Where each field was read from. A change checks every row again. Dates are read month
              first.
            </p>
          </div>
          <ImportColumns
            job={job}
            busy={busy !== null}
            onChange={(field, column) => void remap(mappingWith(job.mapping, field, column))}
          />
        </section>
      ) : null}
      {job.purged ? null : <ImportRowsTable job={job} />}
    </div>
  );
}
