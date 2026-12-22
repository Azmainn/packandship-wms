import { scrubText } from "./scrub";

const CENSORED = "[redacted]";

/** Compared with the key in lower case without `_`, `-` or spaces: `x-api-key` is `xapikey`. */
const SECRET_KEY =
  /password|passwd|secret|token|authorization|cookie|credential|apikey|privatekey|signingkey|encryptionkey|indexkey|backupcode|totp/;
const CUSTOMER_KEY = /email|phone|address[12]|postalcode|shipto/;

/** `://user:password@` in a connection string or URL; a raw password can hold a `/`. */
const URL_LOGIN = /(:\/\/)[^/\s@:]*:[^\s@]*@/g;
/** `token=...`, `client_secret=...` and the like in free text. */
const NAMED_VALUE =
  /\b([\w-]*(?:password|secret|token|credential|api[_-]?key)[\w-]*=)[^\s&"',;]+/gi;

/** True when a field with this name may hold a secret or a customer's details. */
export function isSensitiveKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[_\-\s]/g, "");
  return SECRET_KEY.test(name) || CUSTOMER_KEY.test(name);
}

/** Any text on its way to the log or Sentry. */
export function redactText(text: string): string {
  return scrubText(text.replace(URL_LOGIN, `$1${CENSORED}@`).replace(NAMED_VALUE, `$1${CENSORED}`));
}

/** A copy with every sensitive field censored, at any depth, and every string cleaned. */
export function redact(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, isSensitiveKey(k) ? CENSORED : redact(v)]),
    );
  }
  return value;
}
