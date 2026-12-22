/**
 * Pure business logic: order transitions, reservation, grouping, markup, wallet math.
 * No I/O and no imports from apps, the database or integrations (ARCHITECTURE.md §4).
 * Features add modules here; eslint.config.ts and boundary.test.ts enforce the import rule.
 */

/** Exhaustiveness helper for discriminated unions. */
export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${JSON.stringify(value)}`);
}

export * from "./policy";
export * from "./clients";
