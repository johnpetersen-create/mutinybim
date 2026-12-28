import type { BimElement } from "../types";
import type { PortRef, RunPoint, RunSegment } from "../routing/types";

/**
 * Runs a file draws a hair off square (round 9 I9). Routing takes a run straight up and down, or (a pipe) at a
 * multiple of 45° in plan; a run a tool draws 0.03° off plumb, or 0.05° off its heading, is refused as at an angle
 * routing doesn't support, though it is plainly meant square. Revit's IFC export writes such runs.
 *
 * Once every run is planned and joined, a run within `SQUARE_DEG` of plumb is set plumb, and a pipe within it of a
 * 45° plan heading is turned onto that heading (its slope kept). Prefer an unjoined end. Any end may move at most
 * the model's join tolerance and, if joined, must stay within that tolerance of what it joins.
 * An end the file joins counts as joined though what it joins stays on the linked model: it may be joined later. A run nothing would let move that way, a
 * run with branches on it, and flex stay as the file draws them. Nothing further off than `SQUARE_DEG` moves.
 */

/** How far off square a run may be drawn and still be set square, degrees. */
export const SQUARE_DEG = 0.1;
/** Already square: what routing itself allows (validate.ts: 0.01 mm off plumb; route-angles.ts: 0.01° off a heading). */
const PLUMB_MM = 0.01;
const HEADING_DEG = 0.01;
const PLAN_STEP_DEG = 45;

const dist = (a: RunPoint, b: RunPoint): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Which ends of a run the file joins to something, converted or not. */
export type FileJoins = (r: RunSegment) => { readonly start: boolean; readonly end: boolean };

/**
 * Where the record on the far side of a join has it, or null when that isn't known here (a part's connector). Heights
 * are each record's own, from its level: across levels the gap reads too wide, so such an end just isn't moved.
 */
function farPoint(byId: ReadonlyMap<string, BimElement>, link: PortRef): RunPoint | null {
  const other = byId.get(link.elementId);
  if (other?.kind === "run_segment") return link.port === "start" ? other.start : link.port === "end" ? other.end : null;
  if (other?.kind === "run_fitting") return other.ports.find((p) => p.id === link.port)?.position ?? null;
  return null;
}

/** The run's ends set square, or null when it is square already or too far off. */
function squared(r: RunSegment): { readonly start: RunPoint; readonly end: RunPoint } | null {
  const d = { x: r.end.x - r.start.x, y: r.end.y - r.start.y, z: r.end.z - r.start.z };
  const plan = Math.hypot(d.x, d.y);
  const offPlumb = (Math.atan2(plan, Math.abs(d.z)) * 180) / Math.PI;
  if (plan >= PLUMB_MM && offPlumb < SQUARE_DEG) {
    // Plumb: the far end over the near one (a move of `plan`, either way).
    return { start: r.start, end: { x: r.start.x, y: r.start.y, z: r.end.z } };
  }
  if (r.domain !== "pipe" || plan < PLUMB_MM || offPlumb < 45) return null;
  const heading = (Math.atan2(d.y, d.x) * 180) / Math.PI;
  const onto = Math.round(heading / PLAN_STEP_DEG) * PLAN_STEP_DEG;
  const off = Math.abs(heading - onto);
  if (off < HEADING_DEG || off >= SQUARE_DEG) return null;
  const rad = (onto * Math.PI) / 180;
  return { start: r.start, end: { x: r.start.x + Math.cos(rad) * plan, y: r.start.y + Math.sin(rad) * plan, z: r.end.z } };
}

/**
 * Sets square each planned run drawn a hair off square (see above), through `replace`; how many, and the most an end
 * moved, mm. `toleranceMm`: the model's join tolerance.
 */
export function squareNearRuns(records: readonly BimElement[], replace: (r: BimElement) => void, toleranceMm: number, fileJoins: FileJoins): { readonly count: number; readonly movedMm: number } {
  const byId = new Map(records.map((r) => [r.id as string, r]));
  let count = 0;
  let movedMm = 0;
  for (const r of records) {
    if (r.kind !== "run_segment" || r.flex || r.branches.length > 0) continue;
    const square = squared(r);
    if (!square) continue;
    const joins = fileJoins(r);
    // Keep the start and move the end, or keep the end and move the start by the same line.
    const options = [
      { end: "end" as const, start: square.start, finish: square.end },
      { end: "start" as const, start: { x: r.start.x - (square.end.x - r.end.x), y: r.start.y - (square.end.y - r.end.y), z: r.start.z - (square.end.z - r.end.z) }, finish: r.end },
    ];
    const gapAfter = (o: (typeof options)[number]): number => {
      const moved = o.end === "end" ? dist(r.end, o.finish) : dist(r.start, o.start);
      if (moved > toleranceMm) return Infinity;
      const link = r.links[o.end];
      if (!link) return joins[o.end] ? moved : 0;
      const far = farPoint(byId, link);
      return far ? Math.max(moved, dist(far, o.end === "end" ? o.finish : o.start)) : Infinity;
    };
    const best = options.map((o) => ({ o, gap: gapAfter(o) })).filter((x) => x.gap <= toleranceMm).sort((a, b) => a.gap - b.gap)[0];
    if (!best) continue;
    const next: RunSegment = { ...r, start: best.o.start, end: best.o.finish };
    replace(next);
    byId.set(r.id as string, next);
    count += 1;
    movedMm = Math.max(movedMm, dist(r.start, next.start), dist(r.end, next.end));
  }
  return { count, movedMm };
}
