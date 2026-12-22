import type { Database } from "@pns/db";
import type { RunningWorker } from "@pns/worker";
import { expect, it } from "vitest";
import { BackgroundWork } from "./common/background";
import { InfraModule } from "./infra.module";

it("shut down finishes started work first, and closes the database even when the worker fails to stop", async () => {
  const order: string[] = [];
  const background = new BackgroundWork();
  background.add(
    new Promise<void>((done) => setTimeout(done, 20)).then(() => order.push("background work")),
  );
  const step = (name: string, error?: Error) => () => {
    order.push(name);
    return error ? Promise.reject(error) : Promise.resolve();
  };
  const infra = new InfraModule(
    { close: step("database") } as unknown as Database,
    { stop: step("worker", new Error("stuck")) } as unknown as RunningWorker,
    background,
  );
  await expect(infra.onApplicationShutdown()).rejects.toThrow("stuck");
  expect(order).toEqual(["background work", "worker", "database"]);
});
