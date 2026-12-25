import { z } from "zod";

/**
 * Trimmed text of up to `max` characters on one line, empty allowed. No control, format
 * (zero width) or private use characters (\p{C}), which Postgres may refuse (NUL) or a
 * screen cannot show, and no line or paragraph separator (U+2028, U+2029: \p{Zl}, \p{Zp}).
 */
export const lineOrEmpty = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u, "Use visible characters on one line");

/** The same, with at least one character. */
export const line = (max: number) => lineOrEmpty(max).min(1);
