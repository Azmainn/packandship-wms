import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { backupCli } from "./backup-cli";
import { encryptStream, parsePublicKey } from "./backup-crypto";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pns-backup-cli-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

it("the owner's key file opens a backup made with the printed public key", async () => {
  let printed = "";
  const out = { write: (text: string) => Boolean((printed += text)) };
  const key = join(dir, "owner.pem");
  expect(await backupCli(["keygen", key], out)).toBe(0);
  expect((await stat(key)).mode & 0o777).toBe(0o600);
  const publicKey = /^BACKUP_PUBLIC_KEY=(.+)$/m.exec(printed)![1]!;
  expect(printed).not.toContain("PRIVATE KEY");

  const backup = join(dir, "backup.dump.enc");
  await pipeline(
    Readable.from(["a dump"]),
    encryptStream(parsePublicKey(publicKey)),
    createWriteStream(backup),
  );
  const dump = join(dir, "backup.dump");
  expect(await backupCli(["decrypt", backup, key, dump], out)).toBe(0);
  expect(await readFile(dump, "utf8")).toBe("a dump");

  // A second run never replaces the only key that opens the backups.
  await expect(backupCli(["keygen", key], out)).rejects.toThrow(/EEXIST/);
});

it("a wrong command prints how to use it", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await backupCli(["decrypt", "one-argument"])).toBe(2);
  expect(error.mock.calls[0]![0]).toMatch(/^Usage:/);
  error.mockRestore();
});
