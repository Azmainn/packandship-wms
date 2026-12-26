/**
 * A failed query carries the values it was sent, and one of them can be a customer's address
 * or a note. Drizzle puts them in the error's message, so in its stack, and in `params`;
 * Postgres puts the row in `detail`. A value may hold line breaks and even look like a line of
 * a stack, so no pattern can find its end in the text. Here the values are known: they are
 * taken out of the error itself, before anything turns it into text.
 */
type QueryError = Error & { query: string; params: unknown[] };

export const isQueryError = (value: unknown): value is { query: string; params: unknown[] } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Partial<QueryError>).query === "string" &&
  Array.isArray((value as Partial<QueryError>).params);

/** An error and the errors behind it, the outer one first. Ends on a cause that points back. */
export function chainOf(error: unknown): Error[] {
  const chain: Error[] = [];
  for (let e = error; e instanceof Error && !chain.includes(e); e = e.cause) chain.push(e);
  return chain;
}

/** Gives an error another message, in its stack as well, and keeps the frames. */
function setMessage(error: Error, message: string): void {
  const at = error.stack?.indexOf(error.message) ?? -1;
  // The old message is known in full, so what follows it are the real frames.
  const frames = at < 0 ? "" : error.stack!.slice(at + error.message.length);
  error.stack = `${error.name}: ${message}${frames}`;
  error.message = message;
}

/** SQLSTATE class 22, "data exception": the only messages in which Postgres quotes a value. */
const QUOTES_A_VALUE = /^22/;

/**
 * Takes the values out of every query error in the chain, in place. The SQL, the SQLSTATE, the
 * constraint and the frames stay. Safe to call again, and on anything.
 */
export function dropQueryValues(error: unknown): void {
  const chain = chainOf(error);
  chain.forEach((e, i) => {
    if (isQueryError(e)) {
      if (e.message.includes("\nparams: ")) {
        setMessage(e, `Failed query: ${e.query}\n(values removed)`);
      }
      e.params = [];
      return;
    }
    if (!isQueryError(chain[i - 1])) return;
    // Postgres' own error, right behind the query's.
    const pg = e as Error & { code?: unknown; detail?: unknown; where?: unknown };
    delete pg.detail;
    delete pg.where;
    if (typeof pg.code === "string" && QUOTES_A_VALUE.test(pg.code)) {
      setMessage(pg, `data exception ${pg.code}`);
    }
  });
}
