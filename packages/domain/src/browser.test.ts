import { expect, it } from "vitest";
import * as browser from "./browser";

// This list changes on purpose only: every name here can be read by anyone who opens the
// web app, a client included. Never pricing, markup or cost (CLAUDE.md rule 8).
it("lets exactly these reach the browser", () => {
  expect(Object.keys(browser).sort()).toEqual([
    "CLIENT_ROLES",
    "ROLES",
    "clientCreateInputSchema",
    "roleKind",
    "suggestClientCode",
  ]);
});
