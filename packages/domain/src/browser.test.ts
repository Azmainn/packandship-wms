import { expect, it } from "vitest";
import * as browser from "./browser";

// This list changes on purpose only: every name here can be read by anyone who opens the
// web app, a client included. Never pricing, markup or cost (CLAUDE.md rule 8).
it("lets exactly these reach the browser", () => {
  expect(Object.keys(browser).sort()).toEqual([
    "ADDRESS_PROBLEMS",
    "CLIENT_ROLES",
    "DIRECT_ORDER_SOURCES",
    "EARLY_ORDER_STATUSES",
    "HOLD_REASONS",
    "HOLD_REASON_LABELS",
    "OPEN_ORDER_STATUSES",
    "ORDER_COMMANDS",
    "ORDER_SOURCES",
    "ORDER_STATUSES",
    "ORDER_STATUS_LABELS",
    "READINESS_BLOCKERS",
    "READINESS_BLOCKER_LABELS",
    "RECHECK_CAUSES",
    "ROLES",
    "STOCK_STATES",
    "clientCreateInputSchema",
    "isDirectOrderSource",
    "roleKind",
    "suggestClientCode",
  ]);
});
