import { expect, it } from "vitest";
import * as browser from "./browser";

// This list changes on purpose only: every name here can be read by anyone who opens the
// web app, a client included. Never pricing, markup or cost (CLAUDE.md rule 8).
it("lets exactly these reach the browser", () => {
  expect(Object.keys(browser).sort()).toEqual([
    "ADDRESS_PROBLEMS",
    "CLIENT_NAME_MAX",
    "CLIENT_ROLES",
    "CLIENT_STATUSES",
    "DIRECT_ORDER_SOURCES",
    "EARLY_ORDER_STATUSES",
    "HANDLING_FLAGS",
    "HANDLING_FLAG_LABELS",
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
    "RETURN_ADDRESS_MAX",
    "ROLES",
    "SKU_BARCODES_MAX",
    "SKU_BARCODE_MAX",
    "SKU_CHANGED_FIELDS",
    "SKU_CODE_MAX",
    "SKU_NAME_MAX",
    "SKU_STATUSES",
    "STOCK_STATES",
    "US_REGIONS",
    "clientCommandsFrom",
    "clientCreateInputSchema",
    "clientEditInputSchema",
    "isDirectOrderSource",
    "nextClientStatus",
    "roleKind",
    "skuCreateInputSchema",
    "skuEditInputSchema",
    "suggestClientCode",
  ]);
});
