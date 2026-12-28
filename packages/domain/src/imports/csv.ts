/** A cell a spreadsheet would run as a formula (spec 0025 AC-8), also behind white space. */
const FORMULA = /^\s*[=+\-@]/;

/** The cell as plain text for a spreadsheet: a leading apostrophe stops a formula. */
const guardCell = (cell: string): string => (FORMULA.test(cell) ? `'${cell}` : cell);

/** Our apostrophe taken off again, so a corrected error file reads as the first file did. */
export const unguardCell = (cell: string): string => cell.replace(/^'(?=\s*[=+\-@])/, "");

/** One line of a CSV file we write, with every cell guarded. */
export const csvLine = (cells: readonly string[]): string =>
  `${cells
    .map(guardCell)
    .map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
    .join(",")}\r\n`;
