import { describe, expect, it } from "vitest";
import { ROLES } from "../policy/roles";
import { HOLD_REASON_LABELS, HOLD_REASONS } from "./holds";
import {
  COMMAND_NOTE_TYPES,
  NOTE_AUTHOR_KINDS,
  NOTE_BODY_MAX,
  noteBodySchema,
  noteHeading,
  noteTextSchema,
  noteTypeForCommand,
  noteTypesFor,
  ORDER_NOTE_TYPE_LABELS,
  ORDER_NOTE_TYPES,
  resolveNoteVisibility,
} from "./notes";
import { ORDER_COMMANDS } from "./statuses";

describe("order notes (spec 0018)", () => {
  it("AC-1: every type has exactly one label", () => {
    expect(Object.keys(ORDER_NOTE_TYPE_LABELS)).toEqual([...ORDER_NOTE_TYPES]);
    expect(new Set(Object.values(ORDER_NOTE_TYPE_LABELS)).size).toBe(ORDER_NOTE_TYPES.length);
  });

  it("AC-1, AC-6: what each role may pick by hand, never a type of a command", () => {
    const staff = ["internal", "customer_issue", "ok_to_dispatch"];
    const client = ["customer_issue", "ok_to_dispatch"];
    expect(Object.fromEntries(ROLES.map((role) => [role, noteTypesFor(role)]))).toEqual({
      admin: staff,
      finance: staff,
      supervisor: staff,
      operator: staff,
      client_admin: client,
      client_viewer: client,
    });
    for (const type of COMMAND_NOTE_TYPES) expect(staff).not.toContain(type);
    expect([...staff, ...COMMAND_NOTE_TYPES].sort()).toEqual([...ORDER_NOTE_TYPES].sort());
  });

  it("AC-7: visibility, for every type, author and wish", () => {
    const table = Object.fromEntries(
      ORDER_NOTE_TYPES.flatMap((type) =>
        NOTE_AUTHOR_KINDS.map((authorKind) => [
          `${type} ${authorKind}`,
          [undefined, true, false].map((asked) =>
            resolveNoteVisibility({ type, authorKind, asked }),
          ),
        ]),
      ),
    );
    //            not said, yes, no; null is refused
    const never = [false, null, false];
    const always = [true, true, null];
    const asSaid = [false, true, false];
    expect(table).toEqual({
      "internal staff": never,
      "internal client": never,
      "internal system": never,
      "customer_issue staff": asSaid,
      "customer_issue client": always,
      "customer_issue system": asSaid,
      "ok_to_dispatch staff": asSaid,
      "ok_to_dispatch client": always,
      "ok_to_dispatch system": asSaid,
      "hold_reason staff": asSaid,
      "hold_reason client": always,
      "hold_reason system": asSaid,
      "cancellation_request staff": always,
      "cancellation_request client": always,
      "cancellation_request system": always,
      "cancellation staff": asSaid,
      "cancellation client": always,
      "cancellation system": asSaid,
    });
  });

  it("AC-11: the type of a command's note", () => {
    for (const reason of HOLD_REASONS) {
      expect(noteTypeForCommand({ type: "hold", reason }), reason).toBe(
        reason === "cancellation_requested" ? "cancellation_request" : "hold_reason",
      );
    }
    const rest = ORDER_COMMANDS.filter((type) => type !== "hold").map((type) => [
      type,
      noteTypeForCommand({ type }),
    ]);
    expect(rest.filter(([, note]) => note !== null)).toEqual([
      ["release", "ok_to_dispatch"],
      ["cancel", "cancellation"],
    ]);
  });

  it("the heading names the hold reason, and nothing else has one", () => {
    for (const reason of HOLD_REASONS) {
      expect(noteHeading("hold_reason", reason)).toBe(`Hold reason: ${HOLD_REASON_LABELS[reason]}`);
    }
    expect(noteHeading("hold_reason", null)).toBe("Hold reason");
    expect(noteHeading("internal", null)).toBe("Internal");
    expect(noteHeading("cancellation_request", "cancellation_requested")).toBe(
      "Cancellation request",
    );
  });

  describe("AC-5: the text", () => {
    it("is trimmed, keeps its line breaks and stores a Windows one as a plain one", () => {
      expect(noteBodySchema.parse("  one\r\n\r\ntwo\nthree \r\n")).toBe("one\n\ntwo\nthree");
    });

    it("holds 1 to 2,000 characters, counted after the trimming", () => {
      const longest = "x".repeat(NOTE_BODY_MAX);
      expect(noteBodySchema.parse(` ${longest}\r\n`)).toBe(longest);
      for (const bad of [`${longest}x`, "", " \r\n\t", "a\u0000b"]) {
        expect(noteBodySchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 20)).toBe(false);
      }
      expect(noteTextSchema.parse(" \r\n")).toBe("");
    });

    it("half of a character pair is replaced, so a repeat equals what was stored", () => {
      const stored = noteBodySchema.parse("a\ud83d b 😀");
      expect(stored).toBe("a\ufffd b 😀");
      expect(Buffer.from(stored, "utf8").toString("utf8")).toBe(stored);
    });
  });
});
