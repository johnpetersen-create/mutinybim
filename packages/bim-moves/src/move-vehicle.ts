import { copyPlainData, type ModelState, type PartInstance } from "@permitzip/bim-kernel";
import { aabbOfPoints, type Convex } from "@permitzip/bim-lint";
import { drivenMm, legsOf, meetingOf, type DriveSegment, type Leg, type PlanShape, type Span } from "./drive-path";
import type { MoveLink } from "./linked-bounds";
import { byCodePoint, moveKey, moveScene, readFor, type MoveAnswer } from "./moves";

export type { DriveSegment } from "./drive-path";

/** One upright box of the vehicle: x ahead (+) and y left (+) of the middle of the axle that doesn't steer, z above the floor. */
export interface VehiclePiece { readonly id: string; readonly x: Span; readonly y: Span; readonly z: Span }
/** A rigid vehicle. The steered axle may be ahead (a van) or behind (a forklift): the path is the same either way. */
export interface SteeredVehicle {
  readonly wheelbaseMm: number;
  /** The most the steered wheels turn from straight ahead, up to 90. */
  readonly maxSteerDeg: number;
  readonly pieces: readonly VehiclePiece[];
}
/** Something in the way that isn't in the model, exact, with z above the floor. A box may be turned about its centre. */
export type DeclaredObstacle = { readonly id: string; readonly z: Span } & (
  | { readonly kind: "box"; readonly x: Span; readonly y: Span; readonly rotDeg?: number }
  | { readonly kind: "post"; readonly at: Span; readonly radiusMm: number });
export interface VehicleMove {
  readonly kind: "vehicle";
  readonly vehicle: SteeredVehicle;
  /** The level whose floor it drives on. */
  readonly levelId: string;
  /** The placed part this vehicle stands for, which is then not an obstacle to itself. It must stand where the drive starts. */
  readonly partId?: string;
  /** World position of the middle of the axle that doesn't steer; the heading is counterclockwise from +x. */
  readonly start: { readonly x: number; readonly y: number; readonly headingDeg: number };
  readonly segments: readonly DriveSegment[];
  readonly obstacles?: readonly DeclaredObstacle[];
}
export interface VehicleContact {
  readonly obstacleId: string;
  /** The piece of the vehicle that surely meets the obstacle first. */
  readonly piece: string;
  /** Proven apart before this distance, and surely touching or overlapping at `touchesByMm`. The first touch lies between. */
  readonly clearBeforeMm: number;
  readonly touchesByMm: number;
}
/** Distances are driven by the middle of the axle that doesn't steer, forward and backward alike. */
export interface VehicleMoveAnswer extends Pick<MoveAnswer, "state" | "coverage" | "basis" | "unresolved"> {
  readonly kind: "vehicle";
  /** The whole drive, or as far as it can be made when there's a `halt`. */
  readonly lengthMm: number;
  /** One row per obstacle, earliest first. */
  readonly contacts: readonly VehicleContact[];
  /** Null even when contacts exist if something earlier wasn't settled. */
  readonly firstContact: VehicleContact | null;
  readonly unresolvedEvidence: readonly { readonly obstacleId: string; readonly piece: string | null; readonly reason: string; readonly earliestPossibleMm: number }[];
  /** All driving before this distance was checked. */
  readonly clearBeforeMm: number;
  /** Only for a clear drive: the least gap it surely keeps, beside, above or below, and what comes that close.
   * The floor, and anything else that doesn't rise above it, is left out. */
  readonly closest: { readonly obstacleId: string; readonly piece: string; readonly gapMm: number } | null;
  /** Why the drive can't be made as stated. Nothing from that segment on was checked. */
  readonly halt: { readonly reason: "invalid-input" | "steering-lock"; readonly segment: number | null; readonly detail: string } | null;
  readonly assumes: string;
}
interface Solid { readonly shape: PlanShape; readonly z: Span; readonly exact: boolean }
type Halt = VehicleMoveAnswer["halt"];

