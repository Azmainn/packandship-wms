import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

/**
 * App level encryption and blind indexes for customer details (spec 0002, CLAUDE.md
 * rule 12). Errors never include a key or a plain value.
 *
 * Stored format: `v1:<kid>:<base64(iv | tag | ciphertext)>`, AES-256-GCM, 12 byte IV,
 * 16 byte tag. The `context` string is bound as associated data, so a ciphertext copied
 * to another field or org fails to decrypt.
 */
export class DataProtectionError extends Error {
  constructor(
    message: string,
    /**
     * What went wrong, for a log or an alert: the text above may name a key id. An unknown key
     * id points to the keys; the other two to the stored value, or to a wrong key under a
     * known id.
     */
    readonly code: "UNKNOWN_KEY_ID" | "DECRYPTION_FAILED" | "NOT_ENCRYPTED" | "BAD_KEY",
  ) {
    super(message);
    this.name = "DataProtectionError";
  }
}

/** The two variables the keys come from (`dataProtectionEnvSchema`). */
type KeyVariable = "DATA_ENCRYPTION_KEYS" | "DATA_INDEX_KEY";

/**
 * A key that breaks a rule. Names the variable, the rule and at most the entry's place in
 * the list: never a key, a part of one, or a key id, which may be a key in the wrong place.
 */
export class DataKeyError extends DataProtectionError {
  constructor(
    readonly variable: KeyVariable,
    readonly rule: string,
  ) {
    super(`${variable} ${rule}`, "BAD_KEY");
    this.name = "DataKeyError";
  }
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KID = /^[A-Za-z0-9_-]{1,32}$/;

export interface DataProtectionKeys {
  /** `kid:base64key,kid:base64key`; the first key encrypts, all keys decrypt. */
  encryptionKeys: string;
  /** base64, 32 bytes. */
  indexKey: string;
}

export interface DataProtection {
  /** The key id new values are written with. */
  readonly activeKeyId: string;
  encryptField(plain: string, context: string): string;
  decryptField(stored: string, context: string): string;
  /** Keyed hash of a whole value, or null when the normalized value is empty. */
  blindIndex(orgId: string, field: string, normalized: string): string | null;
}

function decodeKey(base64: string, variable: KeyVariable, which = ""): Buffer {
  const key = Buffer.from(base64, "base64");
  if (key.length !== KEY_BYTES || key.toString("base64") !== base64.replace(/\s/g, "")) {
    throw new DataKeyError(variable, `${which}must be ${KEY_BYTES} bytes, base64 encoded`);
  }
  return key;
}

function parseKeyring(spec: string): { activeKeyId: string; keys: Map<string, Buffer> } {
  const keys = new Map<string, Buffer>();
  let activeKeyId: string | undefined;
  const entries = spec
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  for (const [i, entry] of entries.entries()) {
    const refuse = (rule: string) => new DataKeyError("DATA_ENCRYPTION_KEYS", rule);
    const sep = entry.indexOf(":");
    const kid = sep > 0 ? entry.slice(0, sep) : "";
    if (!KID.test(kid)) throw refuse(`entry ${i + 1} must be kid:base64key`);
    if (keys.has(kid)) throw refuse(`entry ${i + 1} has a key id that is listed twice`);
    keys.set(kid, decodeKey(entry.slice(sep + 1), "DATA_ENCRYPTION_KEYS", `entry ${i + 1} `));
    activeKeyId ??= kid;
  }
  if (activeKeyId === undefined) throw new DataKeyError("DATA_ENCRYPTION_KEYS", "holds no keys");
  return { activeKeyId, keys };
}

export function createDataProtection(config: DataProtectionKeys): DataProtection {
  const { activeKeyId, keys } = parseKeyring(config.encryptionKeys);
  const indexKey = decodeKey(config.indexKey, "DATA_INDEX_KEY");
  // One key for both jobs would tie the search hashes to the ciphertext's key.
  if ([...keys.values()].some((key) => key.equals(indexKey))) {
    throw new DataKeyError("DATA_INDEX_KEY", "must differ from every encryption key");
  }
  const activeKey = keys.get(activeKeyId) as Buffer;

  return {
    activeKeyId,

    encryptField(plain, context) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", activeKey, iv);
      cipher.setAAD(Buffer.from(context, "utf8"));
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      const packed = Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
      return `v1:${activeKeyId}:${packed}`;
    },

    decryptField(stored, context) {
      const [version, kid, packed, extra] = stored.split(":");
      if (version !== "v1" || !kid || packed === undefined || extra !== undefined) {
        throw new DataProtectionError("not an encrypted value", "NOT_ENCRYPTED");
      }
      const key = keys.get(kid);
      if (!key) throw new DataProtectionError(`unknown key id ${kid}`, "UNKNOWN_KEY_ID");
      const raw = Buffer.from(packed, "base64");
      if (raw.length < IV_BYTES + TAG_BYTES)
        throw new DataProtectionError("ciphertext too short", "NOT_ENCRYPTED");
      const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES));
      decipher.setAAD(Buffer.from(context, "utf8"));
      decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      try {
        return Buffer.concat([
          decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
          decipher.final(),
        ]).toString("utf8");
      } catch {
        throw new DataProtectionError(
          "decryption failed (wrong key, context or tampered value)",
          "DECRYPTION_FAILED",
        );
      }
    },

    blindIndex(orgId, field, normalized) {
      if (normalized === "") return null;
      return createHmac("sha256", indexKey)
        .update(`${orgId}:${field}:${normalized}`, "utf8")
        .digest("base64url");
    },
  };
}

// Normalizers: the API runs a search term through the same function before hashing it.

/** Lowercase, trim, strip accents, collapse inner whitespace. */
export function normalizeText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/g, " ");
}

/** Whole words of a name, normalized and deduplicated ("Jane O'Neil" → jane, o, neil). */
export function nameTokens(value: string): string[] {
  return [
    ...new Set(
      normalizeText(value)
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean),
    ),
  ];
}

/** Digits only; a US number written with its leading country code 1 keeps its last 10. */
export function normalizePhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

/** US: the first 5 digits (ZIP+4 → ZIP). Elsewhere: uppercase, no spaces. */
export function normalizePostalCode(value: string, country: string): string {
  if (country.toUpperCase() === "US") return value.replace(/\D/g, "").slice(0, 5);
  return value.toUpperCase().replace(/\s+/g, "");
}
