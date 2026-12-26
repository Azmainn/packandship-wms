import { isPostgresError, isQueryError } from "./query-error";
import { scrubText } from "./scrub";

const CENSORED = "[redacted]";

/** Compared with the key in lower case without `_`, `-` or spaces: `x-api-key` is `xapikey`. */
const SECRET_KEY =
  /password|passwd|passphrase|secret|token|authorization|cookie|credential|apikey|privatekey|signingkey|encryptionkey|indexkey|backupcode|recoverycode|totp|session|cardnumber/;
const CUSTOMER_KEY = /email|phone|address[12]?$|postalcode|shipto|firstname|lastname|fullname/;
/** Too short to look for inside other names (`author`, `capacity`, `context`). */
const WHOLE_KEY = new Set(["auth", "otp", "jwt", "sid", "city", "zip", "street", "company"]);
/** What people write in an order note: its input, its stored form and its answer (spec 0018). */
const NOTE_KEY = new Set(["body", "bodyenc", "text"]);

// Every part below has a length limit, so a long text costs time in proportion to its
// length: callers choose some of what we log.
/** `://user:password@` in a connection string; a raw password can hold a `/` or an `@`. */
const URL_LOGIN = /(?<!https?)(:\/\/)[^/\s@:]{0,100}:[^\s@]{0,300}@(?:[^\s"'<>@]{0,300}@){0,3}/g;
/** The same in a web address, where `://host:4000/x@y` is a port and a path, not a login. */
const HTTP_LOGIN =
  /(https?:\/\/)[^/\s@:]{0,100}:(?!\d{1,5}[/?#])[^\s@]{0,300}@(?:[^\s"'<>@]{0,300}@){0,3}/g;
/** A header with a secret takes the rest of its line with it. */
const HEADER = /\b((?:authorization|cookie)[\\"']{0,3}\s{0,3}[:=]\s{0,3})[^\r\n]+/gi;
const BEARER = /\b(bearer\s{1,3})[\w.~+/=-]{8,}/gi;
/** `token=...`, `"password": "..."`, `client_secret = ...` and the like in free text. */
const NAMED_VALUE =
  /((?:password|passwd|secret|token|credential|api[_-]?key)[\w-]{0,40}[\\"']{0,3}\s{0,3}[=:]\s{0,3})(?:"[^"\r\n]{0,500}"|'[^'\r\n]{0,500}'|[\\"']{0,3}[^\s&"',;\\]+)/gi;

/** True when a field with this name may hold a secret or a customer's details. */
export function isSensitiveKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[_\-\s]/g, "");
  return (
    SECRET_KEY.test(name) || CUSTOMER_KEY.test(name) || WHOLE_KEY.has(name) || NOTE_KEY.has(name)
  );
}

/** Any text on its way to the log or Sentry. */
export function redactText(text: string): string {
  return scrubText(text, (t) =>
    t
      .replace(URL_LOGIN, `$1${CENSORED}@`)
      .replace(HTTP_LOGIN, `$1${CENSORED}@`)
      .replace(HEADER, `$1${CENSORED}`)
      .replace(BEARER, `$1${CENSORED}`)
      .replace(NAMED_VALUE, `$1${CENSORED}`),
  );
}

/** `emailVerified: true` says nothing secret. */
const isFlag = (value: unknown) => value === null || typeof value === "boolean";

/** Fields that hold the values of a failed query, whatever they are. */
function holdsValues(owner: object, key: string): boolean {
  if (key === "params") return isQueryError(owner);
  return (key === "detail" || key === "where") && isPostgresError(owner);
}

/** A copy with every sensitive field censored, at any depth, and every string cleaned. */
export function redact(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        !isFlag(v) && (isSensitiveKey(k) || holdsValues(value, k)) ? CENSORED : redact(v),
      ]),
    );
  }
  return value;
}
