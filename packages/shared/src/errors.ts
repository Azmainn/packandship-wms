/**
 * Where background failures are reported (spec 0006 AC-10). Today a log line; feature 3
 * plugs Sentry in behind the same port. Context holds ids and names, never payload values.
 */
export interface ErrorReporter {
  report(message: string, context: Record<string, string | number | boolean | null>): void;
}
