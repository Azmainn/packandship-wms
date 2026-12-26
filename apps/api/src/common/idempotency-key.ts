import { z } from "zod";
import { parseInput } from "./errors";

export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";

/** In small letters, so one key is always the same text. */
const headerSchema = z.object({ [IDEMPOTENCY_KEY_HEADER]: z.uuid().toLowerCase() });

/**
 * The request key of a command that must run once, from its required header. The caller makes
 * one UUID for one intent and sends the same one on every retry. Missing or malformed is a
 * `422` at `idempotency-key`. Every route with such a key reads it here (spec 0016 AC-8):
 *
 *     create(@Headers(IDEMPOTENCY_KEY_HEADER) key: unknown) { idempotencyKey(key) }
 */
export function idempotencyKey(value: unknown): string {
  return parseInput(headerSchema, { [IDEMPOTENCY_KEY_HEADER]: value })[IDEMPOTENCY_KEY_HEADER];
}
