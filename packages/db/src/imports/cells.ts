import type { DataProtection } from "../protection";

/** The row a list of cells belongs to: its ciphertext reads nowhere else. */
interface RowPlace {
  orgId: string;
  jobId: string;
  rowNo: number;
}
const context = ({ orgId, jobId, rowNo }: RowPlace) =>
  `${orgId}:import_rows:${jobId}:${rowNo}:cells`;

/** A row's cells as they are stored (spec 0025 AC-9): customer details, always encrypted. */
export const encryptImportCells = (
  dp: DataProtection,
  place: RowPlace,
  cells: readonly string[],
): string => dp.encryptField(JSON.stringify(cells), context(place));

export const decryptImportCells = (dp: DataProtection, place: RowPlace, stored: string): string[] =>
  JSON.parse(dp.decryptField(stored, context(place))) as string[];
