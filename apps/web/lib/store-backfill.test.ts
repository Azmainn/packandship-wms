import type { SyncRun } from "@pns/shared/channels";
import { describe, expect, it } from "vitest";
import { ApiFailure } from "./api";
import {
  carriesOn,
  fromErrors,
  importCounts,
  importLine,
  lastBackfill,
  readFrom,
} from "./store-backfill";

// Spec 0022 AC-14: the pure parts of bringing in a store's open orders.
const run = (over: Partial<SyncRun> = {}): SyncRun => ({
  id: "00000000-0000-4000-8000-000000000001",
  kind: "backfill",
  status: "done",
  from: "2026-12-01",
  seen: 4,
  created: 2,
  alreadyThere: 1,
  skipped: 1,
  refused: 0,
  unreadable: 0,
  startedAt: "2026-12-28T10:00:00Z",
  finishedAt: "2026-12-28T10:01:00Z",
  errorCode: null,
  ...over,
});
const products = (over: Partial<SyncRun> = {}) => run({ kind: "products", from: null, ...over });
const failed = (errorCode: string) => run({ status: "failed", errorCode });

describe("the day", () => {
  it("is sent as it is, and asked for when it is empty or no day", () => {
    expect(readFrom("2026-12-01")).toEqual({ ok: true, body: { from: "2026-12-01" } });
    for (const from of ["", "2026-02-31", "soon"]) {
      expect(readFrom(from)).toEqual({ ok: false, errors: { from: "Pick a day." } });
    }
  });

  it("a refused day is said at its field, anything else on the form", () => {
    const refusal = (code: string) => fromErrors(new ApiFailure(422, code, "No."));
    expect(refusal("FROM_TOO_OLD")).toEqual({ from: "Pick a day in the last 59 days." });
    expect(refusal("FROM_IN_FUTURE")).toEqual({ from: "Pick today or an earlier day." });
    expect(refusal("SYNC_RUNNING")).toEqual({ form: "No." });
    expect(fromErrors(new Error("x")).form).toBeTruthy();
  });

  it("carries on only from the day of an import that failed", () => {
    expect(carriesOn(failed("UNAVAILABLE"), "2026-12-01")).toBe(true);
    expect(carriesOn(failed("UNAVAILABLE"), "2026-12-02")).toBe(false);
    expect(carriesOn(run(), "2026-12-01")).toBe(false);
    expect(carriesOn(undefined, "2026-12-01")).toBe(false);
  });
});

describe("the last import", () => {
  it("is the newest run that brought in orders", () => {
    const last = run();
    expect(lastBackfill([products(), last, failed("UNAVAILABLE")])).toBe(last);
    expect(lastBackfill([products()])).toBeUndefined();
  });

  it("is said in one line", () => {
    const busy = { status: "running", finishedAt: null } as const;
    expect(importLine([])).toBe("No orders were imported yet.");
    expect(importLine([products()])).toBe("No orders were imported yet.");
    expect(importLine([run(busy)])).toBe("Importing orders…");
    expect(importLine([products(busy), run()])).toContain("being read now");
    expect(importLine([products(), run()])).toBe("The last import is done.");
  });

  it.each([
    ["STORE_NOT_ACTIVE", "Resume the store"],
    ["CLIENT_ARCHIVED", "client is archived"],
    ["STORE_DISCONNECTED", "Connect it"],
    ["TOKEN_REFUSED", "Connect it"],
    ["ACCESS_MISSING", "customer data"],
    ["BLOCKED", "Then import again."],
    ["RUN_LOST", "no progress for 2 hours"],
    ["UNAVAILABLE", "Import again."],
    ["SOMETHING_NEW", "Import again."],
  ])("a failure with %s says what to do", (code, text) => {
    expect(importLine([failed(code)])).toContain(text);
  });

  it("shows refused and unreadable orders only when there are any", () => {
    expect(importCounts(run())).toEqual([
      { label: "New orders", count: 2 },
      { label: "Already here", count: 1 },
      { label: "Nothing to ship", count: 1 },
    ]);
    expect(importCounts(run({ refused: 1, unreadable: 3 })).slice(3)).toEqual([
      { label: "Refused", count: 1 },
      { label: "Could not be read", count: 3 },
    ]);
  });
});
