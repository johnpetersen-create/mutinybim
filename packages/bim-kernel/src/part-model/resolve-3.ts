import type { Mat4Tuple, SolidStep, Vec3Tuple } from "@permitzip/bim-geometry";
import { fineLengthText, lengthText, type UnitSystem } from "../display-units";
import type { Dim } from "../part-dim";
import { IDENTITY_MAT4 as IDENTITY } from "./mat4";
import { AXIS, apply, boxCorners, modelDims2, mul, resolveSkins, resolveSolidFeatures, rotation, solidModelIssues, translation, type Bounds } from "./resolve-2";
import { boundsOf, safeNum, type ModelIssue, type ResolvedBody, type ResolvedClosure, type ResolvedJoint, type ResolvedPartModel, type ResolvedSketch, type ResolveOptions } from "./resolve-common";
import type { ResolvedSkin, SkinBody } from "./skin";
import { fixedTrackFoldAngle, solveTurnToLine, solveTwoLinks, type SolveRefusal } from "./closure-solve";
import { DEFAULT_CLOSURE_TOLERANCE_MM, GROUND_BODY, type BodyPoint, type LineDirection, type PartClosure, type PartJoint, type PartModel3 } from "./schema-3";

/** A joint value a rounding hair past its limit is still at the limit. */
const LIMIT_SLACK = 1e-9;

const sub = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3Tuple): number => Math.hypot(a[0], a[1], a[2]);
const cross = (a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const roundedPoint = ([x, y, z]: Vec3Tuple): Vec3Tuple => [Math.fround(x), Math.fround(y), Math.fround(z)];

/** The move that undoes a rigid move. */
function inverseRigid(m: Mat4Tuple): Mat4Tuple {
  return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, -(m[0] * m[12] + m[1] * m[13] + m[2] * m[14]), -(m[4] * m[12] + m[5] * m[13] + m[6] * m[14]), -(m[8] * m[12] + m[9] * m[13] + m[10] * m[14]), 1];
}

/** A direction moved by a rigid move: turned, never shifted. Only the turn is read, so a body far from the origin keeps every digit of the direction. */
function movedDirection(m: Mat4Tuple, d: Vec3Tuple): Vec3Tuple {
  return [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]];
}

/**
 * A solved turn inside the joint's limits when whole turns put it there: a leaf folded flat reads -180° or 180° as its
 * limits say, and a joint whose limits run past a full turn reads 720° for 0° when that is where they are. Of the whole
 * turns that fit, the fewest.
 */