const ASSUMES = "Low speed with no tyre slip on a flat floor, and the wheels turned only while stopped. The floor itself isn't checked for support.";
/** Past 1,000 km, rounding would no longer be small beside a millimetre. */
const LARGEST_MM = 1e9;
const usable = (...values: number[]) => values.every((v) => Number.isFinite(v) && Math.abs(v) <= LARGEST_MM);
/** Things that rise less than this above the floor count as the floor when stating a gap, never when looking for contact. */
const FLOOR_MM = 1e-3;
/** Room for the rounding of turned solids, so that solids that touch still touch. */
const roomFor = (...values: number[]) => 32 * Number.EPSILON * Math.max(1, ...values.map(Math.abs));
const wider = ([lo, hi]: Span, by: number): Span => [lo - by, hi + by];
const isSpan = ([lo, hi]: Span) => usable(lo, hi) && lo < hi;

/** Why the vehicle, its start or a declared obstacle can't be used, if so. */
export function invalidVehicleInput(spec: VehicleMove, floorMm: number | null): string | null {
  const { vehicle, start, segments, obstacles = [] } = spec;
  if (floorMm === null) return "The level isn't in the model.";
  if (!(usable(vehicle.wheelbaseMm) && vehicle.wheelbaseMm > 0)) return "The wheelbase must be more than zero.";
  if (!(Number.isFinite(vehicle.maxSteerDeg) && vehicle.maxSteerDeg > 0 && vehicle.maxSteerDeg <= 90)) return "The steering lock must be more than 0 and at most 90 degrees.";
  if (!vehicle.pieces.length) return "The vehicle has no pieces.";
  const flat = vehicle.pieces.find((p) => !isSpan(p.x) || !isSpan(p.y) || !isSpan(p.z));
  if (flat) return `Piece ${flat.id} needs x, y and z spans that run from low to high.`;
  if (!usable(start.x, start.y, start.headingDeg)) return "The start isn't a usable place and heading.";
  if (!segments.length) return "The drive has no segments.";
  const vague = obstacles.find((o) => !isKind(o.kind, "box", "post") || !isSpan(o.z) || (o.kind === "box" ? !isSpan(o.x) || !isSpan(o.y) || (o.rotDeg !== undefined && !usable(o.rotDeg)) : !usable(...o.at, o.radiusMm) || o.radiusMm < 0));
  return vague ? `Obstacle ${vague.id} has no usable shape.` : null;
}

/** Requests can come from code that isn't type-checked, so a kind is looked at, never assumed. */
const isKind = (kind: string, ...known: string[]) => known.includes(kind);

/** The first segment that can't be driven. A radius at the steering lock is allowed. */
export function undrivable({ vehicle, segments }: VehicleMove): Halt {
  const tightest = vehicle.wheelbaseMm / Math.tan(vehicle.maxSteerDeg * Math.PI / 180);
  let lengthMm = 0;
  for (const [segment, s] of segments.entries()) {
    // Reject missing numbers before arithmetic can turn null into zero travel.
    const valid = s.kind === "straight" ? Number.isFinite(s.lengthMm)
      : isKind(s.kind, "arc") && Number.isFinite(s.radiusMm) && s.radiusMm > 0 &&
        Number.isFinite(s.deg) && Math.abs(s.deg) <= 360 && (s.side === "left" || s.side === "right");
    if (valid) lengthMm += drivenMm(s);
    if (!valid || !usable(lengthMm))
      return { reason: "invalid-input", segment, detail: "A segment is a straight or an arc. A straight needs a length. An arc needs a side, a radius more than zero and at most 360 degrees. A drive can be 1,000 km long at most." };
    if (s.kind === "arc" && s.radiusMm < tightest * (1 - 1e-12))
      return { reason: "steering-lock", segment, detail: `The wheels can't turn far enough: ${s.radiusMm} mm is tighter than this vehicle's ${tightest.toFixed(1)} mm.` };
  }
  return null;
}

