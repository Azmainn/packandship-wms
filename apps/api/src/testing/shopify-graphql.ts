// As much of GraphQL as the rehearsal store needs (`shopify-server.ts`): one named query
// or mutation with variables, arguments, nested fields and inline fragments. It answers with the asked fields only,
// and a field that the made up object does not have is an error, as on the real API: a query that
// asks for something Shopify's documentation does not name fails the rehearsal.

type Value = { variable: string } | { is: unknown };
type Selection =
  | { kind: "field"; name: string; args: Record<string, Value>; inner: Selection[] | null }
  | { kind: "on"; type: string; inner: Selection[] };

/** An error of a query that is not valid, as `errors[n]` of the answer. */
export interface QueryError {
  message: string;
  extensions: { code: string };
}

function parse(text: string): Selection[] {
  const tokens = text.match(/\.\.\.|[A-Za-z_]\w*|\$\w+|-?\d+|"[^"]*"|[{}():!]/g) ?? [];
  let at = 0;
  const next = () => {
    const token = tokens[at++];
    if (token === undefined) throw new Error("the query ends too early");
    return token;
  };
  const expect = (wanted: string) => {
    const token = next();
    if (token !== wanted) throw new Error(`the query has ${token} in place of ${wanted}`);
  };
  const value = (): Value => {
    const token = next();
    if (token.startsWith("$")) return { variable: token.slice(1) };
    if (/^-?\d/.test(token)) return { is: Number(token) };
    return { is: token.replaceAll('"', "") };
  };
  const selections = (): Selection[] => {
    expect("{");
    const found: Selection[] = [];
    while (tokens[at] !== "}") {
      const name = next();
      if (name === "...") {
        expect("on");
        found.push({ kind: "on", type: next(), inner: selections() });
        continue;
      }
      const args: Record<string, Value> = {};
      if (tokens[at] === "(") {
        at++;
        while (tokens[at] !== ")") {
          const arg = next();
          expect(":");
          args[arg] = value();
        }
        at++;
      }
      found.push({ kind: "field", name, args, inner: tokens[at] === "{" ? selections() : null });
    }
    at++;
    return found;
  };
  const kind = next();
  if (kind !== "query" && kind !== "mutation") throw new Error(`the query begins with ${kind}`);
  next();
  // The types of the variables are not checked.
  while (tokens[at] !== "{") at++;
  return selections();
}

/** Runs a query over plain objects; a function on one is a field with arguments. */
export function runQuery(
  text: string,
  variables: Record<string, unknown>,
  root: object,
): { data: unknown; errors: QueryError[] } {
  const errors: QueryError[] = [];
  const read = (from: unknown, inner: Selection[] | null, path: string): unknown => {
    if (from === null) return null;
    if (Array.isArray(from)) return from.map((one) => read(one, inner, path));
    if (typeof from !== "object") {
      if (inner) errors.push(invalid(`${path} has no fields`));
      return from;
    }
    if (!inner) {
      errors.push(invalid(`Field '${path}' must have selections`));
      return null;
    }
    const source = from as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const one of inner) {
      if (one.kind === "on") {
        if (source.__typename === one.type) Object.assign(out, read(source, one.inner, path));
        continue;
      }
      if (!Object.hasOwn(source, one.name)) {
        errors.push(invalid(`Field '${path}.${one.name}' doesn't exist`));
        continue;
      }
      const field = source[one.name];
      const args = Object.fromEntries(
        Object.entries(one.args).map(([name, value]) => [
          name,
          "variable" in value ? variables[value.variable] : value.is,
        ]),
      );
      const found =
        typeof field === "function" ? (field as (a: typeof args) => unknown)(args) : field;
      out[one.name] = read(found, one.inner, `${path}.${one.name}`);
    }
    return out;
  };
  return { data: read(root, parse(text), "query"), errors };
}

const invalid = (message: string): QueryError => ({
  message,
  extensions: { code: "undefinedField" },
});
