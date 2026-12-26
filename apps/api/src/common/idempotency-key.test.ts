import { expect, it } from "vitest";
import { ApiError } from "./errors";
import { idempotencyKey } from "./idempotency-key";

const SAMPLE_UUID = "0b9a8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

it("reads a UUID, always in small letters (spec 0016 AC-8)", () => {
  expect(idempotencyKey(SAMPLE_UUID)).toBe(SAMPLE_UUID);
  expect(idempotencyKey(SAMPLE_UUID.toUpperCase())).toBe(SAMPLE_UUID);
});

it.each([
  undefined,
  "",
  "not-a-key",
  `${SAMPLE_UUID}, ${SAMPLE_UUID}`,
  `${SAMPLE_UUID} `,
  [SAMPLE_UUID],
])("refuses %j at its header, without echoing it", (value) => {
  try {
    idempotencyKey(value);
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    const e = error as ApiError;
    expect(e.getStatus()).toBe(422);
    expect(e.getResponse()).toEqual({
      code: "VALIDATION_FAILED",
      message: "Some fields are missing or invalid",
      details: { issues: [{ path: "idempotency-key", code: expect.any(String) as string }] },
    });
  }
});
