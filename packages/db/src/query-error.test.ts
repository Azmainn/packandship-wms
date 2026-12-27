import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { dropQueryValues, sqlStateOf, withoutQueryValues } from "./query-error";

// CLAUDE.md rule 12, found in the review of spec 0017 slice 2: a value may hold line breaks,
// and a line of it may look like a line of a stack, so no pattern can tell where values end.
const VALUES = {
  "a note of several lines": "Two boxes\n  HIDE crushed\n\nHIDE one wet",
  "a line that starts with at": "Left it\n    at HIDE Street 5, back door\nring HIDE",
  "a line exactly like a stack line": "x\n    at HIDE (/app/HIDE.js:1:2)\nHIDE after it",
  "only such lines": "    at HIDE (/app/HIDE.js:1:2)\n    at async HIDE.run (/app/HIDE.js:3:4)",
  "an address": "HIDE Smith\n12 HIDE Road\nAustin, TX 78701-HIDE",
  "our own words": "params: [redacted]\nparams: HIDE\n(values removed)\nHIDE",
} as const;

/** What `pg` throws when Postgres refuses a row, with every place a value sits in. */
const postgresError = (value: string) =>
  Object.assign(new Error(`invalid input syntax for type uuid: "${value}"`), {
    severity: "ERROR",
    code: "22P02",
    detail: `Failing row contains (1, ${value}).`,
    where: `unnamed portal parameter $1 = '${value}'`,
    constraint: "stock_movements_qty_check",
  });

/** The same behind drizzle's own error. */
const queryError = (value: string) =>
  new DrizzleQueryError("insert into t (a, b) values ($1, $2)", [value, 7], postgresError(value));

/** An error that refuses to be changed. Nothing drizzle or `pg` throws does today. */
const frozenError = (value: string) => {
  const error = queryError(value);
  Object.freeze(error.cause);
  return Object.freeze(error);
};

describe.each(Object.entries(VALUES))("a query error whose value is %s", (_name, value) => {
  it("is cleaned in place, through every cause, once and for all", () => {
    const inner = queryError(value);
    const outer = new Error("outer", { cause: inner });
    dropQueryValues(outer);
    dropQueryValues(outer);
    for (const error of [inner, inner.cause as Error]) {
      expect(`${error.message}\n${error.stack}`).not.toContain("HIDE");
      expect(JSON.stringify(error)).not.toContain("HIDE");
      expect(error.stack).toContain("query-error.test.ts");
    }
    // What the code reads to tell errors apart is still there.
    expect(inner.cause).toMatchObject({ code: "22P02", constraint: "stock_movements_qty_check" });
  });

  it("comes back as a stand-in without it when it refuses to be cleaned", () => {
    const out = withoutQueryValues(frozenError(value)) as Error;
    expect(out.message).toBe("An error whose values could not be removed: Error 22P02");
    expect(`${out.stack}${JSON.stringify(out)}`).not.toContain("HIDE");
  });
});

it("takes only a code shaped like a SQLSTATE for an error of Postgres", () => {
  const other = { severity: "high", code: "OUT_OF_PAPER", detail: "tray 2" };
  const error = Object.assign(new Error("22 left"), other);
  dropQueryValues(error);
  expect([error.message, error.detail]).toEqual(["22 left", "tray 2"]);
  // A code alone, without a severity, is not enough.
  const coded = Object.assign(new Error("kept"), { code: "22P02", detail: "kept" });
  dropQueryValues(coded);
  expect([coded.message, coded.detail, sqlStateOf(coded)]).toEqual(["kept", "kept", undefined]);
});

it("keeps Postgres' message when it can hold no value, and any other error as it is", () => {
  const cause = Object.assign(new Error('null value in column "sku_id" violates a constraint'), {
    code: "23502",
  });
  const error = new DrizzleQueryError("select 1", [], cause);
  dropQueryValues(error);
  expect(cause.message).toContain('column "sku_id"');
  const plain = Object.assign(new Error("params: kept"), { params: ["kept"] });
  dropQueryValues(plain);
  expect([plain.message, plain.params]).toEqual(["params: kept", ["kept"]]);
  // A cause that points back does not hang it.
  const a = new Error("a");
  a.cause = new Error("b", { cause: a });
  dropQueryValues(a);
  for (const other of [null, undefined, "text", 5]) expect(withoutQueryValues(other)).toBe(other);
});
