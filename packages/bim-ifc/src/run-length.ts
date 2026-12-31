import { segmentAxisLengthMm, type IfcKeptSet, type RunSegment } from "@permitzip/bim-kernel";
import type { PropertyBag } from "./properties";

/** The standard base quantity set of each entity a duct, pipe, conduit or tray is written as. All three name a `Length`. */
const LENGTH_SETS: ReadonlyMap<string, string> = new Map([
  ["IfcDuctSegment", "Qto_DuctSegmentBaseQuantities"],
  ["IfcPipeSegment", "Qto_PipeSegmentBaseQuantities"],
  ["IfcCableCarrierSegment", "Qto_CableCarrierSegmentBaseQuantities"],
]);

/**
 * Put a run piece's standard `Length` in `bag`. The standard measures it from port to port, so `drawn` is the piece
 * with the ends its body and ports are written at; a flex run's follows its curve. The import reads this length back
 * to tell which way a box-shaped piece runs, so it has to be the body's own.
 *
 * `kept` is the sets the piece's own file gave it that still describe it: keep an explicit source length.
 * Other quantities such as area can share that set. The property bag merges them by name.
 */
export function runLengthQuantity(bag: PropertyBag, drawn: RunSegment, entity: string, kept: readonly IfcKeptSet[]): void {
  const set = LENGTH_SETS.get(entity);
  if (!set || kept.some((s) => s.kind === "quantities" && s.name === set && s.properties.some((p) => p.name === "Length"))) return;
  const value = segmentAxisLengthMm(drawn);
  if (Number.isFinite(value) && value > 0) bag.quantity(set, { kind: "number", name: "Length", value, unit: "mm" });
}

/** Whether a set kept from a file holds nothing but the length written above, so that leaving it out loses nothing. */
export function isRunLengthSet(set: IfcKeptSet, entity: string | undefined): boolean {
  return entity !== undefined && set.name === LENGTH_SETS.get(entity) && set.properties.every((p) => p.name === "Length");
}
