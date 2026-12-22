import { describe, expect, it } from "vitest";
import { listState, pageUrl } from "./paged-list";

describe("listState", () => {
  const data = { items: [1] };

  it("keeps the loaded rows when a refresh fails", () => {
    expect(listState({ data, isError: true })).toBe("ready");
    expect(listState({ data: { items: [] }, isError: true })).toBe("empty");
  });

  it("covers loading, ready, empty, and a first load that failed", () => {
    expect(listState({ data: undefined, isError: false })).toBe("loading");
    expect(listState({ data, isError: false })).toBe("ready");
    expect(listState({ data: { items: [] }, isError: false })).toBe("empty");
    expect(listState({ data: undefined, isError: true })).toBe("error");
  });
});

it("asks for 50 a page, with the cursor when there is one", () => {
  expect(pageUrl("/api/v1/clients", null)).toBe("/api/v1/clients?limit=50");
  expect(pageUrl("/api/v1/clients", "a b/c")).toBe("/api/v1/clients?limit=50&cursor=a+b%2Fc");
});