/** The smallest upright box round a solid that lies along one of its sides, and whether it is the solid itself. */
function uprightBox({ points, normals }: Convex): Solid {
  const { min, max } = aabbOfPoints(points), x = (min.x + max.x) / 2, y = (min.y + max.y) / 2;
  const size = Math.max(1, ...[min, max].flatMap((p) => [p.x, p.y, p.z].map(Math.abs)));
  const pad = roomFor(size), near = (a: number, b: number) => Math.abs(a - b) <= pad;
  const angles = new Set([0, ...normals.filter((n) => Math.abs(n.z) < 1e-9).map((n) => Math.atan2(n.y, n.x))]);
  let best: { area: number; shape: PlanShape; exact: boolean } | undefined;
  for (const angle of angles) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const seen = points.map((p) => ({ u: c * (p.x - x) + s * (p.y - y), v: c * (p.y - y) - s * (p.x - x), z: p.z }));
    const u0 = Math.min(...seen.map((p) => p.u)), u1 = Math.max(...seen.map((p) => p.u)), v0 = Math.min(...seen.map((p) => p.v)), v1 = Math.max(...seen.map((p) => p.v));
    const area = (u1 - u0) * (v1 - v0);
    if (best && area >= best.area * (1 - 1e-9)) continue;
    const onCorners = new Set(seen.map((p) => [near(p.u, u0) ? 0 : near(p.u, u1) ? 1 : 2, near(p.v, v0) ? 0 : near(p.v, v1) ? 1 : 2, near(p.z, min.z) ? 0 : near(p.z, max.z) ? 1 : 2].join("")));
    const u = (u0 + u1) / 2, v = (v0 + v1) / 2, cx = x + c * u - s * v, cy = y + s * u + c * v, hx = (u1 - u0) / 2 + pad, hy = (v1 - v0) / 2 + pad;
    best = { area, exact: points.length === 8 && onCorners.size === 8 && ![...onCorners].some((k) => k.includes("2")),
      shape: { kind: "box", x: [cx - hx, cx + hx], y: [cy - hy, cy + hy], rotDeg: angle * 180 / Math.PI } };
  }
  if (!best) throw new Error("A solid has no outline.");
  return { shape: best.shape, exact: best.exact, z: wider([min.z, max.z], pad) };
}

/** A declared obstacle, with the same room for rounding as a solid in the model. */
function declaredSolid(o: DeclaredObstacle, floorMm: number): Solid {
  const z: Span = [o.z[0] + floorMm, o.z[1] + floorMm];
  const pad = o.kind === "box" ? roomFor(...o.x, ...o.y, ...z) : roomFor(...o.at, o.radiusMm, ...z);
  const shape: PlanShape = o.kind === "box" ? { kind: "box", x: wider(o.x, pad), y: wider(o.y, pad), rotDeg: o.rotDeg ?? 0 }
    : { kind: "post", at: o.at, radiusMm: o.radiusMm + pad };
  return { shape, z: wider(z, pad), exact: true };
}

/** Whether the part may overlap the vehicle where the drive starts. Only its insertion point is known if its body can't be read. */
function standsAtStart(spec: VehicleMove, part: PartInstance, pieces: readonly Convex[], floorMm: number): boolean {
  const solids: Solid[] = pieces.length ? pieces.map(uprightBox)
    : [{ shape: { kind: "post", at: [part.position.x, part.position.y], radiusMm: 0 }, z: [-Infinity, Infinity], exact: false }];
  const parked = legsOf(spec.start, [{ kind: "straight", lengthMm: 0 }]);
  return (meetPieces(parked, spec.vehicle.pieces, floorMm, solids, Infinity)?.clearBeforeMm ?? null) !== null;
}

/** Drive a steered vehicle past everything in the model. A solid that isn't an upright box is checked as the box round it:
 * that can shorten the proven distance but never proves a hit. */
export function checkVehicleMove(model: ModelState, spec: VehicleMove, links: readonly MoveLink[]): VehicleMoveAnswer {
  return evaluateVehicle(model, spec, links);
}

/** Compare two drives in one synchronous read. A placed vehicle needs its
 * own obstacle exception and starting-pose check. Nothing survives this call. */
