/**
 * Where background failures are reported (spec 0006 AC-10). The worker
 * always writes a log line; the API plugs Sentry in as well. Context holds ids and names, never payload values.
 */
export interface ErrorReporter {
  report(message: string, context: Record<string, string | number | boolean | null>): void;
}
