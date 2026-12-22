// Both parts have a length limit (that of a real address), so a long string costs time in
// proportion to its length and not to its square: anyone can send us a long URL.
const EMAIL = /[^\s@"'<>]{1,64}@[^\s@"'<>]{1,255}\.[A-Za-z]{2,}/g;
/** Longer strings are cut before they are cleaned: a log line needs no more. */
const MAX_LENGTH = 20_000;
// Drizzle's DrizzleQueryError message is "Failed query: <sql>\nparams: <values>". The
// values can be anything (IP addresses, emails, ciphertext), so they go; the SQL stays.
const QUERY_PARAMS = /\nparams: [\s\S]*?(?=\n\s+at |$)/g;

/** Remove values that can hold customer details from an error message or stack (spec 0007). */
export function scrubText(text: string): string {
  const cut = text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)} [cut]` : text;
  const out = cut.replace(QUERY_PARAMS, "\nparams: [redacted]");
  // The log mail transport's own line keeps its address: it exists to show who the
  // mail went to, and the API refuses it once real customer data exists (spec 0004).
  return out.startsWith("[mail:log] ") ? out : out.replace(EMAIL, "[email]");
}
