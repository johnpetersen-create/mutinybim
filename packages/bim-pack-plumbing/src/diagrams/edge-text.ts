import { runLengthText } from "@permitzip/bim-kernel";
import type { DiagramEdge, UnitSystem } from "@permitzip/bim-kernel";

/**
 * A drawn piece's length beside its size, in the drawing's units (`13 LF`, `4 m`). Uses the
 * edge's mm when it still agrees with its feet (a layout that merges pieces sums only the feet).
 */
export function edgeLengthText(edge: DiagramEdge, units?: UnitSystem): string {
  const fromMm = edge.lengthMm !== undefined && Math.max(1, Math.round(edge.lengthMm / 304.8)) === edge.lengthFt;
  return runLengthText(fromMm ? (edge.lengthMm as number) : (edge.lengthFt ?? 0) * 304.8, units);
}
