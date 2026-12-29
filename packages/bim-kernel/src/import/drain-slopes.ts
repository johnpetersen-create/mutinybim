import { RUN_POINT_UNITS_PER_MM } from "../routing/geometry";
import type { MepSystem, RunPoint, RunSegment } from "../routing/types";
import { isGravity } from "../routing/pipe/design";
import { isPitchedOrLevel } from "../routing/pipe/gravity";
import { pipeSegmentIssues } from "../routing/pipe/run-checks";
import { linkProblem } from "../routing/validate";
import { draftElements } from "../store";
import type { BimElement, ModelState } from "../types";

/**
 * Drains drawn at exactly their least slope. An import keeps a run's ends finer than the grid a drawn run is stored
 * on, and the slope check allows for rounding only on that grid (`slopeAssessment`). So the last digits a file or a
 * unit conversion drops can put such a drain a hair under its least slope, and it would be refused.
 *
 * Once runs are joined and square, a sloped drain the pipe checks refuse has its two end heights put on that grid, as
 * a drawn drain's are, when the same checks then take it and its connections hold.
 * No end moves more than half a grid step, and none in plan.
 * Rounding adds at most one grid step of fall, and the check forgives another, so a drain up to about 0.002 mm of fall
 * short of its least slope can come in too.
 * Every other run, and a drain still refused, stays exactly as read.
 */

const onGrid = (p: RunPoint): RunPoint => ({ ...p, z: Math.round(p.z * RUN_POINT_UNITS_PER_MM) / RUN_POINT_UNITS_PER_MM });

/** Apply the accepted height corrections through `replace` and return their count. */
export function settleDrainSlopes(records: readonly BimElement[], model: ModelState, replace: (r: BimElement) => void, note: (text: string) => void): number {
  const systems = new Map<string, MepSystem>();
  for (const r of records) if (r.kind === "mep_system") systems.set(r.id, r);
  const settled = new Map<string, { original: RunSegment; next: RunSegment }>();
  // Built once, and only for a file with a sloped drain off the grid.
  let elements: Record<string, BimElement> | null = null;
  for (const r of records) {
    if (r.kind !== "run_segment" || r.domain !== "pipe" || r.flex || r.start.z === r.end.z) continue;
    const system = systems.get(r.systemId) ?? model.elements[r.systemId];
    if (system?.kind !== "mep_system" || !isGravity(system.systemKind) || !isPitchedOrLevel(r)) continue;
    const next: RunSegment = { ...r, start: onGrid(r.start), end: onGrid(r.end) };
    if ((next.start.z === r.start.z && next.end.z === r.end.z) || next.start.z === next.end.z || !isPitchedOrLevel(next)) continue;
    if (!elements) {
      elements = draftElements(model.elements);
      for (const have of records) elements[have.id] = have;
    }
    if (pipeSegmentIssues(elements, r).length > 0 && pipeSegmentIssues(elements, next).length === 0) settled.set(r.id, { original: r, next });
  }
  if (!elements || !settled.size) return 0;

  // Check the proposed ends together. Two adjacent drains can round to the
  // same height, but rounding only one can put a joint outside tolerance.
  const proposed = settled.size;
  const pending = [...settled.values()];
  for (const { next } of pending) elements[next.id] = next;
  for (const { original, next } of pending) {
    if (!settled.has(next.id)) continue;
    if (!linkProblem(elements, next, "start", model.settings) && !linkProblem(elements, next, "end", model.settings)) continue;
    elements[next.id] = original;
    settled.delete(next.id);
    // A restored end can invalidate a neighbour checked earlier. Each
    // correction is withdrawn at most once and has at most two neighbours.
    for (const link of [next.links.start, next.links.end]) {
      const neighbour = link && settled.get(link.elementId);
      if (neighbour) pending.push(neighbour);
    }
  }
  const held = proposed - settled.size;
  if (held) note(`Kept the original end heights of ${held === 1 ? "one drain" : `${held} drains`} to preserve connections. Check joint gaps and slopes in the file.`);
  for (const { next } of settled.values()) replace(next);
  return settled.size;
}
