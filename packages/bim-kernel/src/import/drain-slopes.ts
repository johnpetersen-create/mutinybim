import { RUN_POINT_UNITS_PER_MM } from "../routing/geometry";
import type { MepSystem, RunPoint, RunSegment } from "../routing/types";
import { isGravity } from "../routing/pipe/design";
import { isPitchedOrLevel } from "../routing/pipe/gravity";
import { pipeSegmentIssues } from "../routing/pipe/run-checks";
import type { BimElement } from "../types";

/**
 * Drains drawn at exactly their least slope. An import keeps a run's ends finer than the grid a drawn run is stored
 * on, and the slope check allows for rounding only on that grid (`slopeAssessment`). So the last digits a file or a
 * unit conversion drops can put such a drain a hair under its least slope, and it would be refused.
 *
 * Once runs are joined and square, a sloped drain the pipe checks refuse has its two end heights put on that grid, as
 * a drawn drain's are, when the same checks then take it. No end moves more than half a grid step, and none in plan.
 * Rounding adds at most one grid step of fall, and the check forgives another, so a drain up to about 0.002 mm of fall
 * short of its least slope can come in too.
 * Every other run, and a drain still refused, stays exactly as read.
 */

const onGrid = (p: RunPoint): RunPoint => ({ ...p, z: Math.round(p.z * RUN_POINT_UNITS_PER_MM) / RUN_POINT_UNITS_PER_MM });

/** Settles each planned drain as above, through `replace`; how many. `existing`: the elements of the model imported into. */
export function settleDrainSlopes(records: readonly BimElement[], existing: Readonly<Record<string, BimElement>>, replace: (r: BimElement) => void): number {
  const systems = new Map<string, MepSystem>();
  for (const r of records) if (r.kind === "mep_system") systems.set(r.id, r);
  const settled: RunSegment[] = [];
  // Built once, and only for a file with a sloped drain off the grid.
  let elements: Record<string, BimElement> | null = null;
  for (const r of records) {
    if (r.kind !== "run_segment" || r.domain !== "pipe" || r.flex || r.start.z === r.end.z) continue;
    const system = systems.get(r.systemId) ?? existing[r.systemId];
    if (system?.kind !== "mep_system" || !isGravity(system.systemKind) || !isPitchedOrLevel(r)) continue;
    const next: RunSegment = { ...r, start: onGrid(r.start), end: onGrid(r.end) };
    if ((next.start.z === r.start.z && next.end.z === r.end.z) || next.start.z === next.end.z || !isPitchedOrLevel(next)) continue;
    if (!elements) {
      elements = { ...existing };
      for (const have of records) elements[have.id] = have;
    }
    if (pipeSegmentIssues(elements, r).length > 0 && pipeSegmentIssues(elements, next).length === 0) settled.push(next);
  }
  // The checks above read the records as planned, so none is replaced until all are read.
  for (const next of settled) replace(next);
  return settled.length;
}