function intoLimits(deg: number, min: number, max: number): number {
  const lo = Math.ceil((min - LIMIT_SLACK - deg) / 360);
  const hi = Math.floor((max + LIMIT_SLACK - deg) / 360);
  if (lo > hi) return deg;
  const turns = lo > 0 ? lo : hi < 0 ? hi : 0;
  return deg + turns * 360;
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/** The finest length a message shows, millimetres: a thousandth of an inch, or a tenth of a millimetre. */
const FINEST_SHOWN_MM: Record<UnitSystem, number> = { imperial: 0.0254, metric: 0.1 };

/** A gap (how far open a closure is, how far out of reach), as a sentence says it: finely under an inch, as any length above. One too small to print is "less than" the finest length that does. */
function gapText(mm: number, units: UnitSystem | undefined): string {
  const finest = FINEST_SHOWN_MM[units ?? "imperial"];
  if (mm < finest) return `less than ${fineLengthText(finest, units)}`;
  return mm < 25.4 ? fineLengthText(mm, units) : lengthText(mm, units);
}

export interface PreparedPartModel3 {
  readonly model: PartModel3;
  readonly sketches: ReadonlyMap<string, ResolvedSketch>;
  readonly boundsBy: ReadonlyMap<string, readonly Bounds[]>;
  readonly order: readonly string[];
  readonly segments: number;
  readonly notes: readonly string[];
  readonly unloaded: readonly ModelIssue[];
  readonly bodyNames: ReadonlyMap<string, string>;
  readonly bodyOfFeature: ReadonlyMap<string, string>;
  readonly jointOfBody: ReadonlyMap<string, PartJoint>;
  readonly jointById: ReadonlyMap<string, PartJoint>;
  readonly closureList: readonly PartClosure[];
  readonly solverOf: ReadonlyMap<string, PartClosure>;
  readonly solvers: ReadonlySet<string>;
  readonly baseBodies: ReadonlyArray<Omit<ResolvedBody, "transform">>;
  readonly skins: readonly ResolvedSkin[];
  readonly prePlaceIssues: readonly ModelIssue[];
  readonly postPlaceIssues: readonly ModelIssue[];
}

/** Resolve solid features and structural body/joint/closure topology once before stepping joint poses. */
export function preparePartModel3(model: PartModel3, num: (d: Dim, field: string) => number, options: ResolveOptions = {}): PreparedPartModel3 {
  const { sketches, stepsBy, boundsBy, order, segments, issues: prePlaceIssues, notes, unloaded } = resolveSolidFeatures(model, num, options);

  // Which body each feature belongs to.
  const bodyNames = new Map<string, string>([[GROUND_BODY, "the fixed piece"]]);
  const bodyOfFeature = new Map<string, string>();
  const featureIds = new Set(model.features.map((f) => f.id));
  for (const b of model.bodies) {
    if (b.id === GROUND_BODY) {
      prePlaceIssues.push({ field: b.id, message: `"${GROUND_BODY}" is the part's fixed piece; give body "${b.name}" another id` });
      continue;
    }
    if (bodyNames.has(b.id)) {
      prePlaceIssues.push({ field: b.id, message: `Body ${b.id} is defined twice` });
      continue;
    }
    bodyNames.set(b.id, b.name);
    for (const f of b.features) {
      if (!featureIds.has(f)) prePlaceIssues.push({ field: b.id, message: `Body "${b.name}" lists feature ${f}, which isn't in the model` });
      else if (bodyOfFeature.has(f)) prePlaceIssues.push({ field: b.id, message: `Feature ${f} is in body "${bodyNames.get(bodyOfFeature.get(f) ?? "") ?? ""}" and in body "${b.name}"; a feature belongs to one body` });
      else bodyOfFeature.set(f, b.id);
    }
  }

  // The joint that moves each body.
  const jointOfBody = new Map<string, PartJoint>();
  const jointIds = new Set<string>();
  for (const j of model.joints) {
    if (jointIds.has(j.id)) {
      prePlaceIssues.push({ field: j.id, message: `Joint ${j.id} is defined twice` });
      continue;
    }
    jointIds.add(j.id);
    if (j.child === GROUND_BODY || !bodyNames.has(j.child)) {
      prePlaceIssues.push({ field: j.id, message: j.child === GROUND_BODY ? `Joint "${j.name}" moves the part's fixed piece; a joint moves a body` : `Joint "${j.name}" moves body ${j.child}, which doesn't exist` });
      continue;
    }
    if (!bodyNames.has(j.parent)) {
      prePlaceIssues.push({ field: j.id, message: `Joint "${j.name}" rides on body ${j.parent}, which doesn't exist (use "${GROUND_BODY}" for the part's fixed piece)` });
      continue;
    }
    const other = jointOfBody.get(j.child);
    if (other) {
      prePlaceIssues.push({ field: j.id, message: `Body "${bodyNames.get(j.child) ?? j.child}" is moved by joint "${other.name}" and by joint "${j.name}"; a body has one joint (say what else holds it with a closure)` });
      continue;
    }
    jointOfBody.set(j.child, j);
  }

  // The closure that solves each joint that has no value of its own.
  const closureList: PartClosure[] = [];
  const closureIds = new Set<string>();
  for (const c of model.closures) {
    if (closureIds.has(c.id)) {
      prePlaceIssues.push({ field: c.id, message: `Closure ${c.id} is defined twice` });
      continue;
    }
    closureIds.add(c.id);
    closureList.push(c);
  }
  const jointById = new Map<string, PartJoint>();
  for (const j of jointOfBody.values()) jointById.set(j.id, j);
  const solverOf = new Map<string, PartClosure>();
  const namedInSolve = new Set<string>();
  /** Closures whose solve statement is well formed: the only ones that solve, and the only ones whose gap is theirs to explain. */
  const solvers = new Set<string>();
  const writtenJoints = new Set(model.joints.map((j) => j.id));
  for (const c of closureList) {
    if (!c.solve) continue;
    const label = `Closure "${c.name}"`;
    let sound = true;
    const want = c.kind === "on_line" ? 1 : 2;
    if (c.solve.joints.length !== want) {
      prePlaceIssues.push({ field: c.id, message: c.kind === "on_line" ? `${label} solves ${c.solve.joints.length} joints; a point held on a line sets one turning joint` : `${label} solves ${c.solve.joints.length} joint; two points held together set two turning joints in a row (the shoulder, then the elbow)` });
      sound = false;
    }
    if (c.solve.joints.length === 2 && c.solve.joints[0] === c.solve.joints[1]) {
      prePlaceIssues.push({ field: c.id, message: `${label} names joint ${c.solve.joints[0]} twice; it solves two different joints, the shoulder then the elbow` });
      sound = false;
    }
    for (const id of c.solve.joints) {
      namedInSolve.add(id);
      const j = jointById.get(id);
      const other = solverOf.get(id);
      // A joint written in the model but refused above has said why already.
      if (!j && writtenJoints.has(id)) {
        sound = false;
        continue;
      }
      if (!j) prePlaceIssues.push({ field: c.id, message: `${label} solves joint ${id}, which doesn't exist` });
      else if (j.kind !== "revolute") prePlaceIssues.push({ field: c.id, message: `${label} solves "${j.name}", which ${j.kind === "fixed" ? "is fixed" : "slides"}; a closure solves turning joints${j.kind === "prismatic" ? `, so give "${j.name}" a value` : ""}` });
      else if (j.value !== undefined) prePlaceIssues.push({ field: c.id, message: `"${j.name}" has a value and ${label} solves it too; give the joint a value or let the closure solve it, not both` });
      else if (other) prePlaceIssues.push({ field: c.id, message: `"${j.name}" is solved by closure "${other.name}" and by closure "${c.name}"; one closure solves a joint` });
      else continue;
      sound = false;
    }
    if (!sound) continue;
    solvers.add(c.id);
    for (const id of c.solve.joints) solverOf.set(id, c);
  }
  for (const j of jointById.values()) {
    if (j.kind === "fixed" || j.value !== undefined || namedInSolve.has(j.id)) continue;
    prePlaceIssues.push({ field: j.id, message: j.kind === "prismatic" ? `"${j.name}" slides and has no value: give it one (a closure solves turning joints only)` : `"${j.name}" has no value: give it one, or name it in the solve of the closure that holds it` });
  }

  // Each body's own program, in the model's feature order.
  const stepsOf = new Map<string, SolidStep[]>([[GROUND_BODY, []]]);
  for (const id of bodyNames.keys()) if (!stepsOf.has(id)) stepsOf.set(id, []);
  const drawnOf = new Map<string, Bounds[]>();
  for (const id of order) {
    const body = bodyOfFeature.get(id) ?? GROUND_BODY;
    stepsOf.get(body)?.push(...(stepsBy.get(id) ?? []));
    const drawn = drawnOf.get(body) ?? [];
    drawnOf.set(body, drawn);
    drawn.push(...(boundsBy.get(id) ?? []));
  }
  for (const id of bodyNames.keys()) if (!drawnOf.has(id)) drawnOf.set(id, []);
  const postPlaceIssues: ModelIssue[] = [];
  const baseBodies: Array<Omit<ResolvedBody, "transform">> = [];
  for (const [id, name] of bodyNames) {
    const steps = stepsOf.get(id) ?? [];
    const first = steps[0];
    if (first && first.operation !== "join" && unloaded.length === 0) postPlaceIssues.push({ field: first.id, message: id === GROUND_BODY ? "The first solid feature must add material (join); there is nothing yet to cut or intersect" : `Body "${name}": its first solid feature must add material (join); there is nothing yet in the body to cut or intersect` });
    baseBodies.push({ id, name: id === GROUND_BODY ? GROUND_BODY : name, program: { steps, circularSegments: segments }, drawnBounds: drawnOf.get(id) ?? [] });
  }
  solidModelIssues(model, sketches, postPlaceIssues);
  const skins = model.features.some((f) => f.kind === "skin") ? resolveSkins(model, num, options, skinBodies(baseBodies, jointOfBody, num), prePlaceIssues, unloaded) : [];
  for (const { id, boxes } of skins) {
    const listed = bodyOfFeature.get(id);
    if (listed !== undefined) prePlaceIssues.push({ field: id, message: `Body "${bodyNames.get(listed) ?? listed}" lists ${id}, a skin. A skin says which bodies it follows; leave it out of the body's features` });
    for (const { body, min, max } of boxes) drawnOf.get(body)?.push({ id, min, max });
  }

  return { model, sketches, boundsBy, order, segments, notes, unloaded, bodyNames, bodyOfFeature, jointOfBody, jointById, closureList, solverOf, solvers, baseBodies, skins, prePlaceIssues, postPlaceIssues };
}

/**
 * The line of each body as drawn, for a skin's points to follow the nearest:
 * from its joint to the joint of each body it carries, or, where it carries
 * none, on through the middle of what it draws. A body that only passes a turn on (its
 * joint and its children's in one place) has no line of its own.
 */
function skinBodies(bodies: PreparedPartModel3["baseBodies"], jointOfBody: ReadonlyMap<string, PartJoint>, num: (d: Dim, field: string) => number): Map<string, SkinBody> {
  const joints = new Map<string, Vec3Tuple>();
  const carried = new Map<string, Vec3Tuple[]>();
  for (const [body, j] of jointOfBody) {
    if (j.kind === "fixed") continue;
    const { x, y, z } = j.axis.at;
    let at: Vec3Tuple;
    try {
      at = [num(x, j.name), num(y, j.name), num(z, j.name)];
    } catch {
      // Said where the joint is placed.
      continue;
    }
    joints.set(body, at);
    carried.set(j.parent, [...(carried.get(j.parent) ?? []), at]);
  }
  return new Map(bodies.map(({ id, name, drawnBounds }) => {
    const from = joints.get(id);
    const box = drawnBounds.length > 0 ? boundsOf(drawnBounds.flatMap(boxCorners)) : null;
    const middle: Vec3Tuple | null = box && [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
    const start = from ?? middle;
    if (!start) return [id, { name, lines: [] }];
    const ends = (carried.get(id) ?? []).filter((at) => len(sub(at, start)) > 1);
    if (ends.length > 0) return [id, { name, lines: ends.map((at) => [start, at] as const) }];
    if (carried.has(id) && !middle) return [id, { name, lines: [] }];
    const before = from && joints.get(jointOfBody.get(id)?.parent ?? "");
    // Through the middle of what it draws to the far side. With nothing drawn, it goes on as far again as the body it hangs from.
    const end: Vec3Tuple = middle ? [2 * middle[0] - start[0], 2 * middle[1] - start[1], 2 * middle[2] - start[2]] : (before && len(sub(start, before)) > 1 ? [2 * start[0] - before[0], 2 * start[1] - before[1], 2 * start[2] - before[2]] : start);
    return [id, { name, lines: [[start, end] as const] }];
  }));
}

/**
 * Pose a prepared schema 3 mechanism at the parameter values read by `num`, without re-solving sketches or solid features.
 * With `only`, just those bodies and the ones they ride on are placed, and nothing else is worked out or checked: for a
 * search that tries many poses of one limb.
 */
export function posePreparedPartModel3(prepared: PreparedPartModel3, num: (d: Dim, field: string) => number, options: ResolveOptions = {}, computeFeatureBounds = true, only?: ReadonlySet<string>): ResolvedPartModel {
  const { model, sketches, boundsBy, order, notes, unloaded, bodyNames, bodyOfFeature, jointOfBody, jointById, closureList, solverOf, solvers, baseBodies, skins, prePlaceIssues, postPlaceIssues } = prepared;
  const issues: ModelIssue[] = [...prePlaceIssues];
  const safe = safeNum(num, issues);

  // Each body's place: its parent's, then its own joint's move.
  const places = new Map<string, Mat4Tuple>([[GROUND_BODY, IDENTITY]]);
  const values = new Map<string, number | null>();
  const walking = new Set<string>();
  /** The closures being solved now, innermost last, each with the bodies that were waiting on it when it began. */
  const solving: Array<{ readonly closure: PartClosure; readonly held: ReadonlySet<string> }> = [];
  const readPoint = ({ x, y, z }: BodyPoint["at"], label: string): Vec3Tuple | null => {
    const a = safe(x, label), b = safe(y, label), c = safe(z, label);
    return a === null || b === null || c === null ? null : [a, b, c];
  };
  const axisAts = new Map<string, Vec3Tuple | null>();
  const axisAt = (j: Exclude<PartJoint, { kind: "fixed" }>): Vec3Tuple | null => {
    const known = axisAts.get(j.id);
    if (known !== undefined) return known;
    const at = readPoint(j.axis.at, `"${j.name}" axis`);
    axisAts.set(j.id, at);
    return at;
  };
  // A closure's points and direction are read once: solving it and checking it share the numbers, and a bad one is said once.
  const point3s = new Map<BodyPoint["at"], Vec3Tuple | null>();
  const point3 = (p: BodyPoint["at"], label: string): Vec3Tuple | null => {
    const known = point3s.get(p);
    if (known !== undefined) return known;
    const at = readPoint(p, label);
    point3s.set(p, at);
    return at;
  };
  const directions = new Map<LineDirection, Vec3Tuple | null>();
  /** A line's unit direction as drawn: one of the part's axes, or any direction with a length. */
  const direction = (along: LineDirection, label: string): Vec3Tuple | null => {
    if (typeof along === "string") return AXIS[along];
    const known = directions.get(along);
    if (known !== undefined) return known;
    const v = point3(along, label);
    const l = v ? len(v) : 0;
    if (v && l < 1e-9) issues.push({ field: label, message: `${label}: its line's direction has no length; give it a direction to run along` });
    const unit: Vec3Tuple | null = v && l >= 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null;
    directions.set(along, unit);
    return unit;
  };
  const ridesOn = (body: string, on: string): boolean => {
    let at = body;
    for (let i = 0; i <= model.joints.length; i++) {
      if (at === on) return true;
      const j = jointOfBody.get(at);
      if (!j) return false;
      at = j.parent;
    }
    return false;
  };
  const refusalText = (label: string, r: SolveRefusal, first: PartJoint, second: PartJoint | undefined): string => {
    const L = (mm: number): string => lengthText(mm, options.units);
    if (r.refused === "unreachable") {
      const short = gapText(r.shortMm, options.units);
      if (!second) return `${label} can't close: "${first.name}" carries its point ${L(r.reachMm)} from its axis, and the line comes no nearer than ${L(r.distanceMm)} (${short} out of reach)`;
      return r.reason === "too_far"
        ? `${label} can't close: "${first.name}" and "${second.name}" reach ${L(r.reachMm)} at most, and the point to reach is ${L(r.distanceMm)} away (${short} out of reach)`
        : `${label} can't close: "${first.name}" and "${second.name}" fold no nearer than ${L(r.reachMm)} to "${first.name}"'s axis, and the point to reach is ${L(r.distanceMm)} from it (${short} too near)`;
    }
    const why: Record<typeof r.reason, string> = {
      point_on_axis: `its point is on "${first.name}"'s axis, so turning "${first.name}" doesn't move it`,
      line_along_axis: `its line runs along "${first.name}"'s axis, so the turn never crosses it`,
      line_not_square: `its line isn't square to "${first.name}"'s axis; a point turning about the axis stays on a line only when the line is square to it`,
      first_link_no_length: `"${second?.name ?? ""}"'s axis is on "${first.name}"'s, so the link between them has no length`,
      second_link_no_length: `its point is on "${second?.name ?? ""}"'s axis, so the link that carries it has no length`,
      target_on_axis: `the point to reach is on "${first.name}"'s axis, so every turn of "${first.name}" reaches it as well as any other`,
      not_finite: "its lengths are too large to work a turn out from",
    };
    return `${label} can't be solved: ${why[r.reason]}`;
  };
  const solved = new Map<string, number>();
  const fixedTrackFolds = new Map<string, number>();
  const attempted = new Set<string>();
  /** Work out the joints a closure solves, once. A loop it can't solve leaves them unset, with the reason as an issue. */
  const solveClosure = (c: PartClosure): void => {
    if (attempted.has(c.id) || !c.solve) return;
    attempted.add(c.id);
    const label = `Closure "${c.name}"`;
    const toleranceMm = c.toleranceMm ?? DEFAULT_CLOSURE_TOLERANCE_MM;
    const say = (message: string): void => {
      issues.push({ field: c.id, message });
    };
    const placeFor = (body: string): Mat4Tuple => {
      solving.push({ closure: c, held: new Set(walking) });
      const place = placeOf(body);
      solving.pop();
      return place;
    };
    const [first, second] = c.solve.joints.map((id) => jointById.get(id));
    if (!first || first.kind !== "revolute") return;
    const k = AXIS[first.axis.along];
    if (c.kind === "on_line") {
      if (c.point.body !== first.child) return say(`${label} solves "${first.name}", so its point must be on body "${bodyNames.get(first.child) ?? first.child}", the one "${first.name}" moves`);
      if (!bodyNames.has(c.line.body)) return;
      if (ridesOn(c.line.body, first.child)) return say(`${label} solves "${first.name}", so its line can't be on a body "${first.name}" moves`);
      const pivot = axisAt(first);
      const point = point3(c.point.at, label);
      const lineAt = point3(c.line.at, label);
      const along = direction(c.line.along, label);
      if (!pivot || !point || !lineAt || !along) return;
      const shoulder = jointOfBody.get(first.parent);
      if (c.line.body === GROUND_BODY && shoulder?.kind === "revolute" && shoulder.parent === GROUND_BODY && shoulder.axis.along === first.axis.along && shoulder.value !== undefined) {
        const at = axisAt(shoulder);
        const angle = values.get(shoulder.id);
        const fold = at && angle != null ? fixedTrackFoldAngle({ axisAt: pivot, axis: k, point, lineAt, lineAlong: along, branch: c.solve.branch, toleranceMm }, at, angle) : null;
        if (fold !== null) {
          fixedTrackFolds.set(first.id, fold);
          solved.set(first.id, fold === -180 ? 180 : fold);
          return;
        }
      }
      // The line where its body now is, seen from the body the joint rides on.
      const toParent = mul(inverseRigid(placeOf(first.parent)), placeFor(c.line.body));
      const r = solveTurnToLine({ axisAt: pivot, axis: k, point, lineAt: apply(toParent, lineAt), lineAlong: movedDirection(toParent, along), branch: c.solve.branch, toleranceMm });
      if ("refused" in r) return say(refusalText(label, r, first, undefined));
      solved.set(first.id, r.deg);
      return;
    }
    if (!second || second.kind !== "revolute") return;
    if (second.parent !== first.child) return say(`${label} solves "${first.name}" then "${second.name}", so "${second.name}" must ride on body "${bodyNames.get(first.child) ?? first.child}", the one "${first.name}" moves (the shoulder first, then the elbow)`);
    if (second.axis.along !== first.axis.along) return say(`${label} can't be solved: "${first.name}" turns about ${first.axis.along} and "${second.name}" about ${second.axis.along}; the two must turn about the same direction`);
    const aOnTip = c.a.body === second.child;
    const bOnTip = c.b.body === second.child;
    const [tipPoint, targetPoint] = aOnTip ? [c.a, c.b] : [c.b, c.a];
    if (aOnTip === bOnTip || (bodyNames.has(targetPoint.body) && ridesOn(targetPoint.body, first.child))) return say(`${label} solves "${first.name}" and "${second.name}", so one of its points must be on body "${bodyNames.get(second.child) ?? second.child}", the one "${second.name}" moves, and the other on a body neither joint moves`);
    if (!bodyNames.has(targetPoint.body)) return;
    const shoulder = axisAt(first);
    const elbow = axisAt(second);
    const tip = point3(tipPoint.at, label);
    const target = point3(targetPoint.at, label);
    if (!shoulder || !elbow || !tip || !target) return;
    const toParent = mul(inverseRigid(placeOf(first.parent)), placeFor(targetPoint.body));
    const r = solveTwoLinks({ axis: k, shoulderAt: shoulder, elbowAt: elbow, tip, target: apply(toParent, target), branch: c.solve.branch, toleranceMm });
    if ("refused" in r) return say(refusalText(label, r, first, second));
    solved.set(first.id, r.shoulderDeg);
    solved.set(second.id, r.elbowDeg);
  };
  const ownMove = (j: PartJoint): Mat4Tuple => {
    if (j.kind === "fixed") {
      values.set(j.id, null);
      return IDENTITY;
    }
    const turn = j.kind === "revolute";
    let value: number | null;
    if (j.value !== undefined) value = safe(j.value, `"${j.name}" ${turn ? "angle" : "travel"}`);
    else {
      const solver = solverOf.get(j.id);
      if (solver) solveClosure(solver);
      value = solved.get(j.id) ?? null;
    }
    const at = axisAt(j);
    values.set(j.id, value);
    if (value === null || at === null) return IDENTITY;
    const [x, y, z] = at;
    if (j.limits) {
      const min = safe(j.limits.min, `"${j.name}" least`);
      const max = safe(j.limits.max, `"${j.name}" most`);
      if (j.value === undefined && min !== null && max !== null && min <= max) {
        value = intoLimits(value, min, max);
        values.set(j.id, value);
      }
      // A turn reads in degrees; a slide is a length, in the units the model is shown in.
      const text = (v: number): string => (turn ? `${round(v)}°` : lengthText(v, options.units));
      if (min !== null && max !== null && min > max) issues.push({ field: j.id, message: `"${j.name}" has its limits the wrong way round: least ${text(min)}, most ${text(max)}` });
      else if (min !== null && value < min - LIMIT_SLACK) issues.push({ field: j.id, message: `"${j.name}" is at ${text(value)}; it goes no lower than ${text(min)}` });
      else if (max !== null && value > max + LIMIT_SLACK) issues.push({ field: j.id, message: `"${j.name}" is at ${text(value)}; it goes no further than ${text(max)}` });
    }
    const k = AXIS[j.axis.along];
    return turn ? rotation(k, value, [x, y, z]) : translation([k[0] * value, k[1] * value, k[2] * value]);
  };
  const placeOf = (body: string): Mat4Tuple => {
    const known = places.get(body);
    if (known) return known;
    const j = jointOfBody.get(body);
    if (!j) {
      // No joint: the body stays where it was drawn.
      places.set(body, IDENTITY);
      return IDENTITY;
    }
    if (walking.has(body)) {
      // The closure is to blame only when the body met again was already waiting on it; a ring of joints met on the way is the joints' own.
      const waiting = solving[solving.length - 1];
      if (waiting?.held.has(body)) issues.push({ field: waiting.closure.id, message: `Closure "${waiting.closure.name}" can't be solved before body "${bodyNames.get(body) ?? body}" is placed, and that body waits on the closure; give one of the joints between them a value` });
      else issues.push({ field: j.id, message: `Body "${bodyNames.get(body) ?? body}" rides on itself through joint "${j.name}"; joints must lead back to "${GROUND_BODY}"` });
      return IDENTITY;
    }
    walking.add(body);
    const place = mul(placeOf(j.parent), ownMove(j));
    walking.delete(body);
    places.set(body, place);
    return place;
  };
  if (only) {
    const bodies = baseBodies.filter((b) => only.has(b.id)).map((b) => ({ ...b, transform: placeOf(b.id) }));
    return { sketches, program: { steps: [], circularSegments: prepared.segments }, bodies, joints: [], closures: [], featureBounds: [], issues, notes, unloaded };
  }
  for (const b of model.bodies) if (bodyNames.has(b.id) && b.id !== GROUND_BODY) placeOf(b.id);

  const featureBounds: Bounds[] = [];
  if (computeFeatureBounds) {
    for (const id of order) {
      const body = bodyOfFeature.get(id) ?? GROUND_BODY;
      const place = places.get(body) ?? IDENTITY;
      for (const b of boundsBy.get(id) ?? []) {
        const corners = boxCorners(b).flatMap((p) => [apply(place, p), roundedPoint(apply(place, roundedPoint(p)))]);
        featureBounds.push({ id: b.id, ...boundsOf(corners) });
      }
      const skin = skins.find((s) => s.id === id);
      // Each of its points is a mean of where its bodies would put it, so it is inside the box round them all.
      if (skin) featureBounds.push({ id, ...boundsOf(skin.boxes.flatMap((b) => boxCorners(b).map((p) => apply(places.get(b.body) ?? IDENTITY, p)))) });
    }
  }
  const bodies: ResolvedBody[] = baseBodies.map((b) => ({ ...b, transform: places.get(b.id) ?? IDENTITY }));
  issues.push(...postPlaceIssues);

  // Closures: what the joints alone don't hold, checked where the bodies now are.
  const at = (p: BodyPoint, label: string): Vec3Tuple | null => {
    if (!bodyNames.has(p.body)) {
      issues.push({ field: label, message: `${label} names body ${p.body}, which doesn't exist (use "${GROUND_BODY}" for the part's fixed piece)` });
      return null;
    }
    const drawn = point3(p.at, label);
    return drawn === null ? null : apply(places.get(p.body) ?? IDENTITY, drawn);
  };
  const closures: ResolvedClosure[] = [];
  for (const c of closureList) {
    const label = `Closure "${c.name}"`;
    const toleranceMm = c.toleranceMm ?? DEFAULT_CLOSURE_TOLERANCE_MM;
    let openMm: number | null = null;
    if (c.kind === "coincident") {
      const a = at(c.a, label);
      const b = at(c.b, label);
      if (a && b) openMm = len(sub(a, b));
    } else {
      const p = at(c.point, label);
      const p0 = at(c.line, label);
      const k = direction(c.line.along, label);
      // The line's direction where its body now is (a rigid move keeps it a unit vector).
      if (p && p0 && k) openMm = len(cross(sub(p, p0), movedDirection(places.get(c.line.body) ?? IDENTITY, k)));
    }
    if (openMm === null) continue;
    // A closure that couldn't solve its joints has said why; how far open the drawn position leaves it adds nothing.
    // So has one whose solve statement was refused.
    const unsolved = c.solve !== undefined && (!solvers.has(c.id) || c.solve.joints.some((id) => !solved.has(id)));
    if (unsolved) continue;
    closures.push({ id: c.id, openMm, toleranceMm });
    if (openMm > toleranceMm) issues.push({ field: c.id, message: `${label} is open by ${gapText(openMm, options.units)}: the joint values don't keep ${c.kind === "coincident" ? "its two points together" : "its point on its line"}. ${c.solve ? "Its points and the joints it solves must lie in one plane, square to the joints' axes" : "Check the formulas of the joints between them"}` });
  }

  const joints: ResolvedJoint[] = [];
  for (const j of model.joints) {
    if (jointOfBody.get(j.child) !== j) continue;
    const solver = solverOf.get(j.id);
    const drawnAt = j.kind === "fixed" ? null : (axisAts.get(j.id) ?? null);
    const parent = places.get(j.parent) ?? IDENTITY;
    // Use a point on the axis with its redundant along-axis coordinate removed before transforming it.
    const anchor: Vec3Tuple | null = drawnAt && j.kind === "revolute"
      ? [j.axis.along === "x" ? 0 : drawnAt[0], j.axis.along === "y" ? 0 : drawnAt[1], j.axis.along === "z" ? 0 : drawnAt[2]]
      : drawnAt;
    const axis = j.kind !== "fixed" && anchor ? { axis: { at: apply(parent, anchor), along: movedDirection(parent, AXIS[j.axis.along]) } } : {};
    const fixedTrackFold = fixedTrackFolds.get(j.id);
    joints.push({ id: j.id, kind: j.kind, parent: j.parent, child: j.child, value: values.get(j.id) ?? null, ...(solver ? { solvedBy: solver.id } : {}), ...(fixedTrackFold !== undefined ? { fixedTrackFold } : {}), ...axis });
  }
  const ground = bodies[0];
  return { sketches, program: ground ? ground.program : { steps: [], circularSegments: prepared.segments }, bodies, ...(skins.length > 0 ? { skins } : {}), joints, closures, featureBounds, issues, notes, unloaded };
}

export function resolvePartModel3(model: PartModel3, num: (d: Dim, field: string) => number, options: ResolveOptions = {}, computeFeatureBounds = true): ResolvedPartModel {
  return posePreparedPartModel3(preparePartModel3(model, num, options), num, options, computeFeatureBounds);
}

/** The dimensions only motion reads: joint axes, values and limits, and closure points. A body's drawn shape never depends on them. */
export function mechanismDims(model: PartModel3): Dim[] {
  const out: Dim[] = [];
  for (const j of model.joints) {
    if (j.kind === "fixed") continue;
    out.push(j.axis.at.x, j.axis.at.y, j.axis.at.z);
    // A joint a closure solves has no value of its own to read.
    if (j.value !== undefined) out.push(j.value);
    if (j.limits) out.push(j.limits.min, j.limits.max);
  }
  for (const c of model.closures) {
    const points = c.kind === "coincident" ? [c.a.at, c.b.at] : [c.point.at, c.line.at];
    // A line that runs along a direction of its own (not one of the part's axes) reads three more.
    if (c.kind === "on_line" && typeof c.line.along !== "string") points.push(c.line.along);
    for (const p of points) out.push(p.x, p.y, p.z);
  }
  return out;
}

/** Every dimension in a schema 3 model (for finding the parameters it reads). */
export function modelDims3(model: PartModel3): Dim[] {
  return [...modelDims2(model), ...mechanismDims(model)];
}
