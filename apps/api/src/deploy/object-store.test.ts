import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { S3ObjectStore } from "./object-store";

/**
 * What we send, against a small S3 like server: whether the real R2 takes it is proved by
 * the first backup there (docs/runbooks/deploy.md).
 */
describe("S3ObjectStore", () => {
  const objects = new Map<string, Buffer>();
  const puts: IncomingHttpHeaders[] = [];
  let server: Server;
  let store: S3ObjectStore;
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pns-store-test-"));
    server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (req.method === "PUT") {
        puts.push(req.headers);
        const parts: Buffer[] = [];
        req.on("data", (part: Buffer) => parts.push(part));
        req.on("end", () => {
          objects.set(path, Buffer.concat(parts));
          res.end();
        });
        return;
      }
      const found = objects.get(path);
      if (found) return void res.end(found);
      res.writeHead(404, { "content-type": "application/xml" });
      res.end("<Error><Code>NoSuchKey</Code><Message>gone</Message></Error>");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    store = new S3ObjectStore({
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      region: "auto",
      bucket: "backups",
      accessKeyId: "id",
      secretAccessKey: "a-secret",
    });
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    await rm(dir, { recursive: true, force: true });
  });

  it("uploads the file as it is, signed, in one request, and reads the same bytes back", async () => {
    const bytes = randomBytes(300_000);
    const file = join(dir, "dump");
    await writeFile(file, bytes);
    await store.put("staging/one.dump.enc", file, bytes.length);

    // The bucket is in the path, and nothing (a checksum trailer, say) is added to the body.
    expect(objects.get("/backups/staging/one.dump.enc")?.equals(bytes)).toBe(true);
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ "content-length": String(bytes.length) });
    expect(puts[0]!["content-encoding"]).toBeUndefined();
    expect(puts[0]!.authorization).toMatch(/^AWS4-HMAC-SHA256 /);

    const back: Buffer[] = [];
    for await (const part of await store.get("staging/one.dump.enc")) back.push(part as Buffer);
    expect(Buffer.concat(back).equals(bytes)).toBe(true);
  });

  it("a missing backup is an error", async () => {
    await expect(store.get("staging/none")).rejects.toThrow(/gone/);
  });
});
