import { dot3, segmentAxis, sub3 } from "../routing/geometry";
import { slopeAssessment, slopeInPerFt } from "../routing/pipe/gravity";
import type { BimElement, ElementId, RunFitting, RunPoint, RunSegment } from "../types";

/** A plan can be cloned between conversion and landing. Keep each original end on the
 * fitting responsible for its extension, only until that fitting lands or is refused. */
export interface ExtensionOrigin {
  readonly segmentId: ElementId;
  readonly end: "start" | "end";
  readonly point: RunPoint;
  /** On a drain: the slope its system asks for (`keepFlatDrains`). */
  readonly leastInPerFt?: number;
}

export interface PlannedFitting extends RunFitting {
  readonly extensionOrigins?: readonly ExtensionOrigin[];
}

/** Never put a plan's retry information into model state. */
export function landingRecord(record: BimElement): BimElement {
  if (record.kind !== "run_fitting") return record;
  const planned: PlannedFitting = record;
  if (!planned.extensionOrigins) return record;
  const { extensionOrigins, ...fitting } = planned;
  return fitting;
}

/** Joined records land in one chunk. Undo only the moves made by fittings lost this
 * round, before links are pruned. A surviving tap keeps its world position even
 * when its host loses an extension at the start. */
export function restoreRunEnds(records: readonly BimElement[], kept: BimElement[], gone: ReadonlySet<ElementId>): BimElement[] {
  const restore = new Map<ElementId, Partial<Pick<RunSegment, "start" | "end">>>();
  const least = new Map<ElementId, number>();
  for (const record of records) {
    if (record.kind !== "run_fitting" || !gone.has(record.id)) continue;
    const planned: PlannedFitting = record;
    for (const { segmentId, end, point, leastInPerFt } of planned.extensionOrigins ?? []) {
      if (leastInPerFt !== undefined) least.set(segmentId, leastInPerFt);
      restore.set(segmentId, { ...restore.get(segmentId), [end]: point });
    }
  }
  if (!restore.size) return kept;
  const shifts = new Map<ElementId, number>();
  const restored = kept.map((record) => {
    if (record.kind !== "run_segment") return record;
    const ends = restore.get(record.id);
    if (!ends) return record;
    if (ends.start && record.branches.length) shifts.set(record.id, dot3(sub3(ends.start, record.start), segmentAxis(record)));
    const back: RunSegment = { ...record, ...ends };
    const need = least.get(record.id);
    if (need === undefined) return back;
    // Its slope is another now: a drain too flat for its system keeps this one, as `keepFlatDrains` does.
    const { ifcSlopeAtImport: _before, ...provenance } = back.provenance ?? {};
    return { ...back, provenance: slopeAssessment(back, need) === "below" ? { ...provenance, ifcSlopeAtImport: slopeInPerFt(back) } : provenance };
  });
  if (!shifts.size) return restored;
  return restored.map((record) => {
    if (record.kind !== "run_fitting" || !record.host) return record;
    const shift = shifts.get(record.host.segmentId);
    if (!shift) return record;
    return { ...record, host: { ...record.host, s: Math.round((record.host.s - shift) * 1000) / 1000 } };
  });
}
