import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { open, rm, type FileHandle } from "node:fs/promises";
import { resolve } from "node:path";
import { Transform, type TransformCallback } from "node:stream";

/**
 * Backup file format (spec 0007, AC-6, AC-7), version 1:
 *   "PNSBAK1\n" | u16 BE wrapped key length | wrapped key | 12 byte IV | ciphertext | 16 byte tag
 * A fresh AES-256-GCM key per backup, wrapped with the owner's RSA public key
 * (OAEP, SHA-256). Render holds only the public key; the private key stays offline.
 */
export const BACKUP_MAGIC = Buffer.from("PNSBAK1\n", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const RSA_BITS = 4096;

/** Accepts a PEM public key, or the same PEM base64 encoded onto one line (env friendly). */
export function parsePublicKey(value: string): KeyObject {
  const pem = value.includes("-----BEGIN")
    ? value
    : Buffer.from(value.trim(), "base64").toString("utf8");
  // `createPublicKey` would take it and quietly derive the public half.
  if (pem.includes("PRIVATE KEY")) {
    throw new Error(
      "BACKUP_PUBLIC_KEY holds a private key. Remove it from Render and make a new pair: this one is no longer secret",
    );
  }
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) {
    throw new Error("BACKUP_PUBLIC_KEY must be an RSA key of 3072 bits or more");
  }
  return key;
}

/** A new owner key pair: the private PEM (keep offline) and the public key for Render. */
export function generateBackupKeyPair(): { privatePem: string; publicKeyEnv: string } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: RSA_BITS,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { privatePem: privateKey, publicKeyEnv: Buffer.from(publicKey).toString("base64") };
}

/** A transform that writes the header, then the ciphertext, then the GCM tag. */
export function encryptStream(publicKey: KeyObject): Transform {
  const dataKey = randomBytes(32);
  const iv = randomBytes(IV_BYTES);
  const wrapped = publicEncrypt(
    { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    dataKey,
  );
  const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(wrapped.length);
  let headerSent = false;
  return new Transform({
    transform(chunk: Buffer, _enc, done: TransformCallback) {
      if (!headerSent) {
        this.push(Buffer.concat([BACKUP_MAGIC, length, wrapped, iv]));
        headerSent = true;
      }
      done(null, cipher.update(chunk));
    },
    flush(done: TransformCallback) {
      if (!headerSent) this.push(Buffer.concat([BACKUP_MAGIC, length, wrapped, iv]));
      this.push(cipher.final());
      done(null, cipher.getAuthTag());
    },
  });
}

/**
 * Decrypts a backup file written by `encryptStream` into `outPath`. The tag is
 * checked at the end; on a wrong key or a changed file it throws and removes the
 * partial output it created. An existing `outPath` is never touched (`wx`).
 */
export async function decryptFile(
  inPath: string,
  outPath: string,
  privateKeyPem: string,
): Promise<void> {
  if (resolve(inPath) === resolve(outPath)) {
    throw new Error("the output file must differ from the backup file");
  }
  const input = await open(inPath, "r");
  let output: FileHandle;
  try {
    output = await open(outPath, "wx", 0o600);
  } catch (error) {
    await input.close();
    throw error;
  }
  let done = false;
  try {
    const { size } = await input.stat();
    const head = Buffer.alloc(BACKUP_MAGIC.length + 2);
    await input.read(head, 0, head.length, 0);
    if (!head.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) {
      throw new Error("not a Pack and Ship backup (bad header)");
    }
    const wrappedLength = head.readUInt16BE(BACKUP_MAGIC.length);
    const wrapped = Buffer.alloc(wrappedLength);
    let pos = head.length;
    await input.read(wrapped, 0, wrappedLength, pos);
    pos += wrappedLength;
    const iv = Buffer.alloc(IV_BYTES);
    await input.read(iv, 0, IV_BYTES, pos);
    pos += IV_BYTES;
    const tag = Buffer.alloc(TAG_BYTES);
    const end = size - TAG_BYTES;
    if (end < pos) throw new Error("backup file is truncated");
    await input.read(tag, 0, TAG_BYTES, end);

    const dataKey = privateDecrypt(
      { key: privateKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      wrapped,
    );
    const decipher = createDecipheriv("aes-256-gcm", dataKey, iv);
    decipher.setAuthTag(tag);
    const chunk = Buffer.alloc(1 << 20);
    while (pos < end) {
      const want = Math.min(chunk.length, end - pos);
      const { bytesRead } = await input.read(chunk, 0, want, pos);
      if (bytesRead === 0) throw new Error("backup file is truncated");
      pos += bytesRead;
      await output.write(decipher.update(chunk.subarray(0, bytesRead)));
    }
    await output.write(decipher.final());
    done = true;
  } finally {
    await input.close();
    await output.close();
    // Only this call created outPath, so only a failed call removes it.
    if (!done) await rm(outPath, { force: true });
  }
}
