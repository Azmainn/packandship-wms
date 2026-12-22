/**
 * True when a click in a table row should open the row: not one on a control in a cell,
 * and not one in a dialog opened from a cell, which React also passes up to the row.
 */
export function opensRow(row: Pick<Node, "contains">, target: Element): boolean {
  return row.contains(target) && !target.closest("a, button, input, label, select, textarea");
}
