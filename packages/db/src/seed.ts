import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { orgSettingDefaults } from "@pns/shared";
import * as schema from "./schema";
import { organizations, orgCounters, orgSettings, warehouses } from "./schema";
import { ensureDefaultStockLocation } from "./stock/reads";

interface SeedOptions {
  orgSlug?: string;
  orgName?: string;
}

export const SEED_DEFAULTS = {
  orgSlug: "pack-and-ship",
  orgName: "Pack and Ship",
  warehouse: { code: "MAIN", name: "Pack and Ship", timezone: "America/New_York" },
} as const;

/**
 * Create the operator org, its default warehouse with its stock location (spec 0017), its
 * settings rows and its order counter (AC-8). Idempotent: the org upserts on `slug`, the
 * warehouse on `(org_id, code)`, the location is made only when the warehouse has no default,
 * settings and the counter are insert-if-missing. So a re-run never undoes a renamed
 * location, a changed setting or a used counter.
 */
export async function runSeed(
  connectionString: string,
  options: SeedOptions = {},
): Promise<{ orgId: string }> {
  const pool = new Pool({ connectionString, max: 1, application_name: "pns-seed" });
  const db = drizzle(pool, { schema });
  try {
    return await db.transaction(async (tx) => {
      const [org] = await tx
        .insert(organizations)
        .values({
          slug: options.orgSlug ?? SEED_DEFAULTS.orgSlug,
          name: options.orgName ?? SEED_DEFAULTS.orgName,
        })
        .onConflictDoUpdate({ target: organizations.slug, set: { slug: sql`excluded.slug` } })
        .returning({ id: organizations.id });
      if (!org) throw new Error("seed: organization upsert returned no row");

      await tx
        .insert(warehouses)
        .values({ orgId: org.id, ...SEED_DEFAULTS.warehouse, isDefault: true })
        .onConflictDoNothing({ target: [warehouses.orgId, warehouses.code] });
      // The seeded warehouse only: one that exists got its location from the migration.
      const [warehouse] = await tx
        .select({ id: warehouses.id })
        .from(warehouses)
        .where(
          and(eq(warehouses.orgId, org.id), eq(warehouses.code, SEED_DEFAULTS.warehouse.code)),
        );
      if (!warehouse) throw new Error("seed: the default warehouse is missing");
      await ensureDefaultStockLocation(tx, { id: warehouse.id, orgId: org.id });

      await tx
        .insert(orgSettings)
        .values(
          Object.entries(orgSettingDefaults).map(([key, value]) => ({ orgId: org.id, key, value })),
        )
        .onConflictDoNothing();

      await tx
        .insert(orgCounters)
        .values({ orgId: org.id, name: "order_number", value: 0 })
        .onConflictDoNothing();

      return { orgId: org.id };
    });
  } finally {
    await pool.end();
  }
}
