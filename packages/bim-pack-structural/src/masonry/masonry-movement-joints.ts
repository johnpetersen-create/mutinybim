// SPDX-License-Identifier: Apache-2.0
import type { FramingFinding } from "../wood-framing/wall-framing-members";
import { meets, type Span } from "./masonry-coursing";
import { CELL_IN } from "./masonry-units";

/**
 * Movement joints: straight through the wall, base to top. The engineer
 * states where they are, or a rule and its source. Units, grout and cells stop
 * at one. A joint that would cut an opening, a lintel's bearing or a wall that
 * meets this one is reported and not laid.
 */

export interface MovementJointSpec {
  readonly widthIn: number;
  /** Their middles from the wall's first face, inches. */
  readonly at?: readonly number[] | undefined;
  /** The longest length of wall between two joints, or a joint and an end: a length, a number of times the wall's height, or the shorter of both. */
  readonly rule?: { readonly mostIn?: number | undefined; readonly heightRatio?: number | undefined } | undefined;
  readonly source: string;
  /** Bond beam bars stop at a joint, or run through it with a sleeve that breaks their bond on one side. */
  readonly beamBars: "cut" | "through";
  readonly sleeveIn?: number | undefined;
  /** Grouted cells with a bar each side of a joint. */
  readonly cells?: number | undefined;
}
export interface PlacedJoint { readonly x: number; readonly span: Span }
export interface JointObstacle { readonly span: Span; readonly what: string }

export function placeMovementJoints(o: {
  readonly spec: MovementJointSpec; readonly face: Span; readonly heightIn: number; readonly jointIn: number; readonly obstacles: readonly JointObstacle[]; readonly say: (inches: number) => string; readonly findings: FramingFinding[];
}): PlacedJoint[] {
  const { spec, face: [first, last], obstacles, say, findings } = o;
  // The middle of the head joint between two cells: a joint there cuts no unit when it is as wide as the mortar.
  const line = (n: number) => first + n * CELL_IN - o.jointIn / 2;
  const spanOf = (x: number): Span => [x - spec.widthIn / 2, x + spec.widthIn / 2];
  const hit = (x: number) => obstacles.find((b) => meets(b.span, spanOf(x)));
  const LEAST = 2 * CELL_IN;
  const bad = (code: string, subject: string, message: string) => findings.push({ code, severity: "error", subject, message });
  const out: PlacedJoint[] = [];
  const at = (x: number) => say(x - first);
  for (const stated of [...(spec.at ?? [])].sort((a, b) => a - b)) {
    const near = line(Math.round((stated + o.jointIn / 2) / CELL_IN));
    const off = Math.abs(near - first - stated) > o.jointIn / 2 + 0.01;
    const x = off ? first + stated : near;
    const subject = `mj${Math.round(stated * 100) / 100}`;
    if (x < first + LEAST || x > last - LEAST) { bad("joint-place", subject, `The movement joint at ${say(stated)} is less than one unit from the wall's end, or past it. Not laid.`); continue; }
    const before = out[out.length - 1];
    if (before && x - before.x < LEAST) { bad("joint-place", subject, `The movement joint at ${say(stated)} is less than one unit from the one before it. Not laid.`); continue; }
    const block = hit(x);
    if (block) { bad("joint-blocked", subject, `The movement joint at ${say(stated)} falls in ${block.what}. Not laid: move it clear.`); continue; }
    if (off) findings.push({ code: "joint-off-module", severity: "info", subject, message: `The movement joint at ${say(stated)} is between cell lines, so units are cut on both sides of it. The nearest line is at ${at(near)}.` });
    out.push({ x, span: spanOf(x) });
  }
  if (spec.rule) {
    const limits = [spec.rule.mostIn, spec.rule.heightRatio === undefined ? undefined : spec.rule.heightRatio * o.heightIn].filter((n): n is number => n !== undefined);
    const most = Math.min(...limits);
    let from = first;
    while (last - from > most + 0.05) {
      const target = from + (last - from) / Math.ceil((last - from) / most - 1e-6);
      let best: number | null = null;
      for (let n = Math.ceil((from - first + LEAST) / CELL_IN); line(n) <= Math.min(from + most, last - LEAST) + 1e-6; n++) {
        if (!hit(line(n)) && (best === null || Math.abs(line(n) - target) < Math.abs(best - target) - 1e-6)) best = line(n);
      }
      if (best === null) { bad("joint-no-room", `after ${Math.round(from - first)}`, `No place for a movement joint within ${say(most)} of ${at(from)} is clear of the openings, lintels and walls there. State the joints by position, or move what is in the way.`); break; }
      out.push({ x: best, span: spanOf(best) });
      from = best;
    }
  }
  return out;
}
