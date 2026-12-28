// SPDX-License-Identifier: Apache-2.0
import type { FramingFinding } from "../wood-framing/wall-framing-members";
import type { Span } from "./masonry-coursing";
import { topSteps, type MasonryShape } from "./masonry-profile";

/**
 * Where a published guide would have movement joints, beside where the
 * engineer put them. Advice only: nothing is laid, moved or settled by it.
 *
 * The empirical method of CMU-TEC-009, Crack Control Strategies for Concrete
 * Masonry Construction (Concrete Masonry and Hardscapes Association), for walls
 * above grade: a longest panel as a number of times its height and as a length,
 * a shorter length for thin walls and half-high units, and least horizontal
 * steel. Nobody states here that the wall is above grade, so the words say so.
 */
export const JOINT_ADVICE_SOURCE = "CMHA CMU-TEC-009, empirical method";
const RATIO = 1.5, LONG_IN = 304, SHORT_IN = 208, LEAST_STEEL_IN2_PER_FT = 0.025;

export interface JointAdvice {
  /** The longest panel the guide takes in this wall. */
  readonly mostIn: number;
  readonly longestIn: number;
  /** Panels longer than that, from the wall's first face. */
  readonly over: readonly Span[];
  /** Changes of height with no joint near them, from the wall's first face. */
  readonly stepsAt: readonly number[];
  readonly steelIn2PerFt: number;
  readonly source: string;
}
export function adviseJoints(o: {
  readonly face: Span; readonly heightIn: number; readonly shape?: MasonryShape | undefined; readonly joints: readonly Span[];
  readonly nominalThicknessIn: number; readonly halfHigh: boolean; readonly steelIn2PerFt: number; /** The engineer has settled joints: stated here, or elsewhere. */ readonly settled: boolean; readonly say: (inches: number) => string; readonly findings: FramingFinding[];
}): JointAdvice {
  const [first, last] = o.face, { say } = o;
  // The least height a panel could be judged by: the wall's own where it is level.
  const low = o.shape ? Math.max(8, Math.min(...o.shape.top.map(([, z]) => z)) - Math.max(...o.shape.base.map((b) => b.zIn))) : o.heightIn;
  const mostIn = Math.min(RATIO * low, o.nominalThicknessIn < 6 || o.halfHigh ? SHORT_IN : LONG_IN);
  const marks = [first, ...o.joints.map(([a, b]) => (a + b) / 2), last];
  const panels = marks.slice(1).map((x, i): Span => [(marks[i] ?? first) - first, x - first]);
  const over = panels.filter(([a, b]) => b - a > mostIn + 0.5);
  const changes = o.shape ? [...topSteps(o.shape.top).map((s) => s.at), ...o.shape.base.slice(1).map((b) => b.from)] : [];
  const stepsAt = changes.filter((x) => x > first + 1 && x < last - 1 && !o.joints.some(([a, b]) => Math.abs((a + b) / 2 - x) <= 24)).map((x) => x - first);
  const advice: JointAdvice = { mostIn, longestIn: Math.max(...panels.map(([a, b]) => b - a)), over, stepsAt, steelIn2PerFt: o.steelIn2PerFt, source: JOINT_ADVICE_SOURCE };
  const light = o.steelIn2PerFt < LEAST_STEEL_IN2_PER_FT - 1e-6;
  if (over.length || stepsAt.length) o.findings.push({
    code: "joint-advice", severity: "info",
    message: `${over.length ? `${over.length} length${over.length > 1 ? "s" : ""} of wall between movement joints ${over.length > 1 ? "are" : "is"} longer than the ${say(mostIn)} that ${JOINT_ADVICE_SOURCE}, takes for a wall like this above grade (the longest is ${say(advice.longestIn)}). ` : ""}${stepsAt.length ? `Its height changes ${stepsAt.map(say).join(", ")} along with no joint near. ` : ""}Advice only: ${o.settled ? "the joints stated stand" : "nothing is laid for it"}. A joint splits a shear wall and takes the arch from a lintel beside it.`,
  });
  if ((over.length || o.joints.length) && light) o.findings.push({ code: "joint-advice-steel", severity: "info", message: `Horizontal steel is ${o.steelIn2PerFt.toFixed(3)} sq in for each foot of height, and ${JOINT_ADVICE_SOURCE}, takes at least ${LEAST_STEEL_IN2_PER_FT}. Its spacing of joints doesn't hold with less.` });
  return advice;
}
