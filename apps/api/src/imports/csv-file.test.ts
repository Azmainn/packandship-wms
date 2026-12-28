import { IMPORT_FILE_BYTES_MAX, IMPORT_ROWS_MAX } from "@pns/shared";
import { describe, expect, it } from "vitest";
import type { ApiError } from "../common/errors";
import { readCsvFile } from "./csv-file";

// Spec 0025 AC-1. Made up people only.
const HEADER = "Order,Name,SKU,Qty";
const read = (text: string | Buffer) => readCsvFile(Buffer.from(text as string));
function refusal(text: string | Buffer) {
  try {
    read(text);
  } catch (error) {
    return (error as ApiError).getResponse() as { code: string; message: string; details?: object };
  }
  throw new Error("the file was read");
}

describe("readCsvFile", () => {
  it("reads quotes, commas and line breaks in a value, with any line ending", () => {
    for (const end of ["\n", "\r\n", "\r"]) {
      expect(read([HEADER, '1,"Smith, Jane",TEE,2', '2,"A ""B""\nC",5" pipe,1'].join(end))).toEqual(
        {
          header: ["Order", "Name", "SKU", "Qty"],
          rows: [
            { rowNo: 2, cells: ["1", "Smith, Jane", "TEE", "2"] },
            { rowNo: 3, cells: ["2", 'A "B"\nC', '5" pipe', "1"] },
          ],
        },
      );
    }
    // One ending for the header and another for the rest.
    expect(read(`${HEADER}\r\n1,a,b,1\n2,a,b,1\n`).rows).toHaveLength(2);
  });

  it("takes a byte order mark off and the empty columns at the end", () => {
    const { header, rows } = read(`\ufeff Order ,Qty,, \n1,2,,\n`);
    expect(header).toEqual(["Order", "Qty"]);
    expect(rows).toEqual([{ rowNo: 2, cells: ["1", "2"] }]);
  });

  it("counts empty lines for the row number and keeps every other row, short or long", () => {
    expect(read(`\n${HEADER}\n\n,,,\n1\n2,a,b,1,more\n`)).toMatchObject({
      rows: [
        { rowNo: 5, cells: ["1"] },
        { rowNo: 6, cells: ["2", "a", "b", "1", "more"] },
      ],
    });
    expect(read(HEADER).rows).toEqual([]);
  });

  it("holds 5,000 rows, and one more is refused whole", () => {
    const rows = (n: number) => `${HEADER}\n${"1,a,b,1\n".repeat(n)}`;
    expect(read(rows(IMPORT_ROWS_MAX)).rows).toHaveLength(5_000);
    expect(refusal(rows(IMPORT_ROWS_MAX + 1))).toMatchObject({
      code: "TOO_MANY_ROWS",
      message: expect.stringContaining("5,000") as string,
    });
  });

  // One request must not hold up every other: each of these is a file of 5 MB.
  it("is quick with a file of blank lines, commas or quotes", () => {
    const fill = (text: string) => text.repeat(Math.floor(IMPORT_FILE_BYTES_MAX / text.length));
    for (const text of ["\n", ",,,\n", ",", " \n", '"', '""', "\t\n", "1\n"]) {
      const start = performance.now();
      try {
        read(`${HEADER}\n${fill(text)}`);
      } catch {
        // Refused is as good as read here.
      }
      expect(performance.now() - start, JSON.stringify(text)).toBeLessThan(5_000);
    }
  }, 60_000);

  it.each<[string, string | Buffer]>([
    ["TOO_MANY_ROWS", `${HEADER}\n${" \n".repeat(10_001)}`],
    ["NOT_UTF8", Buffer.from("Order,Name\n1,Ren\u00e9", "latin1")],
    ["NOT_UTF8", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Order,Qty", "utf16le")])],
    ["NOT_CSV", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x20, 0x08])],
    ["NOT_CSV", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00])],
    ["NOT_CSV", `${HEADER}\n${"a,".repeat(501)}`],
    ["WRONG_SEPARATOR", "Order;Name;SKU\n1;a;b"],
    ["WRONG_SEPARATOR", "Order\tName\tSKU\n1\ta\tb"],
    ["NO_HEADER", ""],
    ["NO_HEADER", "\n,,\n"],
    ["NO_HEADER", "1001,Jane Smith,TEE,2\n1002,John Smith,TEE,1"],
    ["NO_HEADER", "a,".repeat(501)],
    ["NO_HEADER", `Order,${"a".repeat(201)}`],
  ])("%s", (code, text) => expect(refusal(text).code).toBe(code));

  it("a quote that never closes is refused with its line, and quotes no cell", () => {
    const answer = refusal(`${HEADER}\n1,a,b,1\n2,"Jane Smith,TEE,2\n3,a,b,1`);
    expect(answer).toMatchObject({
      code: "NOT_CSV",
      details: { line: expect.any(Number) as number },
    });
    expect(JSON.stringify(answer)).not.toContain("Jane");
  });
});
