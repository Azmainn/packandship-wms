import { z } from "zod";

/**
 * Client codes (spec 0009 AC-2): 2 to 12 characters from `A` to `Z`, `0` to `9` and
 * the hyphen, starting and ending with a letter or a digit, stored in capitals. The
 * database holds the same rule (`clients_code_format_check`, migration 0007).
 */
export const CLIENT_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,10}[A-Z0-9]$/;
export const CLIENT_CODE_MIN = 2;
export const CLIENT_CODE_MAX = 12;
export const CLIENT_NAME_MAX = 120;
/** How many characters a suggested code keeps. */
export const SUGGESTED_CODE_LENGTH = 6;

/**
 * Capitals for the ASCII letters only. `String.prototype.toUpperCase` would turn some
 * other letters into valid ones (`ı` to `I`, `ﬀ` to `FF`); those stay as typed and fail
 * the rule instead.
 */
const asciiUpper = (text: string): string => text.replace(/[a-z]+/g, (m) => m.toUpperCase());

/** Trimmed and in capitals, as stored. Does not check the rule. */
export function normalizeClientCode(raw: string): string {
  return asciiUpper(raw.trim());
}

/** True when `code` (already normalized) holds the rule. */
export function isValidClientCode(code: string): boolean {
  return CLIENT_CODE_PATTERN.test(code);
}

/**
 * The code the form suggests from a name: the letters `A` to `Z` and the digits, in
 * capitals, first 6. Null when fewer than 2 remain.
 */
export function suggestClientCode(name: string): string | null {
  const kept = asciiUpper(name)
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, SUGGESTED_CODE_LENGTH);
  return kept.length >= CLIENT_CODE_MIN ? kept : null;
}

/**
 * `POST /api/v1/clients` body. Strict: any key besides `name` and `code` (an org,
 * a warehouse, a status) is refused, so tenant ids never come from the request.
 */
export const clientCreateInputSchema = z.strictObject({
  // One line of visible text: no control, format (zero width) or private use
  // characters (\p{C}), which Postgres may refuse (NUL) or a screen cannot show,
  // and no line or paragraph separator (U+2028, U+2029: \p{Zl}, \p{Zp}).
  name: z
    .string()
    .trim()
    .min(1)
    .max(CLIENT_NAME_MAX)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, "Use visible characters on one line"),
  code: z
    .string()
    .max(200)
    .transform(normalizeClientCode)
    .pipe(z.string().regex(CLIENT_CODE_PATTERN)),
});
export type ClientCreateInput = z.infer<typeof clientCreateInputSchema>;
