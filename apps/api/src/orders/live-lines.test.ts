import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { expect, it } from "vitest";

// Spec 0028 AC-4: a line that an edit took off its order stays in `order_lines`, marked by
// `removed_at`, and every reader leaves it out. This names each source file that knows the
// table, so a new reader is noticed: teach it the mark (`liveLinesOf` in `@pns/db`'s orders, or
// `removed_at is null`), then add it here. The SQL functions of the database have their own test
// in `packages/db/src/auth-schema.test.ts`.
const ROOT = resolve(__dirname, "../../../..");

/**
 * Files that read lines: how many reads they hold, and how many times they ask for live ones.
 * The numbers are per file. They show that something was added, not that each read has its own
 * filter: look at that when you change them.
 */
const READERS: Record<string, readonly [reads: number, liveOnly: number]> = {
  "apps/api/src/channels/mappings.service.ts": [1, 1],
  "apps/api/src/orders/order-by-sku.service.ts": [1, 1],
  "apps/api/src/orders/order-detail.service.ts": [1, 1],
  "apps/api/src/orders/order-list-query.ts": [2, 2],
  // The columns over all lines, and the first line.
  "apps/api/src/orders/orders.service.ts": [2, 2],
  // Both reads share one condition.
  "packages/db/src/channels/mappings.ts": [2, 1],
  // The next line number is the one read that counts removed lines too.
  "packages/db/src/orders/edits.ts": [3, 2],
  // `liveLinesOf` itself, and its two uses.
  "packages/db/src/orders/facts.ts": [2, 3],
  // What a store still wants shipped is compared with the lines the order has now.
  "packages/db/src/orders/store-facts.ts": [1, 1],
  "packages/db/src/stock/reservations.ts": [1, 1],
  "packages/db/src/testing.ts": [1, 1],
};
/** Files that name the table and read nothing of it. */
const OTHERS = [
  "packages/db/src/orders/create.ts", // inserts the lines of a new order
  "packages/db/src/schema/orders.ts",
  "packages/db/src/schema/stock.ts", // the foreign key of a reservation
];

const SOURCE = /\.(ts|tsx|mjs|sql)$/;
/** Tests may look at a removed line. Migrations are history: what runs now is tested as said above. */
const SKIPPED =
  /\.(test|spec)\.tsx?$|[\\/](node_modules|dist|\.next|\.turbo|e2e|migrations)([\\/]|$)/;

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (SKIPPED.test(path)) return [];
    if (entry.isDirectory()) return sources(path);
    return SOURCE.test(entry.name) ? [path] : [];
  });
}

const NAMES_IT = /\b(orderLines|order_lines)\b/;
const READS =
  /(\bfrom\(|[jJ]oin\(\s*|\bfrom |\bjoin )(\$\{)?(s\.|schema\.|public\.)?"?(orderLines|order_lines)\b/g;
const LIVE_ONLY =
  /\bisNull\((s\.)?orderLines\.removedAt\)|\bremoved_at is null\b|\bliveLinesOf\(/gi;

it("every reader of order_lines is listed, and leaves removed lines out", () => {
  const found = ["apps", "packages"]
    .flatMap((folder) => sources(join(ROOT, folder)))
    .map((path) => ({
      file: relative(ROOT, path).split(sep).join("/"),
      text: readFileSync(path, "utf8"),
    }))
    .filter(({ text }) => NAMES_IT.test(text));
  expect(found.map(({ file }) => file).sort()).toEqual([...Object.keys(READERS), ...OTHERS].sort());

  for (const { file, text } of found) {
    const counts = [READS, LIVE_ONLY].map((pattern) => text.match(pattern)?.length ?? 0);
    expect(counts, file).toEqual(READERS[file] ?? [0, counts[1]]);
  }
});
