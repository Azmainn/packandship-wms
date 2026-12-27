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

type PostgresError = Error & { code?: unknown; detail?: unknown; where?: unknown };

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** Postgres' own error, told by its shape, also when it was logged as a plain object. */
export const isPostgresError = (value: object): boolean =>
  "severity" in value &&
  "code" in value &&
  typeof value.code === "string" &&
  SQLSTATE.test(value.code);

/** Postgres' errors in a chain: by their shape, and whatever stands right behind a query error. */
const postgresErrorsOf = (chain: Error[]): PostgresError[] =>
  chain.filter((e, i) => !isQueryError(e) && (isPostgresError(e) || isQueryError(chain[i - 1])));

const sqlState = (e: PostgresError): string | undefined =>
  typeof e.code === "string" && SQLSTATE.test(e.code) ? e.code : undefined;

/** The SQLSTATE of the first of Postgres' errors in the chain. */
export const sqlStateOf = (error: unknown): string | undefined =>
  postgresErrorsOf(chainOf(error)).map(sqlState).find(Boolean);

/**
 * The message for an error of SQLSTATE class 22, "data exception": the only ones in which
 * Postgres quotes a value. Undefined for any other: its own message stays.
 */
const withoutValue = (e: PostgresError): string | undefined => {
  const code = sqlState(e);
  return code?.startsWith("22") ? `data exception ${code}` : undefined;
};

/**
 * Whether a message in the chain, so a stack too, still quotes a value. Postgres' `detail` and
 * `where` are fields of their own, in neither.
 */
export function quotesQueryValues(error: unknown): boolean {
  const chain = chainOf(error);
  return (
    chain.some((e) => isQueryError(e) && e.params.length > 0) ||
    postgresErrorsOf(chain).some((e) => (withoutValue(e) ?? e.message) !== e.message)
  );
}

/**
 * Takes the values out of every query error and every error of Postgres in the chain, in place.
 * The SQL, the SQLSTATE, the constraint and the frames stay. Safe to call again. It throws for
 * an error that refuses to be changed: `withoutQueryValues` does not.
 */
export function dropQueryValues(error: unknown): void {
  const chain = chainOf(error);
  for (const e of chain) {
    if (!isQueryError(e)) continue;
    if (e.message.includes("\nparams: ")) {
      setMessage(e, `Failed query: ${e.query}\n(values removed)`);
    }
    e.params = [];
  }
  for (const pg of postgresErrorsOf(chain)) {
    delete pg.detail;
    delete pg.where;
    const message = withoutValue(pg);
    if (message !== undefined) setMessage(pg, message);
  }
}

/** What stands in for an error that can't be cleaned: its name and SQLSTATE, and no text of it. */
function standIn(error: unknown): Error {
  let about = "";
  try {
    const name = error instanceof Error && /^\w{1,60}$/.test(error.name) ? error.name : "";
    about = [name, sqlStateOf(error)].filter(Boolean).join(" ");
  } catch {
    // Not even that can be read.
  }
  return new Error(`An error whose values could not be removed${about && `: ${about}`}`);
}

/**
 * The error, cleaned, for the log and Sentry. Never throws: an error that refuses to be cleaned
 * comes back as a stand-in, so neither the report nor a value is lost to it.
 */
export function withoutQueryValues(error: unknown): unknown {
  try {
    dropQueryValues(error);
    return error;
  } catch {
    return standIn(error);
  }
}
