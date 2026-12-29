import { isImportHeader } from "@pns/domain";
import { IMPORT_ROWS_MAX } from "@pns/shared";
import { CsvError } from "csv-parse";
import { parse } from "csv-parse/sync";
import { ApiError } from "../common/errors";

/** A file this wide is no order file, and its cells are all held in memory at once. */
const COLUMNS_MAX = 100;
const COLUMN_NAME_MAX = 200;
/** Also counts blank ones. Reading this many keeps the API busy for less than a second. */
const UNEVEN_ROWS_MAX = 2 * IMPORT_ROWS_MAX;

export interface CsvFile {
  header: string[];
  /** `rowNo` counts as a spreadsheet does: the first line is 1. Lines without a value are left out. */
  rows: { rowNo: number; cells: string[] }[];
}

const refuse = (code: string, message: string) => new ApiError(422, code, message);
const notCsv = () =>
  refuse("NOT_CSV", "This is not a CSV file. In your spreadsheet, save it as CSV UTF-8");
const notUtf8 = () =>
  refuse("NOT_UTF8", "The file is not UTF-8 text. In your spreadsheet, save it as CSV UTF-8");
const noHeader = (why: string) =>
  refuse("NO_HEADER", `The first row must hold the column names: ${why}`);
const tooWide = () => refuse("NOT_CSV", `A row of the file has more than ${COLUMNS_MAX} cells`);
const tooManyRows = () =>
  refuse(
    "TOO_MANY_ROWS",
    `A file holds at most ${IMPORT_ROWS_MAX.toLocaleString("en-US")} rows below the header`,
  );
const tooUneven = () =>
  refuse(
    "TOO_MANY_ROWS",
    `More than ${UNEVEN_ROWS_MAX.toLocaleString("en-US")} rows are blank or have more or fewer cells than the first row`,
  );
/** The text is not told: the message would quote a customer. */
const unreadableAt = (message: string, line: unknown) =>
  new ApiError(422, "NOT_CSV", message, typeof line === "number" ? { line } : undefined);
const wrongSeparator = () =>
  refuse("WRONG_SEPARATOR", "The columns must be separated by commas, not semicolons or tabs");

const startsWith = (file: Buffer, ...bytes: number[]) => bytes.every((byte, i) => file[i] === byte);

/** How a web page, XML or JSON begins, and no list of column names does. */
const OTHER_TEXT = /^\s*(?:<[!?a-z]|[[{]\s*["[{\]}])/i;

/** The file as text (spec 0025 AC-1). A byte order mark is taken off. */
function toText(file: Buffer): string {
  // UTF-16 is text, but it is full of zero bytes.
  if (startsWith(file, 0xff, 0xfe) || startsWith(file, 0xfe, 0xff)) throw notUtf8();
  // `PK`: an Excel workbook, or another zip file.
  if (file.includes(0) || startsWith(file, 0x50, 0x4b, 0x03, 0x04)) throw notCsv();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(file);
  } catch {
    throw notUtf8();
  }
  if (OTHER_TEXT.test(text)) throw notCsv();
  return text;
}

/** A row without the empty cells a spreadsheet leaves at its end. */
const withoutEmptyEnd = (cells: readonly string[]) =>
  cells.slice(0, cells.findLastIndex((cell) => cell.trim() !== "") + 1);

function toHeader(cells: readonly string[]): string[] {
  const header = cells.map((cell) => cell.trim());
  const count = (mark: string) => header.join("").split(mark).length - 1;
  if (Math.max(count(";"), count("\t")) > header.length - 1) throw wrongSeparator();
  if (header.length > COLUMNS_MAX) throw noHeader(`at most ${COLUMNS_MAX} of them`);
  if (header.some((name) => name.length > COLUMN_NAME_MAX)) {
    throw noHeader(`each has at most ${COLUMN_NAME_MAX} characters`);
  }
  if (!isImportHeader(header)) throw noHeader("this one looks like a row of data");
  return header;
}

/**
 * Whether a quote was opened in this row and not closed where it should be. The relaxed parser
 * then reads on to the next quote anywhere below and makes one row of several, so an order would
 * be lost. It leaves the opening quote in place.
 */
const swallowsRows = (record: readonly string[]) =>
  record.some((cell) => cell.startsWith('"') && /[\r\n]/.test(cell));

/** Reads a whole order file or refuses it whole (spec 0025 AC-1). No message holds a cell. */
export function readCsvFile(file: Buffer): CsvFile {
  let header: string[] | undefined;
  let width: number | undefined;
  let uneven = 0;
  /** The parser counts `\r\n` inside a value as two lines. */
  let doubled = 0;
  const rows: CsvFile["rows"] = [];
  try {
    parse(toText(file), {
      // Named, because the parser would take the first line's ending for every line.
      record_delimiter: ["\r\n", "\n", "\r"],
      // A stray quote inside a value (`5" pipe`) is a character, not the end of the file.
      relax_quotes: true,
      // Judged row by row in the preview, never here: no row is dropped.
      relax_column_count: true,
      // A line with nothing at all costs the parser far more when it is handed over as a row.
      skip_empty_lines: true,
      on_record: (record: string[], { records, empty_lines, lines }) => {
        const text = record.join("");
        doubled += text.split("\r\n").length - 1;
        if (swallowsRows(record)) {
          throw unreadableAt(
            "The file can't be read as CSV: a quote is opened and not closed at the end of its value",
            lines - doubled - (text.match(/\r\n|\r|\n/g)?.length ?? 0),
          );
        }
        // So does a row of another width, and lines of only spaces have no other limit.
        width ??= record.length;
        if (record.length !== width) uneven += 1;
        if (uneven > UNEVEN_ROWS_MAX) throw tooUneven();
        const cells = withoutEmptyEnd(record);
        if (cells.length === 0) return null;
        if (!header) header = toHeader(cells);
        else if (cells.length > COLUMNS_MAX) throw tooWide();
        else if (rows.length === IMPORT_ROWS_MAX) throw tooManyRows();
        else rows.push({ rowNo: records + empty_lines, cells });
        return null;
      },
    });
  } catch (error) {
    // Its message quotes the file: only the place is told.
    if (error instanceof CsvError) {
      throw unreadableAt(
        "The file can't be read as CSV: a quote is opened and never closed",
        error["lines"],
      );
    }
    throw error;
  }
  if (!header) throw noHeader("the file is empty");
  return { header, rows };
}
