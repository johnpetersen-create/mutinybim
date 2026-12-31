import { pipeSlopeMatches, type Command, type RunSegment } from "@permitzip/bim-kernel";
import { ScriptRunError } from "./context";

/** One level piece of a run to grade, with its downstream end when the plan decides it. */
export interface SlopeStep { readonly id: string; readonly toward?: "start" | "end" }

type Read = (id: string) => RunSegment;
const plan = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The grading order `routes.slope` uses, shared with `plumbing.previewPipeGrade` so the preview runs exactly the
 * steps the edit would. Pieces are listed in drain order; plumb ones are passed over. Which end of each piece is
 * downstream comes from the plan, before anything moves (grading only changes heights).
 */
export function slopeOrder(segments: readonly string[], read: Read, toward: "start" | "end" | undefined, keep: "downstream" | "upstream"): readonly SlopeStep[] {
  const order: SlopeStep[] = [];
  let previous: RunSegment | null = null;
  for (const [i, id] of segments.entries()) {
    const seg = read(id);
    const prev = previous;
    previous = seg;
    if (plan(seg.start, seg.end) < 1) continue;
    if (i === 0 || !prev) {
      order.push({ id, ...(toward ? { toward } : {}) });
      continue;
    }
    const near = (p: { x: number; y: number }) => Math.min(plan(p, prev.start), plan(p, prev.end));
    const end = near(seg.start) <= near(seg.end) ? "start" : "end";
    if (Math.min(near(seg.start), near(seg.end)) > Math.max(1000, plan(seg.start, seg.end))) {
      throw new ScriptRunError(`routes.slope: ${id} doesn't join ${segments[i - 1]}; list the pieces in the order the run drains, each next to the one before.`);
    }
    order.push({ id, toward: end });
  }
  if (order.length === 0) throw new ScriptRunError("routes.slope: every piece given is plumb; slope is set on level pipe.");
  // Hold the drainage end: grade from it outward. Hold the far end: grade from there inward.
  return keep === "downstream" ? order : [...order].reverse();
}

/**
 * The `set_slope` for one step against the piece as it stands now, or null when it already falls that much that way.
 * `downstream` is the piece's low end where the step doesn't say (`pipeSlopeDownstream`); null leaves it to the kernel to ask.
 */
export function slopeCommand(seg: RunSegment, step: SlopeStep, inPerFt: number, keep: "downstream" | "upstream", downstream: "start" | "end" | null, toleranceMm: number): Extract<Command, { type: "set_slope" }> | null {
  const low = step.toward ?? downstream;
  if (low && pipeSlopeMatches(seg, low, inPerFt, toleranceMm)) return null;
  return { type: "set_slope", segmentId: step.id, inPerFt, keep, ...(step.toward ? { flow: step.toward === "end" ? "toward_end" as const : "toward_start" as const } : {}) };
}
