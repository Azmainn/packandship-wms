import { testKey } from "@pns/db/testing";

/** Every way the two data keys can be wrong, for each place that checks them (spec 0016 AC-1). */
export function badDataKeys() {
  const key = testKey();
  const other = testKey();
  const short = Buffer.alloc(31, 9).toString("base64");
  const encryption = (rule: string) => `DATA_ENCRYPTION_KEYS: ${rule}`;
  const index = (rule: string) => `DATA_INDEX_KEY: ${rule}`;
  const cases: [string, Record<string, string>, string][] = [
    [
      "no encryption key",
      { DATA_ENCRYPTION_KEYS: "" },
      encryption("missing (for a first setup: k1: followed by the output of `openssl"),
    ],
    [
      "no index key",
      { DATA_INDEX_KEY: "" },
      index("missing (for a first setup: the output of `openssl rand -base64 32`)"),
    ],
    [
      "an encryption key with no id",
      { DATA_ENCRYPTION_KEYS: key },
      encryption("entry 1 must be kid:base64key"),
    ],
    [
      "a 31 byte encryption key",
      { DATA_ENCRYPTION_KEYS: `k1:${short}` },
      encryption("entry 1 must be 32 bytes, base64 encoded"),
    ],
    ["a 31 byte index key", { DATA_INDEX_KEY: short }, index("must be 32 bytes, base64 encoded")],
    [
      "an unpadded key",
      { DATA_INDEX_KEY: key.replace("=", "") },
      index("must be 32 bytes, base64 encoded"),
    ],
    [
      "a key id listed twice",
      { DATA_ENCRYPTION_KEYS: `k1:${key},k1:${other}` },
      encryption("entry 2 has a key id that is listed twice"),
    ],
    [
      "an index key equal to an encryption key",
      { DATA_ENCRYPTION_KEYS: `k1:${other},k0:${key}`, DATA_INDEX_KEY: key },
      index("must differ from every encryption key"),
    ],
  ];
  // The first characters of each value: no error may hold even a part of a key.
  const secrets = [key, other, short].map((k) => k.slice(0, 8));
  return cases.map(([name, env, message]) => ({ name, env, message, secrets }));
}
