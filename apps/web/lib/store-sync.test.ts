import type { StoreSyncResult, SyncRun } from "@pns/shared/channels";
import { describe, expect, it } from "vitest";
import {
  failureReason,
  neverSyncedText,
  storeSyncBody,
  storeSyncUrl,
  syncAnswer,
  syncMoved,
  syncState,
} from "./store-sync";

// Spec 0026 AC-13 and AC-15: the pure parts of "Sync orders" and of a store's last sync.
const CLIENT = "00000000-0000-4000-8000-000000000001";

describe("the calls", () => {
  it("name the picked client, or nobody for everyone in scope", () => {
    expect(storeSyncUrl(null)).toBe("/api/v1/stores/sync");
    expect(storeSyncUrl(CLIENT)).toBe(`/api/v1/stores/sync?clientId=${CLIENT}`);
    expect(storeSyncBody(null)).toEqual({});
    expect(storeSyncBody(CLIENT)).toEqual({ clientId: CLIENT });
  });
});

describe("what Sync orders did", () => {
  const answer = (...stores: [string, StoreSyncResult["stores"][number]["result"]][]) =>
    syncAnswer({
      stores: stores.map(([name, result]) => ({
        storeId: CLIENT,
        clientId: CLIENT,
        name,
        result,
      })),
    });
  it("names one store and counts more", () => {
    expect(answer(["Cedar shop", "started"])).toEqual({
      started: true,
      text: "Sync started for Cedar shop.",
    });
    expect(answer(["Cedar shop", "started"], ["Elm shop", "started"]).text).toBe(
      "Sync started for 2 stores.",
    );
  });
  it("says which stores were left out, and why", () => {
    expect(answer(["Cedar shop", "recently_synced"])).toEqual({
      started: false,
      text: "Cedar shop was checked in the last minute and left out.",
    });
    expect(answer(["Cedar shop", "busy"])).toEqual({
      started: false,
      text: "Cedar shop is being synced already.",
    });
    expect(
      answer(
        ["A", "started"],
        ["B", "busy"],
        ["C", "busy"],
        ["D", "recently_synced"],
        ["E", "recently_synced"],
      ).text,
    ).toBe(
      "Sync started for A. 2 stores are being synced already. 2 stores were checked in the last minute and left out.",
    );
  });
  it("says so when no store was connected any more", () => {
    expect(answer()).toEqual({
      started: false,
      text: "No store is connected, so nothing was synced.",
    });
  });
});

describe("the last synced time", () => {
  const at = (lastSyncedAt: string | null, neverSynced = 0) => ({
    connectedStores: 3,
    neverSynced,
    lastSyncedAt,
  });
  it("moved when a store was synced, not on the first reading", () => {
    const one = at("2027-01-02T10:00:00.000Z");
    expect(syncMoved(undefined, one)).toBe(false);
    expect(syncMoved(one, { ...one })).toBe(false);
    expect(syncMoved(one, at("2027-01-02T10:05:00.000Z"))).toBe(true);
    expect(syncMoved(at(null, 2), at(null, 1))).toBe(true);
  });
  it("says how many stores it does not speak for", () => {
    expect([0, 1, 2].map((neverSynced) => neverSyncedText({ neverSynced }))).toEqual([
      "",
      ", 1 store not yet",
      ", 2 stores not yet",
    ]);
  });
});

describe("the state of a store's newest sync", () => {
  const run = (over: Partial<SyncRun>): SyncRun => ({
    id: CLIENT,
    kind: "poll",
    status: "done",
    from: null,
    ...{ seen: 0, created: 0, alreadyThere: 0, skipped: 0, refused: 0, unreadable: 0 },
    startedAt: "2027-01-02T10:00:00.000Z",
    finishedAt: "2027-01-02T10:01:00.000Z",
    errorCode: null,
    ...over,
  });
  const failed = (errorCode: string) => run({ status: "failed", errorCode });
  it("is the newest poll or sync by hand, never an import or the products", () => {
    expect(syncState([])).toBeNull();
    expect(syncState([run({})])).toBeNull();
    expect(syncState([run({ kind: "backfill", status: "running" }), run({})])).toBeNull();
    expect(syncState([run({ kind: "products" }), failed("BAD_ANSWER")])).toEqual({
      failed: "The last sync failed. Shopify's answer could not be read.",
    });
    for (const kind of ["poll", "manual"] as const) {
      expect(syncState([run({ kind, status: "running" }), failed("BLOCKED")])).toBe("running");
      expect(syncState([run({ kind }), failed("BLOCKED")])).toBeNull();
    }
  });
  it("gives the reason when there is one to give", () => {
    expect(syncState([failed("UNAVAILABLE")])).toEqual({
      failed: "The last sync failed. Shopify did not answer.",
    });
    expect(syncState([failed("INTERNAL")])).toEqual({ failed: "The last sync failed." });
  });
  it("says nothing of a sync that a pause, an archive or a disconnect ended", () => {
    for (const code of ["STORE_NOT_ACTIVE", "CLIENT_ARCHIVED", "STORE_DISCONNECTED"]) {
      expect(syncState([failed(code)])).toBeNull();
    }
  });
});

it("every code of a failed call and of a lost connection has words of its own", () => {
  const codes = [
    "UNAVAILABLE",
    "BLOCKED",
    "ACCESS_MISSING",
    "BAD_ANSWER",
    "TOKEN_REFUSED",
    "APP_UNINSTALLED",
    "RUN_LOST",
  ];
  const texts = codes.map(failureReason);
  expect(texts).not.toContain(null);
  expect(new Set(texts).size).toBe(codes.length);
  expect(failureReason("INTERNAL")).toBeNull();
  expect(failureReason(null)).toBeNull();
});
