// Both parts have a length limit (that of a real address), so a long string costs time in
// proportion to its length and not to its square: anyone can send us a long URL.
const EMAIL = /[^\s@"'<>]{1,64}@[^\s@"'<>]{1,255}\.[A-Za-z]{2,}/g;
/** Longer strings are cut before they are cleaned: a log line needs no more. */
const MAX_LENGTH = 20_000;
// Drizzle's DrizzleQueryError message is "Failed query: <sql>\nparams: <values>". The
// values can be anything (an address, a note of several lines), so text alone cannot tell
// where they end: a line of a value may look like a line of the stack. Everything after them
// goes, the stack too. An error that is still an object keeps its stack: `@pns/db`, `query-error.ts`.
const QUERY_PARAMS = /\nparams: [\s\S]*$/;

/**
 * Cuts a long text. An address across the cut would be too broken to recognise, so when
 * the last word holds an @, its end (longer than any address) goes too.
 */
function shorten(text: string): string {
  if (text.length <= MAX_LENGTH) return text;
  let from = MAX_LENGTH;
  while (from > MAX_LENGTH - 400 && !/\s/.test(text[from - 1]!)) from--;
  const end = text.slice(from, MAX_LENGTH).includes("@") ? from : MAX_LENGTH;
  return `${text.slice(0, end)} [cut]`;
}

/**
 * Remove values that can hold customer details from an error message or stack (spec 0007).
 * `clean` runs on the shortened text, before the addresses go.
 */
export function scrubText(text: string, clean = (t: string) => t): string {
  const out = clean(shorten(text).replace(QUERY_PARAMS, "\nparams: [redacted]"));
  // The log mail transport's own line keeps its address: it exists to show who the
  // mail went to, and the API refuses it once real customer data exists (spec 0004).
  return out.startsWith("[mail:log] ") ? out : out.replace(EMAIL, "[email]");
}
