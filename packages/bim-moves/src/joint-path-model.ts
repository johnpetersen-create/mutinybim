// SPDX-License-Identifier: Apache-2.0
import {
  GROUND_BODY, checkParamValue, inFrame, modelDims2, paramValue, paramsOfDims, resolveDim, resolvePartModel, type Dim, type ModelState,
  type PartInstance, type PartTypeDefinition, type Vec3,
} from "@permitzip/bim-kernel";
import type { Axis3, Joint3, JointGraph, Segment3 } from "./geometry/joint-graph-witness";
import { savedMechanism } from "./move-parked-part";

/** Absolute settings of the named instance parameters, in degrees relative to the drawing.
 * Each leg has equal duration. maxPoses bounds interval leaves, including the roots. */
export interface JointPathMove {
  kind: "joint-path";
  partId: string;
  frames: readonly Readonly<Record<string, number>>[];
  maxPoses?: number;
}
export interface PathBox {
  frame: number;
  bodyId: string;
  /** Bounds in the original drawing, in mm. */
  lo: Vec3;
  hi: Vec3;
}
export interface PinAllowance {
  parent: string;
  child: string;
  endLengthMm: number;
}

const axes = [0, 1, 2] as const;
export const triple = (value: (i: Axis3) => number): Vec3 => [value(0), value(1), value(2)];
export const zero: Vec3 = [0, 0, 0];

export function boxOf(points: readonly Vec3[]) {
  return {
    lo: triple(k => Math.min(...points.map(p => p[k]))),
    hi: triple(k => Math.max(...points.map(p => p[k]))),
  };
}

/** A convex solid containing every corner contains their entire box. If
 * each corner is within epsilon in max norm, the box inset by epsilon on
 * each face is contained too (support error <= epsilon * ||normal||_1). */
export function hasCorners(points: readonly Vec3[], box: Pick<PathBox, "lo" | "hi">, epsilon = 0) {
  return points.length === 8 && points.every(p => p.every(Number.isFinite)) &&
    Array.from({ length: 8 }, (_, mask) => points.some(p => axes.every(k =>
      Math.abs(p[k] - ((mask & (1 << k)) ? box.hi[k] : box.lo[k])) <= epsilon))).every(Boolean);
}

/** The two end strips may meet. Check the rest of each box against ALL of the
 * other one, so the pin can never excuse a folded-back length. The pin must
 * cross the end centre in the plane of rotation, on the long side's axis. */
export function outsidePin(a: PathBox, b: PathBox, at: Vec3, axis: Axis3) {
  const end = (box: PathBox) => {
    const { lo, hi } = box;
    for (const i of axes) {
      if (i === axis || (lo[i] !== at[i] && hi[i] !== at[i])) continue;
      const k = axes.find(j => j !== axis && j !== i);
      if (k === undefined || (lo[k] + hi[k]) / 2 !== at[k] || hi[k] - lo[k] >= hi[i] - lo[i]) continue;
      return {
        width: hi[k] - lo[k], length: hi[i] - lo[i],
        trim: (mm: number) => lo[i] === at[i]
          ? { ...box, lo: triple(j => j === i ? lo[j] + mm : lo[j]) }
          : { ...box, hi: triple(j => j === i ? hi[j] - mm : hi[j]) },
      };
    }
    return null;
  };
  const x = end(a), y = end(b);
  if (!x || !y) return null;
  const endLengthMm = Math.min(Math.max(x.width, y.width), x.length / 4, y.length / 4);
  return { a: x.trim(endLengthMm), b: y.trim(endLengthMm), endLengthMm };
}

