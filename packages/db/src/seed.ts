import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { orgSettingDefaults } from "@pns/shared";
import { organizations, orgCounters, orgSettings, warehouses } from "./schema";

export interface SeedOptions {
  orgSlug?: string;
  orgName?: string;
}

export const SEED_DEFAULTS = {
  orgSlug: "pack-and-ship",
  orgName: "Pack and Ship",
  warehouse: { code: "MAIN", name: "Pack and Ship", timezone: "America/New_York" },
} as const;

/**
 * Create the operator org, its default warehouse, its settings rows and its order
 * counter (AC-8). Idempotent: the org upserts on `slug`, the warehouse on
 * `(org_id, code)`, settings and the counter are insert-if-missing, so a re-run never
 * resets a changed setting or a used counter.
 */
export async function runSeed(
  connectionString: string,
  options: SeedOptions = {},
): Promise<{ orgId: string }> {
  const pool = new Pool({ connectionString, max: 1, application_name: "pns-seed" });
  const db = drizzle(pool);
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
