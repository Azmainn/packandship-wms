import { afterEach, describe, expect, it, vi } from "vitest";
import { healthSchema, loadHealth } from "./health";

const down = { status: "error", info: {}, error: {}, details: { database: { status: "down" } } };

describe("healthSchema", () => {
  it("accepts the API's health response", () => {
    const body = { status: "ok", info: {}, error: {}, details: { database: { status: "up" } } };
    expect(healthSchema.parse(body).details.database?.status).toBe("up");
  });

  it("rejects anything else", () => {
    expect(healthSchema.safeParse({ status: "great" }).success).toBe(false);
    expect(healthSchema.safeParse("<html>").success).toBe(false);
  });
});

describe("loadHealth", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (res: Response) => vi.stubGlobal("fetch", () => Promise.resolve(res));

  it("a 503 still says which part is down", async () => {
    answer(Response.json(down, { status: 503 }));
    expect(await loadHealth()).toEqual({
      status: "error",
      details: { database: { status: "down" } },
    });
  });

  it("an answer that is not the API's is a failure", async () => {
    answer(new Response("<html>", { status: 502 }));
    await expect(loadHealth()).rejects.toThrow();
  });
});
