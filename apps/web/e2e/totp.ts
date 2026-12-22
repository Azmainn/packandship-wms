import { createHmac } from "node:crypto";
import { Client } from "pg";
import { readState } from "./stack";

/** RFC 6238 TOTP (SHA1, 6 digits, 30 s) from a base32 key, computed independently. */
function totp(base32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of base32.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  }
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const off = mac[mac.length - 1]! & 0xf;
  return String((mac.readUInt32BE(off) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/**
 * A code that signs in now. The app takes each code once (the API's tests prove it), but
 * the specs sign the same person in several times within one 30 second step, so this
 * first makes the throwaway database forget the codes used so far.
 */
export async function freshCode(base32: string): Promise<string> {
  const { baseUrl, dbName } = readState();
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const db = new Client({ connectionString: url.href });
  await db.connect();
  try {
    await db.query("delete from auth.rate_limit where key like 'pns-code:%'");
  } finally {
    await db.end();
  }
  return totp(base32);
}
