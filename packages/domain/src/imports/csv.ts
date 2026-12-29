/**
 * A cell a spreadsheet would run as a formula (spec 0025 AC-8), also behind white space. Some
 * languages of Excel take the full width signs too.
 */
const FORMULA = /^\s*[=+\-@\uff1d\uff0b\uff0d\uff20]/;

/** The cell as plain text for a spreadsheet: a leading apostrophe stops a formula. */
const guardCell = (cell: string): string => (FORMULA.test(cell) ? `'${cell}` : cell);

/** Our apostrophe taken off again, so a corrected error file reads as the first file did. */
export const unguardCell = (cell: string): string =>
  cell.startsWith("'") && FORMULA.test(cell.slice(1)) ? cell.slice(1) : cell;

/** One line of a CSV file we write, with every cell guarded. */
export const csvLine = (cells: readonly string[]): string =>
  `${cells
    .map(guardCell)
    .map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
    .join(",")}\r\n`;
