import { canonicalMeasure, measureText, toHundredths } from "./decimals";
import type { DraftGrid, GridCell, ServiceGrid } from "./document";

export type FoundCell =
  | {
      ok: true;
      cell: GridCell;
      zoneColumn: "named" | "other";
      /** The band's top edge; none for an open ended band. */
      bandUpToOz: string | null;
    }
  | { ok: false; reason: "NO_ZONE" | "NO_WEIGHT_BAND" | "INVALID_RULE" };

/** The cell for a zone and a band weight (spec 0029 AC-5, AC-6). Never a guess. */
export function findCell(grid: ServiceGrid, zone: string | null, bandOz: string): FoundCell {
  const named = zone === null ? -1 : grid.zoneColumns.findIndex((column) => column.includes(zone));
  if (named === -1 && !grid.otherZones) return { ok: false, reason: "NO_ZONE" };
  const column = named === -1 ? grid.zoneColumns.length : named;

  const weight = toHundredths(bandOz);
  const row = grid.weightBands.findIndex(
    ({ upToOz }) => upToOz === null || weight <= toHundredths(upToOz),
  );
  const band = grid.weightBands[row];
  if (!band) return { ok: false, reason: "NO_WEIGHT_BAND" };

  const cell = grid.cells[row]?.[column];
  if (!cell) return { ok: false, reason: "INVALID_RULE" };
  return {
    ok: true,
    cell,
    zoneColumn: named === -1 ? "other" : "named",
    bandUpToOz: band.upToOz === null ? null : canonicalMeasure(band.upToOz),
  };
}

export type GridProblemCode =
  "ZONE_IN_TWO_COLUMNS" | "BANDS_NOT_RISING" | "OPEN_BAND_NOT_LAST" | "CELL_COUNT_MISMATCH";

export interface GridProblem {
  code: GridProblemCode;
  path: (string | number)[];
}

/**
 * How the parts of one grid disagree with each other; single values are the schema's job. A
 * zone written twice in one column is allowed: it names the same cells.
 */
export function gridProblems(grid: DraftGrid): GridProblem[] {
  const problems: GridProblem[] = [];

  const columnOf = new Map<string, number>();
  grid.zoneColumns.forEach((column, c) =>
    column.forEach((zone, z) => {
      const first = columnOf.get(zone);
      if (first === undefined) columnOf.set(zone, c);
      else if (first !== c) {
        problems.push({ code: "ZONE_IN_TWO_COLUMNS", path: ["zoneColumns", c, z] });
      }
    }),
  );

  let edge = 0n;
  grid.weightBands.forEach(({ upToOz }, b) => {
    const path = ["weightBands", b, "upToOz"];
    if (upToOz === null) {
      if (b < grid.weightBands.length - 1) problems.push({ code: "OPEN_BAND_NOT_LAST", path });
      return;
    }
    if (!measureText.safeParse(upToOz).success) return; // the schema names it
    const next = toHundredths(upToOz);
    if (next <= edge) problems.push({ code: "BANDS_NOT_RISING", path });
    edge = next;
  });

  const columns = grid.zoneColumns.length + (grid.otherZones ? 1 : 0);
  if (grid.cells.length !== grid.weightBands.length) {
    problems.push({ code: "CELL_COUNT_MISMATCH", path: ["cells"] });
  }
  grid.cells.forEach((row, r) => {
    if (row.length !== columns) problems.push({ code: "CELL_COUNT_MISMATCH", path: ["cells", r] });
  });
  return problems;
}
