// SPDX-License-Identifier: Apache-2.0
import type { FramingFinding } from "../wood-framing/wall-framing-members";
import { common, type Span } from "./masonry-coursing";

/**
 * Wire reinforcement in the bed joints, as stated. It lies only where there is
 * masonry over and under it, so it stops at openings and movement joints. It is
 * counted and drawn, and never counted for strength.
 */
export interface JointReinforcementSpec {
  readonly product: string;
  /** The side wires, and the width out to out of them. */
  readonly wireIn: number;
  readonly widthIn: number;
  /** Laid on every so many courses, from the first. */
  readonly everyCourses: number;
  /** The length it is bought in, and the lap where two meet. */
  readonly lengthIn: number;
  readonly lapIn: number;
  readonly source: string;
}

/** One bed joint's reinforcement, inches: which course it lies on, and its lengths. */
export interface JointReinforcementBed { readonly onCourse: number; readonly zIn: number; readonly runs: readonly Span[] }

export function layJointReinforcement(o: {
  readonly spec: JointReinforcementSpec; readonly courseRuns: readonly (readonly Span[])[]; readonly lines: readonly number[]; readonly thicknessIn: number; readonly jointIn: number;
  readonly endCoverIn: number; readonly corners: boolean; readonly say: (inches: number) => string; readonly findings: FramingFinding[];
}): JointReinforcementBed[] {
  const { spec: s, findings, say } = o;
  const bad = (message: string) => { findings.push({ code: "joint-wire", severity: "error", message }); return []; };
  if (s.wireIn >= o.jointIn - 1e-6) return bad(`Side wires ${say(s.wireIn)} thick don't fit a ${say(o.jointIn)} bed joint with mortar round them. None is laid.`);
  if (s.widthIn >= o.thicknessIn - 1e-6) return bad(`Joint reinforcement ${say(s.widthIn)} wide leaves no mortar outside it in a wall ${say(o.thicknessIn)} thick. None is laid.`);
  if (s.lapIn >= s.lengthIn) return bad(`Joint reinforcement ${say(s.lengthIn)} long can't lap by ${say(s.lapIn)}. None is laid.`);
  const beds: JointReinforcementBed[] = [];
  for (let k = s.everyCourses; k < o.courseRuns.length; k += s.everyCourses) {
    const runs = common(o.courseRuns[k - 1] ?? [], o.courseRuns[k] ?? []).map(([a, b]): Span => [a + o.endCoverIn, b - o.endCoverIn]).filter(([a, b]) => b - a >= 8);
    if (runs.length) beds.push({ onCourse: k, zIn: (o.lines[k] ?? 0) + o.jointIn / 2, runs });
  }
  if (!beds.length) findings.push({ code: "joint-wire-none", severity: "warning", message: `Joint reinforcement every ${s.everyCourses} courses reaches no bed joint of this wall.` });
  if (beds.length && o.corners) findings.push({ code: "joint-wire-corner", severity: "info", message: "The joint reinforcement stops at each corner: no corner pieces are laid or counted." });
  return beds;
}
