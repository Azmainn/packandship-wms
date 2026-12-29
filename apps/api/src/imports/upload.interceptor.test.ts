import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ExecutionContext } from "@nestjs/common";
import { IMPORT_FILE_BYTES_MAX } from "@pns/shared";
import { firstValueFrom, from } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../common/errors";
import { CsvUploadInterceptor } from "./upload.interceptor";

// Spec 0025 AC-1: how the upload is read, on a real connection without the rest of the API.
const HEAD =
  '--b\r\ncontent-disposition: form-data; name="file"; filename="a.csv"\r\ncontent-type: text/csv\r\n\r\n';
const TAIL = "\r\n--b--\r\n";

describe("CsvUploadInterceptor", () => {
  let server: Server;
  /** What each upload ended with, in the order they ended. */
  let ended: unknown[];
  let route: () => Promise<unknown>;

  beforeEach(async () => {
    ended = [];
    route = () => Promise.resolve("stored");
    // `FileInterceptor` answers a class whose constructor takes the module's options.
    const interceptor = new (CsvUploadInterceptor as new () => CsvUploadInterceptor)();
    server = createServer((req, res) => {
      const context = {
        switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
      } as unknown as ExecutionContext;
      interceptor
        .intercept(context, { handle: () => from(route()) })
        .then((answer) => firstValueFrom(answer))
        .then(
          (value: unknown) => [200, value],
          (error: unknown) =>
            error instanceof ApiError
              ? [error.getStatus(), (error.getResponse() as { code: string }).code]
              : [500, String(error)],
        )
        .then((end) => {
          ended.push(end);
          res.statusCode = end[0] as number;
          res.end();
        })
        .catch((error: unknown) => ended.push(error));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  /** An upload whose body has begun. */
  const begin = () => {
    const req = request({
      port: (server.address() as AddressInfo).port,
      host: "127.0.0.1",
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=b" },
    });
    req.on("error", () => undefined);
    req.write(`${HEAD}Order,`);
    return req;
  };
  const ends = (count: number) => vi.waitFor(() => expect(ended).toHaveLength(count), 5_000);
  const started = (count: number) =>
    vi.waitFor(async () => {
      const open = await new Promise<number>((done, fail) =>
        server.getConnections((error, n) => (error ? fail(error) : done(n))),
      );
      expect(open).toBe(count);
    }, 5_000);

  it("an upload that is cut off is a 400 of its own, and gives its place back", async () => {
    for (let i = 1; i <= 3; i++) {
      const req = begin();
      await started(1);
      // The body has to be on its way, or the server never saw a request.
      await new Promise((done) => setTimeout(done, 50));
      req.destroy();
      await ends(i);
    }
    begin().end(TAIL);
    await ends(4);
    expect(ended).toEqual([
      [400, "UPLOAD_ABORTED"],
      [400, "UPLOAD_ABORTED"],
      [400, "UPLOAD_ABORTED"],
      [200, "stored"],
    ]);
  });

  it("a third upload at once is turned away before its body is read", async () => {
    const [one, two] = [begin(), begin()];
    await started(2);
    await new Promise((done) => setTimeout(done, 50));
    begin(); // Never ends its body.
    await ends(1);
    expect(ended).toEqual([[429, "TOO_MANY_UPLOADS"]]);
    one.end(TAIL);
    await ends(2);
    begin().end(TAIL);
    await ends(3);
    two.end(TAIL);
    await ends(4);
    expect(ended.slice(1)).toEqual([
      [200, "stored"],
      [200, "stored"],
      [200, "stored"],
    ]);
  });

  it("keeps the place until the route has answered", async () => {
    const finish: (() => void)[] = [];
    route = () => new Promise((done) => finish.push(() => done("stored")));
    begin().end(TAIL);
    begin().end(TAIL);
    await vi.waitFor(() => expect(finish).toHaveLength(2), 5_000);
    begin().end(TAIL);
    await ends(1);
    expect(ended).toEqual([[429, "TOO_MANY_UPLOADS"]]);
    for (const done of finish) done();
    await ends(3);
  });

  it("gives the place back after a file that is too large and after a refusal", async () => {
    for (let i = 1; i <= 3; i++) {
      begin().end("a".repeat(IMPORT_FILE_BYTES_MAX) + TAIL);
      await ends(i);
    }
    route = () => Promise.reject(new ApiError(422, "NOT_CSV", "no"));
    for (let i = 4; i <= 6; i++) {
      begin().end(TAIL);
      await ends(i);
    }
    expect(ended).toEqual([
      ...Array.from({ length: 3 }, () => [413, "FILE_TOO_LARGE"]),
      ...Array.from({ length: 3 }, () => [422, "NOT_CSV"]),
    ]);
  });
});