export function checkVehiclePair(model: ModelState, drives: readonly [VehicleMove, VehicleMove], links: readonly MoveLink[]): [VehicleMoveAnswer, VehicleMoveAnswer] {
  const invalid = (): never => { throw new Error("Give two plain vehicle drives."); };
  const pair = copyPlainData(drives, invalid, { depth: 12, entries: 16384, characters: 65536 });
  if (!Array.isArray(pair) || pair.length !== 2 || pair.some(d => d?.kind !== "vehicle")) return invalid();
  const [first, second] = pair;
  if (first.partId !== undefined || second.partId !== undefined) {
    return [checkVehicleMove(model, first, links), checkVehicleMove(model, second, links)];
  }
  const scene = moveScene(model, { partId: "" }, links, undefined);
  return [evaluateVehicle(model, first, links, scene), evaluateVehicle(model, second, links, scene)];
}

function evaluateVehicle(model: ModelState, spec: VehicleMove, links: readonly MoveLink[], shared?: ReturnType<typeof moveScene>): VehicleMoveAnswer {
  const { vehicle, partId } = spec;
  const level = model.elements[spec.levelId], floorMm = level?.kind === "level" ? level.elevationMm : null;
  // The floor's height is part of the question, so an answer goes stale when the level moves.
  const asked = { ...spec, partId: partId ?? "", floorMm };
  const own = partId === undefined ? undefined : model.elements[partId];
  const scene = shared ?? moveScene(model, asked, links, own);
  const { moving, obstacleBodies, note } = scene;
  // Never expose a cached receipt or mutable coverage rows to a caller.
  const basis = shared ? { ...scene.basis, moveKey: moveKey(asked) } : scene.basis;
  const context = shared ? scene.context.map(row => ({ ...row })) : scene.context;
  const coverage: MoveAnswer["coverage"] = [];
  if (partId !== undefined) coverage.push({ id: partId, grade: "reference", reason: "the-vehicle-itself" });
  let bad = partId !== undefined && own?.kind !== "part" ? "The vehicle's part isn't in the model." : invalidVehicleInput(spec, floorMm);
  // An excused part is never looked at again, so the wrong one would hide a real hit.
  if (bad === null && own?.kind === "part" && !standsAtStart(spec, own, moving.pieces, floorMm ?? 0)) bad = `Part ${own.id} doesn't stand where the drive starts, so it can't be the vehicle.`;
  const taken = new Set([...coverage.map((c) => c.id), ...obstacleBodies.map(([id]) => id)]);
  const twice = spec.obstacles?.find(({ id }) => taken.has(id) || !taken.add(id));
  if (bad === null && twice) bad = `Obstacle ${twice.id} needs an id that nothing else has.`;
  const halt: Halt = bad === null ? undrivable(spec) : { reason: "invalid-input", segment: null, detail: bad };
  const legs = bad === null ? legsOf(spec.start, spec.segments.slice(0, halt?.segment ?? undefined)) : [];
  const last = legs.at(-1), lengthMm = last ? last.fromMm + last.lengthMm : 0;

  const contacts: VehicleContact[] = [], unresolvedEvidence: VehicleMoveAnswer["unresolvedEvidence"][number][] = [];
  let closest: VehicleMoveAnswer["closest"] = null;
  const pass = (obstacleId: string, solids: readonly Solid[], reason: string) => {
    const met = meetPieces(legs, vehicle.pieces, floorMm ?? 0, solids, closest?.gapMm ?? Infinity);
    if (!met) return;
    if (met.clearBeforeMm === null) closest = { obstacleId, piece: met.piece, gapMm: met.gapMm };
    else {
      closest = { obstacleId, piece: met.piece, gapMm: 0 };
      if (met.touch) contacts.push({ obstacleId, piece: met.touch.piece, clearBeforeMm: met.clearBeforeMm, touchesByMm: met.touch.mm });
      // A sure hit doesn't settle what another piece may have met before it.
      if (met.doubt && (!met.touch || met.doubt.mm < met.touch.mm)) unresolvedEvidence.push({ obstacleId, piece: met.doubt.piece, reason, earliestPossibleMm: met.doubt.mm });
    }
  };
  const highestMm = bad === null ? (floorMm ?? 0) + Math.max(...vehicle.pieces.map((p) => p.z[1])) : -Infinity;
  for (const [id, stands] of obstacleBodies) {
    const body = readFor(stands, highestMm);
    coverage.push({ id, grade: body.grade, reason: note(id, body.reason) });
    if (body.grade === "unknown") unresolvedEvidence.push({ obstacleId: id, piece: null, reason: body.reason, earliestPossibleMm: 0 });
    if (!legs.length) continue;
    const solids = body.pieces.map(uprightBox).map((s) => ({ ...s, exact: s.exact && body.grade === "exact" }));
    pass(id, solids, solids.every((s) => s.exact) ? "touch-not-settled" : body.grade === "exact" ? "checked-as-the-box-round-it" : body.reason);
  }
  for (const o of legs.length ? spec.obstacles ?? [] : []) {
    coverage.push({ id: o.id, grade: "exact", reason: "declared-in-the-request" });
    pass(o.id, [declaredSolid(o, floorMm ?? 0)], "touch-not-settled");
  }

  contacts.sort((a, b) => a.touchesByMm - b.touchesByMm || byCodePoint(a.obstacleId, b.obstacleId));
  unresolvedEvidence.sort((a, b) => a.earliestPossibleMm - b.earliestPossibleMm || byCodePoint(a.obstacleId, b.obstacleId));
  const doubtMm = unresolvedEvidence[0]?.earliestPossibleMm ?? Infinity, first = contacts[0];
  const clearBeforeMm = Math.min(lengthMm, doubtMm, ...contacts.map((c) => c.clearBeforeMm));
  const state = first ? "blocked" : unresolvedEvidence.length || halt ? "not-proven" : "clear";
  return {
    kind: "vehicle", state, lengthMm, contacts, firstContact: first && first.touchesByMm <= doubtMm ? { ...first, clearBeforeMm } : null,
    unresolved: [...new Set(unresolvedEvidence.map((e) => e.obstacleId))].sort(byCodePoint), unresolvedEvidence, clearBeforeMm,
    closest: state === "clear" ? closest : null, halt, assumes: ASSUMES, coverage: [...coverage, ...context], basis,
  };
}

