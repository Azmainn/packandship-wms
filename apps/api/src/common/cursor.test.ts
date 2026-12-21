import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "./cursor";

const id = "0b6e3c4a-6f1e-4d5a-9a8b-1c2d3e4f5a6b";

describe("page cursors", () => {
  it("round trips Postgres text timestamps with microseconds", () => {
    const at = "2026-01-01 00:00:00.123456+00";
    expect(decodeCursor(encodeCursor(at, id))).toEqual([at, id]);
    expect(decodeCursor(encodeCursor("2026-01-01T00:00:00Z", id))[0]).toBe("2026-01-01T00:00:00Z");
  });

  it("refuses dates Postgres would refuse, and anything that isn't a cursor, with a 422", () => {
    for (const bad of [
      encodeCursor("2026-02-30T00:00:00Z", id),
      encodeCursor("2026-01-01 24:00:00+00", id),
      encodeCursor("2026-01-01 00:00:00.1234567+00", id),
      encodeCursor("next tuesday", id),
      encodeCursor("2026-01-01 00:00:00+00", "not-a-uuid"),
      "bad",
    ]) {
      expect(() => decodeCursor(bad), bad).toThrow(expect.objectContaining({ status: 422 }));
    }
  });
});
