// SPDX-License-Identifier: Apache-2.0
import { partBaseMm, rotatePlanVector, type ModelState, type PartInstance, type Vec3 } from "@permitzip/bim-kernel";
import { aabbOfPoints } from "@permitzip/bim-lint";
import type { Body3, GraphRequest } from "./geometry/joint-graph-witness";
import {
  boxOf, hasCorners, jointPathModel, outsidePin, triple, zero,
  type JointPathMove, type PathBox, type PinAllowance,
} from "./joint-path-model";
import { readFor, type moveScene } from "./moves";

/** The two spatial/3 modules come unchanged from permitzip/mutinybim PR 1906,
 * 90c02f6c89848520d6cd060ab15779df61b047b2. This adapter keeps their geometry
 * in metres, relative to the part insertion point, with world-aligned axes. */
export function jointPathScene(
  model: ModelState, part: PartInstance, spec: JointPathMove, scene: ReturnType<typeof moveScene>,
) {
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type" || scene.moving.grade !== "exact") throw Error("expected-complete-rectangular-mechanism");
  const { boxes, base, drivers, joints, origins, segments, maxPoses } = jointPathModel(model, part, type.definition, spec);
  const { x, y } = part.position, z = partBaseMm(model, part);
  const moving = boxes.filter(b => b.frame !== base);
  if (boxes.length > 128) throw Error("too-many-joint-pieces");
  const origin = (box: PathBox) => origins.get(box.frame) ?? zero;
  // Triangle inequality holds regardless of the relative angular speeds.
  const reach = joints.reduce((s, j) => s + 1000 * Math.hypot(...j.at), 0) + Math.max(...moving.map(b =>
    Math.hypot(...triple(k => Math.max(Math.abs(b.lo[k] - origin(b)[k]), Math.abs(b.hi[k] - origin(b)[k]))))));
  const offset = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  // Separate allowances for subtracting large world coordinates and rotating
  // the much smaller local vectors. Never turn rounding into a gap or a hit.
  const guardMm = Math.max(1e-7, 64 * Number.EPSILON * offset, 1e-10 * reach);
  if (!Number.isFinite(guardMm) || !(Math.abs(part.rotationDeg) <= 360000)) throw Error("unbounded-joint-placement");

  const pairs: [number, number][] = [], bodies: Body3[] = [];
  const names: { elementId: string; bodyId: string }[] = [];
  const pins: PinAllowance[] = [];
  const indexed = new Map<PathBox, number>();
  const index = (b: PathBox, elementId: string = part.id, envelopeOnly = false) => {
    const old = indexed.get(b);
    if (old !== undefined) return old;
    const i = bodies.length;
    if (i >= 128) throw Error("too-many-nearby-pieces");
    const center = triple(k => ((b.lo[k] - origin(b)[k]) + (b.hi[k] - origin(b)[k])) / 2000);
    const half = triple(k => (b.hi[k] - b.lo[k]) / 2000);
    if (!half.every(h => h > guardMm / 1000)) throw Error("piece-below-rounding-bound");
    bodies.push({ id: "piece" + i, frame: b.frame, shape: { kind: "box", center, half }, envelopeOnly });
    names.push({ elementId, bodyId: b.bodyId });
    indexed.set(b, i);
    return i;
  };
  function pair(a: number, b: number) {
    if (pairs.length >= 2048) throw Error("too-many-joint-pairs");
    pairs.push([a, b]);
  }

  // Each moving piece against every other rigid group, including its own
  // fixed ground. Only permit a local pin for two moving end-centred links.
  for (const [i, b] of boxes.entries()) for (const a of boxes.slice(0, i)) {
    if (a.frame === b.frame) continue;
    const [p, c] = a.frame === base || (b.frame !== base && a.frame < b.frame) ? [a, b] : [b, a];
    const j = joints[c.frame];
    const ends = p.frame !== base && j?.parent === p.frame && p.bodyId !== c.bodyId
      ? outsidePin(p, c, origin(c), j.axis) : null;
    if (ends) {
      pins.push({ parent: p.bodyId, child: c.bodyId, endLengthMm: ends.endLengthMm });
      pair(index(ends.a), index(c));
      pair(index(p), index(ends.b));
    } else pair(index(p), index(c));
  }

  // The Moves reader already includes typical copies and host link bounds.
  // Far boxes have over 1 mm to spare even at full reach. For nearby parts
  // recover box directions in their own plan axes. Other convex pieces can
  // be excluded by their enclosing box, but it cannot prove a collision.
  const yaws = new Map<number, number>([[0, -1], [part.rotationDeg, part.rotationDeg ? 0 : -1]]);
  const enclosed = new Set<string>();
  for (const [id, obstacle] of scene.obstacleBodies) if (readFor(obstacle, z + reach) !== obstacle) throw Error(id + ": " + obstacle.reason);
  for (const [id, obstacle] of scene.obstacleBodies) for (const piece of obstacle.pieces) {
    const { min, max } = aabbOfPoints(piece.points);
    if (Math.max(min.x - x, x - max.x, min.y - y, y - max.y, min.z - z, z - max.z) > reach + 1 + guardMm) continue;
    const owner = model.elements[id];
    const deg = owner?.kind === "part" ? owner.rotationDeg : 0;
    if (!(Math.abs(deg) <= 360000)) throw Error("unbounded-obstacle-rotation");
    let frame = yaws.get(deg);
    if (frame === undefined) {
      frame = joints.length;
      joints.push({ id: "$yaw" + frame, parent: -1, at: zero, kind: "R", axis: 2, q: [deg] });
      yaws.set(deg, frame);
    }
    const points = piece.points.map((p): Vec3 => {
      const local = rotatePlanVector({ x: p.x - x, y: p.y - y }, -deg);
      return [local.x, local.y, p.z - z];
    });
    const box = boxOf(points);
    const outer = obstacle.grade !== "exact" || !hasCorners(points, box, guardMm / 4);
    if (outer) enclosed.add(id);
    const i = index({ ...box, frame, bodyId: id }, id, outer);
    for (const b of moving) pair(i, index(b));
  }
  if (!pairs.length || joints.length > 128) throw Error("incomplete-joint-graph");
  const request: GraphRequest = {
    graph: { drivers, joints, bodies, pairs, excludeAdjacent: false, seed: [], constraints: [], rows: [],
      maxDepth: 21, maxLeaves: maxPoses },
    motion: { kind: "path", segments, tube: drivers.map(() => 0) },
  };
  return { request, names, pins, guardMm, enclosed };
}

/** Box expansion by r along every local axis encloses a Euclidean ball of
 * radius r, in any orientation. Negative r gives an interior for hits. */
export function resizePathBoxes(q: GraphRequest, mm: number): GraphRequest {
  const bodies = q.graph.bodies.map((b): Body3 => {
    const s = b.shape;
    if (s.kind !== "box") throw Error("expected-box");
    return { ...b, shape: { ...s, half: triple(k => s.half[k] + mm / 1000) } };
  });
  return { ...q, graph: { ...q.graph, bodies } };
}
