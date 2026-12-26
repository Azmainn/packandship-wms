import type { ErrorReporter } from "@pns/shared";
import type { SqlRunner } from "./auth-cleanup";
import type { WorkerLogger } from "./worker";

/** How many differences the log names; the report counts them all. */
const NAMED = 20;

interface Difference {
  org_id: string;
  sku_id: string;
  location_id: string;
}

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
  const { rows } = await db.executeSql("select * from app.stock_ledger_differences()");
  if (rows.length === 0) {
    logger.info("stock ledger checked");
    return;
  }
  const differences = rows as Difference[];
  reporter.report("stock ledger differs from balances", {
    rows: differences.length,
    orgs: new Set(differences.map((d) => d.org_id)).size,
  });
  for (const d of differences.slice(0, NAMED)) {
    logger.error("stock ledger difference", {
      orgId: d.org_id,
      skuId: d.sku_id,
      locationId: d.location_id,
    });
  }
}
