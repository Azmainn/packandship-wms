import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BACKUP_MAGIC,
  decryptFile,
  encryptStream,
  generateBackupKeyPair,
  parsePublicKey,
} from "./backup-crypto";

// Spec 0007, AC-6 and AC-7: only the owner's private key opens a backup.
describe("backup encryption", () => {
  let dir: string;
  const pair = generateBackupKeyPair();
  const publicKey = parsePublicKey(pair.publicKeyEnv);

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pns-crypto-test-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function encrypt(plain: Buffer, name: string): Promise<string> {
    const file = join(dir, name);
    await pipeline(
      Readable.from([plain.subarray(0, 7), plain.subarray(7)]),
      encryptStream(publicKey),
      createWriteStream(file),
    );
    return file;
  }

  it("round trips, and the file holds no plaintext", async () => {
    const plain = Buffer.from("PGDMP fake dump with a secret-ish row ".repeat(50_000));
    const file = await encrypt(plain, "a.enc");
    const raw = await readFile(file);
    expect(raw.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)).toBe(true);
    expect(raw.includes(Buffer.from("secret-ish"))).toBe(false);
    await decryptFile(file, join(dir, "a.out"), pair.privatePem);
    expect((await readFile(join(dir, "a.out"))).equals(plain)).toBe(true);
  });

  it("an empty input still makes a valid file", async () => {
    const file = join(dir, "empty.enc");
    await pipeline(Readable.from([]), encryptStream(publicKey), createWriteStream(file));
    await decryptFile(file, join(dir, "empty.out"), pair.privatePem);
    expect((await readFile(join(dir, "empty.out"))).length).toBe(0);
  });

  it("refuses a changed byte, a wrong key and a foreign file", async () => {
    const file = await encrypt(Buffer.from("x".repeat(1000)), "b.enc");
    const raw = await readFile(file);
    raw.writeUInt8(raw.readUInt8(raw.length - 40) ^ 1, raw.length - 40);
    await writeFile(join(dir, "b.bad"), raw);
    await expect(
      decryptFile(join(dir, "b.bad"), join(dir, "b1.out"), pair.privatePem),
    ).rejects.toThrow();
    const other = generateBackupKeyPair();
    await expect(decryptFile(file, join(dir, "b2.out"), other.privatePem)).rejects.toThrow();
    await writeFile(join(dir, "c.txt"), "hello world, not a backup at all");
    await expect(
      decryptFile(join(dir, "c.txt"), join(dir, "b3.out"), pair.privatePem),
    ).rejects.toThrow(/bad header/);
  });

  it("a failed decrypt removes only its own partial output", async () => {
    const other = generateBackupKeyPair();
    const file = await encrypt(Buffer.from("y".repeat(1000)), "d.enc");
    await expect(decryptFile(file, join(dir, "d.out"), other.privatePem)).rejects.toThrow();
    await expect(readFile(join(dir, "d.out"))).rejects.toThrow(/ENOENT/);
  });

  it("never touches an existing output, nor the backup itself", async () => {
    const file = await encrypt(Buffer.from("z".repeat(1000)), "e.enc");
    await writeFile(join(dir, "e.out"), "keep me");
    await expect(decryptFile(file, join(dir, "e.out"), pair.privatePem)).rejects.toThrow(/EEXIST/);
    expect(await readFile(join(dir, "e.out"), "utf8")).toBe("keep me");
    const before = await readFile(file);
    await expect(decryptFile(file, file, pair.privatePem)).rejects.toThrow(/must differ/);
    await expect(decryptFile(file, join(dir, ".", "e.enc"), pair.privatePem)).rejects.toThrow(
      /must differ/,
    );
    expect((await readFile(file)).equals(before)).toBe(true);
  });

  it("refuses a private key, as a PEM or one line base64, without printing it", () => {
    for (const value of [pair.privatePem, Buffer.from(pair.privatePem).toString("base64")]) {
      expect(() => parsePublicKey(value)).toThrow(
        /^BACKUP_PUBLIC_KEY holds a private key\. Remove/,
      );
    }
  });

  it("accepts a PEM or one line base64, and refuses small or non RSA keys", () => {
    const pem = Buffer.from(pair.publicKeyEnv, "base64").toString("utf8");
    expect(parsePublicKey(pem).asymmetricKeyType).toBe("rsa");
    const small = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({
      type: "spki",
      format: "pem",
    });
    expect(() => parsePublicKey(String(small))).toThrow(/3072/);
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
      type: "spki",
      format: "pem",
    });
    expect(() => parsePublicKey(String(ec))).toThrow(/RSA/);
  });
});
