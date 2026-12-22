import { expect, it } from "vitest";
import { BackgroundWork } from "./background";

it("finish waits for running work, also work that fails, but not for ever", async () => {
  const background = new BackgroundWork();
  let done = 0;
  const later = (ms: number) => new Promise((r) => setTimeout(r, ms));
  background.add(later(30).then(() => done++));
  background.add(later(10).then(() => Promise.reject(new Error("mail is down"))));
  await background.finish();
  expect(done).toBe(1);

  background.add(new Promise(() => undefined));
  const started = Date.now();
  await background.finish(50);
  expect(Date.now() - started).toBeLessThan(1_000);
});
