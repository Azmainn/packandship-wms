import { describe, expect, it } from "vitest";
import { healthSchema } from "./health-schema";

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
