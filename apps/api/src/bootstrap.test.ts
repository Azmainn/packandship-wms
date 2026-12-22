import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import { listen } from "./bootstrap";
import type { ApiEnv } from "./config/env";

class Empty {}
Module({})(Empty);

async function addressFor(host?: string): Promise<string> {
  const app = await NestFactory.create(Empty, { logger: false });
  const values: Record<string, unknown> = { PORT: 0, LISTEN_HOST: host };
  const config = { get: (key: string) => values[key] };
  await listen(app, config as unknown as ConfigService<ApiEnv, true>);
  const { address } = (app.getHttpServer() as Server).address() as AddressInfo;
  await app.close();
  return address;
}

// Spec 0007 AC-19.
describe("listen", () => {
  it("binds only to LISTEN_HOST when set, and to every address when not", async () => {
    expect(await addressFor("127.0.0.1")).toBe("127.0.0.1");
    expect(["::", "0.0.0.0"]).toContain(await addressFor());
  });
});
