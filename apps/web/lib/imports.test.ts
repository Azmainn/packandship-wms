import type { ImportJob } from "@pns/shared/imports";
import { IMPORT_FILE_BYTES_MAX } from "@pns/shared/imports";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  columnNames,
  countsOf,
  failureText,
  fieldLabel,
  fileProblem,
  mappingWith,
  readErrorFile,
  reasonText,
  resultText,
  rowsDone,
  startProblem,
  uploadImport,
  uploadProblem,
} from "./imports";

const NO_MAPPING = Object.fromEntries(
  "reference name company address1 address2 city region postalCode country email phone sku quantity title placedDate service tags"
    .split(" ")
    .map((field) => [field, null]),
) as ImportJob["mapping"];
const job: ImportJob = {
  id: "0b8f7c1e-4d1c-4a55-9a51-111111111111",
  clientId: "0b8f7c1e-4d1c-4a55-9a51-222222222222",
  fileName: "orders.csv",
  status: "previewed",
  rowCount: 10,
  counts: { ready: 4, willWait: 3, alreadyImported: 1, error: 2 },
  outcomes: { pending: 10, created: 0, alreadyImported: 0, error: 0 },
  header: ["Order", "SKU"],
  mapping: { ...NO_MAPPING, reference: 0, sku: 1 },
  missingFields: [],
  errorCode: null,
  createdAt: "2026-12-29T10:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  purgeAfter: "2027-01-28T10:00:00.000Z",
  purged: false,
};
const sum = (of: ImportJob) => countsOf(of).reduce((total, { count }) => total + count, 0);

afterEach(() => vi.unstubAllGlobals());

describe("the numbers of an import (spec 0025 AC-4)", () => {
  it("are the four of the preview, then what came of the rows, and add up to the file", () => {
    expect(countsOf(job).map(({ label, count }) => [label, count])).toEqual([
      ["Ready", 4],
      ["Will wait", 3],
      ["Already imported", 1],
      ["Can't be read", 2],
    ]);
    expect(countsOf(job)[0]!.note).toBe("Stock is checked after the import");
    const outcomes = { pending: 3, created: 4, alreadyImported: 1, error: 2 };
    const running: ImportJob = { ...job, status: "importing", outcomes };
    expect(countsOf(running).map(({ label, count }) => [label, count])).toEqual([
      ["Imported", 4],
      ["Already imported", 1],
      ["Can't be read", 2],
      ["Not tried yet", 3],
    ]);
    expect([sum(job), sum(running)]).toEqual([10, 10]);
    expect(rowsDone(running)).toBe(7);
  });

  it("a row says what it will do, then what came of it", () => {
    expect(resultText({ preview: "will_wait", outcome: "pending" })).toBe("Will wait");
    expect(resultText({ preview: "will_wait", outcome: "created" })).toBe("Imported");
    expect(resultText({ preview: "ready", outcome: "already_imported" })).toBe("Already imported");
    expect(resultText({ preview: "error", outcome: "error" })).toBe("Can't be read");
    expect(reasonText(["QUANTITY_MISSING", "address_incomplete"])).toBe(
      "The quantity is missing; Address incomplete",
    );
  });
});

describe("the start", () => {
  it("waits for a column of every required field, and for a row to import", () => {
    expect(startProblem(job)).toBeNull();
    expect(startProblem({ ...job, missingFields: ["sku", "quantity"] })).toBe(
      "Choose a column for: SKU code, Quantity.",
    );
    expect(startProblem({ ...job, rowCount: 0 })).toBe("This file has no rows.");
    const counts = { ready: 0, willWait: 0, alreadyImported: 8, error: 2 };
    expect(startProblem({ ...job, counts })).toBe("No row of this file can be imported.");
  });

  it("a failure says why and how much is left", () => {
    const failed = (errorCode: string | null, pending: number) =>
      failureText({ ...job, status: "failed", errorCode, outcomes: { ...job.outcomes, pending } });
    expect(failed("CLIENT_ARCHIVED", 3)).toBe(
      "The client was archived, so the import stopped. 3 rows not tried yet.",
    );
    expect(failed("INTERNAL_ERROR", 1)).toContain("on our side, so the import stopped. 1 row not");
    expect(failed("ROWS_PURGED", 2)).toContain("deleted before");
  });
});

describe("the columns (AC-2)", () => {
  it("names two columns with one name, and one without, by their place", () => {
    expect(columnNames(["Order", "Name", "", "Name"])).toEqual([
      "Order",
      "Name (column 2)",
      "Column 3, no name",
      "Name (column 4)",
    ]);
    expect([fieldLabel("sku"), fieldLabel("tags")]).toEqual(["SKU code (required)", "Tags"]);
  });

  it("sends every field that has a column, with the one that changed", () => {
    expect(mappingWith(job.mapping, "quantity", 5)).toEqual({ reference: 0, sku: 1, quantity: 5 });
    expect(mappingWith(job.mapping, "sku", null)).toEqual({ reference: 0 });
  });
});

describe("the files", () => {
  it("one that can't pass is not sent", () => {
    expect(fileProblem(null)).toBe("Choose a file.");
    expect(fileProblem({ size: 0 })).toBe("This file is empty.");
    expect(fileProblem({ size: IMPORT_FILE_BYTES_MAX })).toBeNull();
    expect(fileProblem({ size: IMPORT_FILE_BYTES_MAX + 1 })).toBe("The file is larger than 5 MB.");
  });

  it("goes as a form the browser names itself, with who the page was drawn for", async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", (_path: string, init: RequestInit) => {
      calls.push(init);
      return Promise.resolve(Response.json(job));
    });
    expect(await uploadImport(job.clientId, new Blob(["a,b"]), "x.csv")).toEqual(job);
    const { body, headers, method } = calls[0]!;
    expect(method).toBe("POST");
    expect(headers).not.toHaveProperty("content-type");
    const sent = body as FormData;
    expect(sent.get("clientId")).toBe(job.clientId);
    expect((sent.get("file") as File).name).toBe("x.csv");
  });

  it("an error file comes whole, and a refusal is an error, never a file", async () => {
    const csv = new Uint8Array([0xef, 0xbb, 0xbf, 0x41]);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(csv)));
    expect(new Uint8Array(await (await readErrorFile(job.id)).arrayBuffer())).toEqual(csv);
    for (const [status, code] of [
      [404, "NOT_FOUND"],
      [410, "ROWS_PURGED"],
    ] as const) {
      vi.stubGlobal("fetch", () =>
        Promise.resolve(Response.json({ code, message: "Gone" }, { status })),
      );
      await expect(readErrorFile(job.id)).rejects.toMatchObject({ status, code });
    }
  });

  it("a refused upload says what to do", () => {
    expect(uploadProblem(new ApiFailure(429, "TOO_MANY_UPLOADS", "x"))).toContain("in a moment");
    expect(uploadProblem(new ApiFailure(422, "NOT_CSV", "Not closed", { line: 4 }))).toBe(
      "Not closed (line 4).",
    );
    expect(uploadProblem(new ApiFailure(413, "FILE_TOO_LARGE", "At most 5 MB"))).toBe(
      "At most 5 MB.",
    );
    expect(uploadProblem(new ApiTimeout(true, "Upload it again."))).toBe("Upload it again.");
    expect(uploadProblem(new TypeError("Failed to fetch"))).toContain("Check your connection");
  });
});
