import { describe, expect, it } from "vitest";
import { ApiFailure } from "./api";
import { cursorsOf, listState, pageUrl } from "./paged-list";

describe("listState", () => {
  const data = { items: [1] };
  const error = new ApiFailure(503, "UNAVAILABLE", "x");

  it("keeps the loaded rows when a refresh fails", () => {
    expect(listState({ data, isError: true, error })).toBe("ready");
    expect(listState({ data: { items: [] }, isError: true, error })).toBe("empty");
  });

  it("hides the rows once the server says they are not theirs to see", () => {
    for (const status of [403, 404]) {
      const refused = new ApiFailure(status, "NO", "x");
      expect(listState({ data, isError: true, error: refused })).toBe("error");
    }
  });

  it("covers loading, ready, empty, and a first load that failed", () => {
    expect(listState({ data: undefined, isError: false, error: null })).toBe("loading");
    expect(listState({ data, isError: false, error: null })).toBe("ready");
    expect(listState({ data: { items: [] }, isError: false, error: null })).toBe("empty");
    expect(listState({ data: undefined, isError: true, error })).toBe("error");
  });
});

it("asks for 50 a page, with the cursor when there is one", () => {
  expect(pageUrl("/api/v1/clients", null)).toBe("/api/v1/clients?limit=50");
  expect(pageUrl("/api/v1/clients", "a b/c")).toBe("/api/v1/clients?limit=50&cursor=a+b%2Fc");
});

it("starts at page one when the list changes, and keeps its page otherwise", () => {
  const at = { list: "new orders", cursors: [null, "c1"] };
  expect(cursorsOf(at, "new orders")).toEqual([null, "c1"]);
  expect(cursorsOf(at, "shipped orders")).toEqual([null]);
});
