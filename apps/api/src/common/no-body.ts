import { z } from "zod";
import { parseInput } from "./errors";

const noBodySchema = z.strictObject({});

/**
 * For a command that takes no input: anything in the body is refused. A request with no body
 * at all is as empty as `{}`.
 */
export function parseNoBody(body: unknown): void {
  parseInput(noBodySchema, body ?? {});
}
