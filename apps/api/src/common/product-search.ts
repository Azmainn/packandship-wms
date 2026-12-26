import { schema as s } from "@pns/db";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";

/** The search text of a product list. An empty one is no search; Postgres text cannot hold NUL. */
export const productSearchText = z
  .string()
  .trim()
  .max(100)
  .refine((q) => !q.includes("\0"))
  .optional();

/**
 * Products whose code or name contains `q` in any letter case, or that hold it as a live
 * barcode (spec 0014 AC-6). The one search of the Products and the Stock lists; the query
 * reads `skus`.
 */
export function matchesProduct(q: string): SQL {
  const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  return sql`(
    ${s.skus.sku}::text ilike ${pattern}
    or ${s.skus.name} ilike ${pattern}
    or exists (select 1 from ${s.skuBarcodes} b
                where b.sku_id = ${s.skus.id} and b.removed_at is null and b.barcode = ${q})
  )`;
}
