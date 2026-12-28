// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { solveGraph } from "./geometry/joint-graph";
import { auditGraph, midpoint3, replayGraph, type GraphRequest, type GraphWitness } from "./geometry/joint-graph-witness";
import type { JointPathMove, PinAllowance } from "./joint-path-model";
import { jointPathScene, resizePathBoxes } from "./joint-path-scene";
import type { MoveLink } from "./linked-bounds";
import { byCodePoint, moveScene, type MoveAnswer } from "./moves";

export interface JointPathAnswer extends Pick<MoveAnswer, "state" | "coverage" | "unresolved"> {
  kind: "joint-path";
  basis: { modelId: string; revision: number };
  /** A proven overlap at one normalized path position. No earliest-hit claim. */
  contacts: { partId: string; bodyId: string; obstacleId: string; obstacleBodyId?: string; atS: number }[];
  unresolvedEvidence: { obstacleId: string; reason: string }[];
  minimumClearance: { lowerMm: number } | null;
  pins: PinAllowance[];
  leaves: number;
}

/** The reader checks the very same partition and every separating plane
 * against larger solids. Expanding each side by half the requested floor
 * leaves that much distance between the originals, after rounding. */
function clearance(q: GraphRequest, witness: GraphWitness, guardMm: number) {
  for (const lowerMm of [1, 0.01, 0.0001, 0.000001]) {
    try {
      const larger = resizePathBoxes(q, lowerMm / 2 + 2 * guardMm);
      if (replayGraph(larger, witness.route, witness.proof).verdict === "clear") return { lowerMm };
    } catch {
      // A separating plane can fail on the larger boxes. Try a smaller floor.
    }
  }
  return null;
}

/** A short first pass finds broad overlaps cheaply. Both passes spend the
 * same leaf budget. A one-leaf request gets exactly the single path root. */
function checkGraph(request: GraphRequest, guardMm: number, answer: JointPathAnswer) {
  const inner = resizePathBoxes(request, -guardMm);
  const budget = inner.graph.maxLeaves;
  const depths = budget >= 64 && inner.motion.kind === "path" && inner.motion.segments.length <= 4
    ? [3, inner.graph.maxDepth] : [budget === 1 ? 0 : inner.graph.maxDepth];
  for (const maxDepth of depths) {
    const q = { ...inner, graph: { ...inner.graph, maxLeaves: budget - answer.leaves, maxDepth } };
    const witness = solveGraph(q);
    const audit = auditGraph(witness, q);
    if (audit.status !== "ok" || audit.unpaired.length) throw Error("joint-path-replay-failed");
    answer.leaves += audit.summary.leaves;
    if (audit.summary.verdict !== "not_proven" || maxDepth === depths.at(-1)) return { audit, witness, q };
  }
  throw Error("joint-path-budget");
}

/** Read the placed part, the complete model and the host's link inventory
 * together. As for checkStraightMove, [] attests a native-only snapshot. */
export function checkJointPathMove(model: ModelState, spec: JointPathMove, links: readonly MoveLink[]): JointPathAnswer {
  const { partId } = spec;
  const answer: JointPathAnswer = {
    kind: "joint-path", state: "not-proven", contacts: [], unresolved: [], unresolvedEvidence: [],
    basis: { modelId: model.modelId, revision: Number(model.revision) }, minimumClearance: null, coverage: [], pins: [], leaves: 0,
  };
  const doubt = (obstacleId: string, reason: string) => answer.unresolvedEvidence.push({ obstacleId, reason });
  try {
    const part = model.elements[partId];
    const scene = moveScene(model, spec, links, part);
    answer.coverage = scene.coverage;
    for (const [id, obstacle] of scene.obstacleBodies) {
      answer.coverage.push({ id, grade: obstacle.grade, reason: scene.note(id, obstacle.reason) });
      if (obstacle.grade === "unknown") doubt(id, obstacle.reason);
    }
    answer.coverage.push(...scene.context);
    if (part?.kind !== "part" || scene.moving.grade === "unknown") throw Error(scene.moving.reason);
    const { request, names, pins, guardMm, enclosed } = jointPathScene(model, part, spec, scene);
    answer.pins = pins;
    const mover = answer.coverage[0];
    if (mover) mover.reason = scene.note(partId, "joint-path-rectangular-extrusions");
    for (const row of answer.coverage) if (enclosed.has(row.id) && row.grade === "exact") {
      row.grade = "outer";
      row.reason += "; enclosed-in-box";
    }
    const { audit, witness, q } = checkGraph(request, guardMm, answer);
    if (audit.summary.verdict === "blocked") {
      // Every point in this path cell is a strict hit on the inset solids.
      const cell = audit.hit === null ? undefined : audit.cells[audit.hit];
      const pair = cell?.pair == null ? undefined : q.graph.pairs[cell.pair];
      const a = pair && names[pair[0]], b = pair && names[pair[1]];
      if (!a || !b || !cell?.box[0] || cell.outcome !== "contact") throw Error("unattributed-joint-contact");
      const atS = (cell.segment + midpoint3(cell.box[0])) / witness.route.length;
      answer.contacts.push({ partId, bodyId: b.bodyId, obstacleId: a.elementId, atS,
        ...(a.elementId === partId ? { obstacleBodyId: a.bodyId } : {}) });
      answer.state = "blocked";
    } else if (audit.summary.verdict === "clear" && !answer.unresolvedEvidence.length) {
      answer.minimumClearance = clearance(q, witness, guardMm);
      if (answer.minimumClearance) answer.state = "clear";
    }
    if (answer.state === "not-proven" && (audit.summary.verdict !== "clear" || !answer.unresolvedEvidence.length)) {
      const ids = new Set(q.graph.pairs.map(([i]) => names[i]?.elementId ?? partId));
      for (const id of ids) doubt(id, audit.summary.stop ?? "no-positive-separation-proved");
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unreadable-joint-path";
    doubt(partId, reason);
    answer.coverage.push({ id: partId, grade: "unknown", reason });
  }
  answer.unresolved = [...new Set(answer.unresolvedEvidence.map(e => e.obstacleId))].sort(byCodePoint);
  return answer;
}