/** How the whole vehicle meets one obstacle, or null when nothing in it comes within `enoughMm`. */
function meetPieces(legs: readonly Leg[], pieces: readonly VehiclePiece[], floorMm: number,
  solids: readonly Solid[], enoughMm: number) {
  let gapMm = enoughMm, piece: string | null = null, clearBeforeMm: number | null = null;
  let touch: { mm: number; piece: string } | null = null, doubt: { mm: number; piece: string } | null = null;
  for (const p of pieces) for (const { shape, z, exact } of solids) {
    // Heights that only touch count as meeting.
    const apartMm = Math.max(p.z[0] + floorMm - z[1], z[0] - (p.z[1] + floorMm));
    if (apartMm > 0) {
      if (z[1] <= floorMm + FLOOR_MM || apartMm >= gapMm) continue;
      const beside = meetingOf(legs, p, shape, gapMm).gapMm;
      // Heights don't change along the drive, so the least gap is where the two are closest in plan. Rounded down.
      const least = Math.sqrt(beside * beside + apartMm * apartMm) * (1 - 1e-15);
      if (least < gapMm) { gapMm = least; piece = p.id; }
      continue;
    }
    const met = meetingOf(legs, p, shape, gapMm);
    if (met.gapMm < gapMm) { gapMm = met.gapMm; piece = p.id; }
    if (met.clearBeforeMm === null) continue;
    clearBeforeMm = Math.min(clearBeforeMm ?? Infinity, met.clearBeforeMm);
    if (exact && met.touchesByMm !== null) { if (!touch || met.touchesByMm < touch.mm) touch = { mm: met.touchesByMm, piece: p.id }; }
    else if (!doubt || met.clearBeforeMm < doubt.mm) doubt = { mm: met.clearBeforeMm, piece: p.id };
  }
  const named = touch?.piece ?? doubt?.piece ?? piece;
  return named === null ? null : { gapMm, piece: named, clearBeforeMm, touch, doubt };
}
