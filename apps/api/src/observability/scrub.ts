const EMAIL = /[^\s@"'<>]+@[^\s@"'<>]+\.[A-Za-z]{2,}/g;
// Drizzle's DrizzleQueryError message is "Failed query: <sql>\nparams: <values>". The
// values can be anything (IP addresses, emails, ciphertext), so they go; the SQL stays.
const QUERY_PARAMS = /\nparams: [\s\S]*?(?=\n\s+at |$)/g;

/** Remove values that can hold customer details from an error message or stack (spec 0007). */
export function scrubText(text: string): string {
  const out = text.replace(QUERY_PARAMS, "\nparams: [redacted]");
  // The log mail transport's own line keeps its address: it exists to show who the
  // mail went to, and the API refuses it once real customer data exists (spec 0004).
  return out.startsWith("[mail:log] ") ? out : out.replace(EMAIL, "[email]");
}
