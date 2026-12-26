import type { ErrorReporter } from "@pns/shared";
import { Client, type ClientConfig } from "pg";
import { z } from "zod";
import type { SqlRunner } from "./auth-cleanup";
import type { WorkerLogger } from "./worker";

/** How many differences the log names; the report counts them all. */
const NAMED = 20;

/**
 * The longest one check may take. Well under the 15 minutes after which pg-boss gives the job
 * up and starts it again, so a slow check ends as one clear error (`57014`) and the next try
 * starts alone.
 */
export const STOCK_CHECK_TIMEOUT_MS = 5 * 60_000;

// The function runs once. After a bad restore every balance may differ, so the rows are
// counted here and only the first few come over.
const DIFFERENCES = `
  with d as materialized (select org_id, sku_id, location_id from app.stock_ledger_differences())
  select (select count(*)::int from d) as rows,
         (select count(distinct org_id)::int from d) as orgs,
         (select coalesce(json_agg(json_build_object(
                   'orgId', n.org_id, 'skuId', n.sku_id, 'locationId', n.location_id)), '[]')
            from (select * from d order by org_id, sku_id, location_id limit ${NAMED}) n) as named`;

const differencesSchema = z.object({
  rows: z.number().int(),
  orgs: z.number().int(),
  named: z.array(z.object({ orgId: z.uuid(), skuId: z.uuid(), locationId: z.uuid() })),
});

/**
 * `stock.check-ledger` (spec 0017 AC-17): every balance must equal the sum of its movements,
 * over every org. `db` is the `pns_relay` login, the only one that may run the function; it
 * returns ids and two numbers. A difference is reported and never repaired here, and the job
 * ends normally: trying again would find the same. What to do then:
 * docs/runbooks/stock-ledger-check.md.
 */
export async function checkStockLedger(
  db: SqlRunner,
  logger: WorkerLogger,
  reporter: ErrorReporter,
): Promise<void> {
  const result = await db.executeSql(DIFFERENCES);
  const { rows, orgs, named } = differencesSchema.parse(result.rows[0]);
  if (rows === 0) {
    logger.info("stock ledger checked");
    return;
  }
  reporter.report("stock ledger differs from balances", { rows, orgs });
  for (const ids of named) logger.error("stock ledger difference", ids);
}

/** Ends whatever `pid` runs on the server. A login may cancel its own backends. */
async function cancelBackend(config: ClientConfig, pid: number): Promise<void> {
  const client = new Client(config);
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("select pg_cancel_backend($1)", [pid]);
  } finally {
    await client.end();
  }
}

/**
 * One check on its own connection, closed after it (spec 0009, connection budget). `signal`
 * is the job's: at a shutdown, or when the queue has given the job up, the query is ended on
 * the server too. Closing the connection alone would leave it running beside the next try.
 */
export async function runStockCheck(
  connectionString: string,
  logger: WorkerLogger,
  reporter: ErrorReporter,
  { signal, timeoutMs = STOCK_CHECK_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> {
  signal?.throwIfAborted();
  const config = {
    connectionString,
    application_name: "pns-stock-check",
    connectionTimeoutMillis: 5_000,
  };
  const client = new Client({ ...config, statement_timeout: timeoutMs });
  // A socket error mid check must fail the job, not end the process.
  client.on("error", (err) => logger.error("stock check connection error", { error: err.message }));
  await client.connect();
  let cancelled: Promise<void> | undefined;
  const cancel = () => {
    const { processID } = client as unknown as { processID: number };
    cancelled = cancelBackend(config, processID).catch((error: unknown) =>
      logger.error("stock check could not be ended", {
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    // An abort during the connect came before the listener.
    signal?.throwIfAborted();
    await checkStockLedger(
      { executeSql: (text, values) => client.query(text, values) },
      logger,
      reporter,
    );
  } finally {
    signal?.removeEventListener("abort", cancel);
    await cancelled;
    await client.end();
  }
}