export function jointPathModel(m: ModelState, part: PartInstance, def: PartTypeDefinition, spec: JointPathMove) {
  const source = savedMechanism(m, part, def);
  if (!source || source.closures.length || source.joints.some(j => j.kind !== "revolute" && j.kind !== "fixed"))
    throw Error("expected-rigid-revolute-joints");
  // The kernel's value lookup takes the first declaration. A proof needs
  // one unambiguous definition for each driver and each static dimension.
  const parameters = [...def.typeParams, ...def.instanceParams];
  if (new Set(parameters.map(p => p.name)).size !== parameters.length) throw Error("duplicate-part-parameter");
  const read = (d: Dim) => resolveDim(def, part.values, d);
  const pose = resolvePartModel(source, read, { detail: "fine" });
  if (pose.issues.length || pose.unloaded?.length || pose.skins?.length || !pose.bodies)
    throw Error("unresolved-saved-joints");

  const { frames, maxPoses = 4096 } = spec;
  if (spec.kind !== "joint-path" || !Array.isArray(frames) || frames.length < 2 || frames.length > 129 ||
    !Number.isInteger(maxPoses) || maxPoses < frames.length - 1 || maxPoses > 4096) throw Error("invalid-joint-path-or-budget");
  const turns = source.joints.filter(j => j.kind === "revolute");
  if (turns.length < 2 || turns.length > 3) throw Error("expected-two-or-three-turns");
  const fixedDims = modelDims2(source);
  const drivers: JointGraph["drivers"] = turns.map(j => {
    const v = j.value;
    if (!v || typeof v !== "object" || !("param" in v) || (v.scale ?? 1) !== 1 || (v.add ?? 0) !== 0 || "formula" in v)
      throw Error("expected-direct-angle-parameter");
    const id = v.param;
    const parameter = def.instanceParams.find(p => p.name === id);
    if (!parameter || parameter.kind !== "angle" || parameter.formula)
      throw Error("expected-instance-angle");
    const parked = paramValue(def, part.values, id);
    if (parked === undefined || checkParamValue(parameter, parked)) throw Error("invalid-saved-angle");
    const { x, y, z } = j.axis.at;
    fixedDims.push(x, y, z);
    const { limits } = j;
    if (limits) fixedDims.push(limits.min, limits.max);
    const lo = Math.max(-360000, parameter.min ?? -Infinity, limits ? read(limits.min) : -Infinity);
    const hi = Math.min(360000, parameter.max ?? Infinity, limits ? read(limits.max) : Infinity);
    return { id, range: [lo, hi] };
  });
  const fixed = paramsOfDims(def, fixedDims);
  if (new Set(drivers.map(d => d.id)).size !== turns.length || drivers.some(d => fixed.has(d.id)))
    throw Error("joint-drivers-must-be-independent-of-shape-pivots-and-limits");
  const controls = Array.from<JointPathMove["frames"][number]>(frames).map(frame => {
    if (!frame || typeof frame !== "object" || Array.isArray(frame) || Object.keys(frame).length !== drivers.length)
      throw Error("incomplete-joint-frame");
    return drivers.map(({ id, range: [lo, hi] }) => {
      const angle = frame[id];
      if (!Object.hasOwn(frame, id) || angle === undefined || !Number.isFinite(angle) || !(lo <= angle && angle <= hi))
        throw Error("missing-or-out-of-range-angle");
      return angle;
    });
  });
  const segments: Segment3[] = controls.slice(1).map((to, i) => [controls[i] ?? [], to]);

  // The kernel's body programs and joint axes share the zero-angle drawing.
  // Graph frames instead start at their own pin. Resolve parents first even
  // when a stored child precedes its parent. Mount before placing in plan.
  const joints: Joint3[] = [];
  const origins = new Map<number, Vec3>([[-1, zero]]);
  const turnBase = (parent: number, axis: Axis3, deg: number) => {
    if (!deg) return parent;
    const frame = joints.length;
    joints.push({ id: "$base" + frame, parent, at: zero, kind: "R", axis, q: [deg] });
    origins.set(frame, zero);
    return frame;
  };
  const yaw = turnBase(-1, 2, part.rotationDeg);
  const base = part.mount === "turned_over" ? turnBase(yaw, 0, 180) : part.mount === "on_side" ? turnBase(yaw, 1, -90) : yaw;
  const framesOf = new Map<string, number>([[GROUND_BODY, base]]);
  const jointOf = new Map(source.joints.map(j => [j.child, j]));
  function frameOf(body: string): number {
    const known = framesOf.get(body);
    if (known !== undefined) return known;
    const j = jointOf.get(body);
    const parent = j ? frameOf(j.parent) : base;
    let frame = parent;
    if (j?.kind === "revolute") {
      const { x, y, z } = j.axis.at;
      const origin: Vec3 = [read(x), read(y), read(z)];
      const from = origins.get(parent) ?? zero;
      const axis = ({ x: 0, y: 1, z: 2 } as const)[j.axis.along];
      frame = joints.length;
      joints.push({ id: j.id, parent, kind: "R", axis, at: triple(i => (origin[i] - from[i]) / 1000), q: [{ d: turns.indexOf(j) }] });
      origins.set(frame, origin);
    }
    framesOf.set(body, frame);
    return frame;
  }
  const boxes: PathBox[] = [];
  for (const body of pose.bodies) {
    const frame = frameOf(body.id);
    for (const { op, operation, transform } of body.program.steps) {
      if (operation !== "join" || transform || op.kind !== "extrude" || op.loops.length !== 1)
        throw Error("expected-rectangular-extrusions");
      const corners = [op.start, op.end].flatMap(w => (op.loops[0] ?? []).map(([u, v]) => inFrame(op.frame, u, v, w)));
      const box = boxOf(corners);
      if (!hasCorners(corners, box) || !axes.every(i => box.lo[i] < box.hi[i])) throw Error("expected-rectangular-extrusions");
      boxes.push({ bodyId: body.id, frame, ...box });
    }
  }
  if (boxes.length !== source.features.length || !boxes.some(b => b.frame !== base)) throw Error("incomplete-joint-bodies");
  return { boxes, base, origins, drivers, joints, segments, maxPoses };
}
