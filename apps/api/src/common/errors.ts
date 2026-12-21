import { HttpException } from "@nestjs/common";
import type { z } from "zod";

/** Our error shape on every route: `{ code, message, details? }` (CLAUDE.md conventions). */
export class ApiError extends HttpException {
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(details ? { code, message, details } : { code, message }, status);
  }
}

/**
 * Validates request input with Zod (CLAUDE.md rule 10). A failure is a `422` naming
 * the fields and rules, never echoing the values.
 */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ApiError(422, "VALIDATION_FAILED", "Some fields are missing or invalid", {
    issues: result.error.issues.map((i) => ({ path: i.path.join("."), code: i.code })),
  });
}
