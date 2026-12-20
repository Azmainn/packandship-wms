import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobs } from "@pns/shared";
import { startWorker, type RunningWorker } from "./worker";

// Integration: needs Postgres. Uses DATABASE_URL; skipped locally without it, but never skipped in CI.
const url = process.env.DATABASE_URL;

describe.skipIf(!url && !process.env.CI)("startWorker", () => {
  const handled: unknown[] = [];
  let worker: RunningWorker;

  beforeAll(async () => {
    worker = await startWorker({
      connectionString: url ?? "",
      poolMax: 3,
      // Own schema, so an API test running at the same time cannot take these jobs.
      schema: "pgboss_worker_test",
      logger: {
        info: (message, meta) => message === "noop job handled" && handled.push(meta?.note),
        error: () => undefined,
      },
    });
  });
  afterAll(() => worker.stop());

  it("reports healthy once started", async () => {
    expect(await worker.queue.isHealthy()).toBe(true);
  });

  it("sends a job and the noop handler processes it", async () => {
    const note = `scaffold-${Date.now()}`;
    const id = await worker.queue.send(jobs.noop, { note });
    expect(id).toBeTypeOf("string");
    await expect.poll(() => handled.includes(note), { timeout: 15_000, interval: 250 }).toBe(true);
  });

  it("rejects a payload that fails its Zod schema", async () => {
    await expect(worker.queue.send(jobs.noop, { note: 42 } as never)).rejects.toThrow();
  });
});
