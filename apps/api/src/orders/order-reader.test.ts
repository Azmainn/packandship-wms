import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as sentry from "../observability/sentry";
import { UnreadableReports } from "./order-reader";

// Spec 0018 AC-10: what can't be read is told once, by its ids.
const report = vi.spyOn(sentry, "reportToSentry");
const lines = vi.spyOn(Logger.prototype, "error");
beforeEach(() => {
  report.mockReset().mockImplementation(() => undefined);
  lines.mockReset().mockImplementation(() => undefined);
});
afterEach(() => vi.clearAllMocks());

const note = { id: "note-1", orderId: "order-1", code: "DECRYPTION_FAILED" } as const;

it("a note counts as told only when it was sent to Sentry", () => {
  const reports = new UnreadableReports();
  // The request fails and its error goes to Sentry by itself: no word of this note.
  reports.report({ notes: [note] }, { sentry: false });
  expect(report).not.toHaveBeenCalled();
  reports.report({ notes: [note] });
  expect(report).toHaveBeenCalledExactlyOnceWith("order.note_unreadable", {
    count: 1,
    code: note.code,
    noteId: note.id,
    orderId: note.orderId,
  });
  reports.report({ notes: [note] });
  expect(report).toHaveBeenCalledOnce();
  // The log has it every time, with its order.
  expect(lines).toHaveBeenCalledTimes(3);
  expect(lines).toHaveBeenLastCalledWith({
    event: "order.note_unreadable",
    count: 1,
    notes: [note],
  });
});
