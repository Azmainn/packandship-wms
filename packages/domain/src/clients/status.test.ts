import { describe, expect, it } from "vitest";
import {
  CLIENT_COMMANDS,
  CLIENT_STATUSES,
  clientCommandsFrom,
  type ClientStatus,
  nextClientStatus,
} from "./status";

// The whole table of spec 0015, "State transitions": null is refused.
const TABLE: Record<ClientStatus, Record<(typeof CLIENT_COMMANDS)[number], ClientStatus | null>> = {
  onboarding: { activate: "active", pause: null, resume: null, archive: "archived", restore: null },
  active: { activate: null, pause: "paused", resume: null, archive: "archived", restore: null },
  paused: { activate: null, pause: null, resume: "active", archive: "archived", restore: null },
  archived: { activate: null, pause: null, resume: null, archive: null, restore: "paused" },
};

describe("client status moves (spec 0015 AC-4)", () => {
  it("every command from every status", () => {
    for (const from of CLIENT_STATUSES) {
      for (const command of CLIENT_COMMANDS) {
        expect(nextClientStatus(command, from), `${command} from ${from}`).toBe(
          TABLE[from][command],
        );
      }
    }
  });

  it("lists what a status allows", () => {
    expect(clientCommandsFrom("onboarding")).toEqual(["activate", "archive"]);
    expect(clientCommandsFrom("active")).toEqual(["pause", "archive"]);
    expect(clientCommandsFrom("paused")).toEqual(["resume", "archive"]);
    expect(clientCommandsFrom("archived")).toEqual(["restore"]);
  });
});
