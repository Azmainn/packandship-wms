import { describe, expect, it } from "vitest";
import { headerState, rowLocked, toggleHeader, toggleRow } from "./selection";

const set = (...ids: string[]) => new Set(ids);

describe("toggleRow (AC-7)", () => {
  it("adds and removes a row by id", () => {
    const a = toggleRow(set(), "r1", 5);
    expect([...a]).toEqual(["r1"]);
    expect([...toggleRow(a, "r1", 5)]).toEqual([]);
  });

  it("refuses a new row at the cap but still lets a pick be removed", () => {
    const full = set("a", "b");
    const add = toggleRow(full, "c", 2);
    expect(add).toBe(full);
    expect([...toggleRow(full, "a", 2)]).toEqual(["b"]);
  });

  it("does not change the set it was given", () => {
    const before = set("a");
    toggleRow(before, "b", 5);
    expect([...before]).toEqual(["a"]);
  });
});

describe("rowLocked", () => {
  it("locks only unpicked rows once the cap is reached", () => {
    expect(rowLocked(set("a", "b"), "c", 2)).toBe(true);
    expect(rowLocked(set("a", "b"), "a", 2)).toBe(false);
    expect(rowLocked(set("a"), "c", 2)).toBe(false);
  });
});

describe("headerState", () => {
  it("is none, some or all for the current page only", () => {
    expect(headerState(set("x"), ["a", "b"])).toBe("none");
    expect(headerState(set("a", "x"), ["a", "b"])).toBe("some");
    expect(headerState(set("a", "b", "x"), ["a", "b"])).toBe("all");
    expect(headerState(set(), [])).toBe("none");
  });
});

describe("toggleHeader (AC-7)", () => {
  it("picks this page's unpicked rows and keeps other pages' picks", () => {
    const r = toggleHeader(set("p1"), ["a", "b", "c"], 10);
    expect([...r].sort()).toEqual(["a", "b", "c", "p1"]);
  });

  it("fills from the top only up to the cap", () => {
    const r = toggleHeader(set("p1", "b"), ["a", "b", "c", "d"], 3);
    expect([...r].sort()).toEqual(["a", "b", "p1"]);
  });

  it("clears this page's rows when the whole page is picked, leaving other pages", () => {
    const r = toggleHeader(set("p1", "a", "b"), ["a", "b"], 10);
    expect([...r]).toEqual(["p1"]);
  });

  it("from a mixed page, picks the rest rather than clearing", () => {
    const r = toggleHeader(set("a"), ["a", "b"], 10);
    expect([...r].sort()).toEqual(["a", "b"]);
  });

  it("does nothing on an empty page", () => {
    const r = toggleHeader(set("p1"), [], 10);
    expect([...r]).toEqual(["p1"]);
  });

  it("at the cap with nothing picked on this page, picks nothing", () => {
    const r = toggleHeader(set("p1", "p2"), ["a"], 2);
    expect([...r].sort()).toEqual(["p1", "p2"]);
  });
});
