import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withDeployLock } from "./index";
import { testBaseUrl } from "./testing";

// Spec 0007 AC-17. A database of its own per test isn't needed: the lock is per database
// and nothing else in the tests takes it on this one.
const url = testBaseUrl();

describe.skipIf(!url && !process.env.CI)("withDeployLock", () => {
  it("gives up with a clear message when another deploy holds the lock too long", async () => {
    let release = () => undefined as void;
    let held = () => undefined as void;
    const isHeld = new Promise<void>((done) => (held = done));
    const first = withDeployLock(url ?? "", () => {
      held();
      return new Promise<void>((done) => (release = done));
    });
    await isHeld;
    let ran = false;
    await expect(
      withDeployLock(url ?? "", () => Promise.resolve((ran = true)), { waitMs: 200 }),
    ).rejects.toThrow(/deploy lock: another deploy still holds it/);
    expect(ran).toBe(false);
    release();
    await first;
    // Free again.
    await expect(withDeployLock(url ?? "", () => Promise.resolve("ok"))).resolves.toBe("ok");
  });

  it("fails when its connection is lost, even though the work itself succeeded", async () => {
    await expect(
      withDeployLock(url ?? "", async () => {
        const admin = new Client({ connectionString: url });
        await admin.connect();
        await admin.query(
          "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'pns-deploy-lock' and datname = current_database()",
        );
        await admin.end();
      }),
    ).rejects.toThrow(/deploy lock: its database connection was lost/);
  });

  it("names the lock when the connection is lost while waiting for it", async () => {
    await withDeployLock(url ?? "", async () => {
      const waiting = withDeployLock(url ?? "", () => Promise.resolve());
      const refused = expect(waiting).rejects.toThrow(/deploy lock: .* lost while waiting/);
      const admin = new Client({ connectionString: url });
      await admin.connect();
      const endWaiter = `select pg_terminate_backend(pid) from pg_stat_activity
        where application_name = 'pns-deploy-lock' and datname = current_database()
          and wait_event_type = 'Lock'`;
      while ((await admin.query(endWaiter)).rowCount === 0)
        await new Promise((r) => setTimeout(r, 20));
      await admin.end();
      await refused;
    });
  });

  it("passes the work's own error on and frees the lock", async () => {
    await expect(
      withDeployLock(url ?? "", () => Promise.reject(new Error("step broke"))),
    ).rejects.toThrow("step broke");
    await expect(withDeployLock(url ?? "", () => Promise.resolve(1))).resolves.toBe(1);
  });
});
