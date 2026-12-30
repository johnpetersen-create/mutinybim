import { canonicalJson, mountPoint, partBaseMm, partToWorld, sha256HexOf, type ModelState, type PartInstance, type Vec3 } from "@permitzip/bim-kernel";
import { aabbOfPoints, p3, type Convex, type P3 } from "@permitzip/bim-lint";
import type { MoveLink } from "./linked-bounds";
import { axisOf, byCodePoint, finite, motionSnapshot, moveScene, readFor, ROUNDING_OF_MOVES, startsAway, underfoot, UNRESOLVED_SUPPORT, WAY_NOT_CLEAR, within, type Body, type MoveAnswer, type MovePrefix, type OrderScene } from "./moves";
import type { RigidMove } from "./rigid-move";
import { slideRoundoff } from "./slide-contact";
import { sweepTurn, turnsAway } from "./turn-contact";

/** One placed part turning about an axis through a pivot, both given in the part's own frame. Angles count from its parked pose.
 * As with a slide, a turn that starts away from that pose reads clear only if the way there is clear too.
 * Positive angles turn counterclockwise when the axis points at the viewer. */
export interface TurnMove {
  partId: string; kind: "turn"; localAxis: Vec3;
  /** Left out, the part turns about its insertion point. One that is given but unreadable, even undefined, leaves the turn not proven. */
  localPivotMm?: Vec3; fromDeg: number; toDeg: number;
  /** A vertical turn may touch a named support that lies wholly at or below everything that passes over it, such as rails at two heights. */
  restsOn?: readonly string[];
}
/** The angle the part is proven free up to on one side, and a pose where it touches on the other. */
export interface TurnBracket {
  loDeg: number; hiDeg: number; widthDeg: number;
}
export interface TurnMoveAnswer extends Pick<MoveAnswer, "state" | "coverage" | "basis" | "unresolved"> {
  kind: "turn";
  contacts: (TurnBracket & { partId: string; obstacleId: string; atDeg: number; overlapMm: number })[];
  /** Null even when contacts exist if an earlier obstacle wasn't resolved. */
  firstContactDeg: TurnBracket | null;
  /** `travelDeg` is how far the part turns before the obstacle could matter. */
  unresolvedEvidence: { obstacleId: string; reason: string; travelDeg: number }[];
  /** Proof from the starting pose up to this much turning (exclusive unless `includesLimit`). */
  prefix: { travelDeg: number; includesLimit: boolean; limits: MovePrefix["limits"] };
  /** Only for a clear turn: a proven floor over every obstacle, and the smallest gap measured to an exact one. */
  minimumClearance: { lowerMm: number; upperMm: number | null; atDeg: number | null; obstacleId: string | null } | null;
}

/** Requests can come from code that isn't type-checked. The wrong pivot could read clear, so a bad one is never replaced. */
const pointOf = (point: unknown): Vec3 | null => {
  const [x, y, z, ...more] = Array.isArray(point) ? point as unknown[] : [];
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && !more.length ? [x, y, z] as Vec3 : null;
};

/** The line a part turns about, once it has been moved. */
export function turnLine(model: ModelState, part: PartInstance, turn: Pick<TurnMove, "localAxis" | "localPivotMm">, at: RigidMove | undefined): { axis: P3; pivot: P3 } | null {
  const localAxis = pointOf(turn.localAxis), pivotAt = "localPivotMm" in turn ? pointOf(turn.localPivotMm) : [0, 0, 0] as const;
  const saved = localAxis && axisOf(part, localAxis);
  if (!saved || !pivotAt) return null;
  const [x, y, z] = mountPoint(part.mount, pivotAt), xy = partToWorld(part, { x, y });
  const point = p3(xy.x, xy.y, z + partBaseMm(model, part));
  const axis = at ? at.vector(saved) : saved, pivot = at ? at.point(point) : point;
  return finite(axis) && finite(pivot) ? { axis, pivot } : null;
}

interface Ring { inner: number; outer: number; low: number; high: number }
/** The ring a solid draws about an upright axis, and its heights, which a turn about that axis never changes. The solid lies past
 * every plane tried, so `inner` is never too far out: its nearest point is a corner or the foot of a face, and both are tried. */
function ringOf(c: Convex, about: P3): Ring {
  const at = c.points.map(p => [p.x - about.x, p.y - about.y] as const);
  let inner = 0;
  for (const [x, y] of [...at, ...c.normals.map(n => [n.x, n.y] as const), ...c.normals.map(n => [-n.x, -n.y] as const)]) {
    const size = Math.hypot(x, y);
    if (size > 0) inner = Math.max(inner, Math.min(...at.map(([px, py]) => (px * x + py * y) / size)));
  }
  const { min, max } = aabbOfPoints(c.points);
  return { inner, outer: Math.max(...at.map(([x, y]) => Math.hypot(x, y))), low: min.z, high: max.z };
}

/** An enclosing shape can shorten the proven turn. It never proves a hit or a measured gap. */
export function checkTurnMove(model: ModelState, request: TurnMove, links: readonly MoveLink[], order?: OrderScene): TurnMoveAnswer {
  const result = motionSnapshot(model, request, "turn");
  if (result.spec === null) return {
    ...result.answer, kind: "turn", firstContactDeg: null, minimumClearance: null,
    unresolvedEvidence: [{ ...result.evidence, travelDeg: 0 }],
    prefix: { ...result.prefix, travelDeg: 0 },
  };
  const { spec } = result;
  const element = model.elements[spec.partId];
  const part = element?.kind === "part" ? element : undefined;
  const { moving, obstacleBodies, basis, coverage, note, context, standsOn, unresolvedSupports } = moveScene(model, spec, links, part, spec.restsOn, order);

  const pivotReads = !("localPivotMm" in spec) || pointOf(spec.localPivotMm) !== null;
  const line = part ? turnLine(model, part, spec, order?.moved.get(spec.partId)) : null;
  // The same solid can be placed from different insertion points, which gives a different path.
  basis.geometryKey = sha256HexOf(canonicalJson([basis.geometryKey, line?.pivot ?? null, line?.axis ?? null]));
  const path = standsOn && spec.kind === "turn" && line &&
    Number.isFinite(spec.fromDeg) && Number.isFinite(spec.toDeg) && Math.max(Math.abs(spec.fromDeg), Math.abs(spec.toDeg)) <= 360_000 ? line : null;

  const contacts: TurnMoveAnswer["contacts"] = [];
  const unresolvedEvidence: TurnMoveAnswer["unresolvedEvidence"] = [];
  const doubt = (obstacleId: string, reason: string, travelDeg = 0) => { unresolvedEvidence.push({ obstacleId, reason, travelDeg }); };
  for (const id of unresolvedSupports) doubt(id, UNRESOLVED_SUPPORT);
  const progress = (deg: number) => Math.abs(deg - spec.fromDeg);
  const startOf = (b: Pick<TurnBracket, "loDeg" | "hiDeg">) => Math.min(progress(b.loDeg), progress(b.hiDeg));
  if (moving.grade === "unknown" || !path) doubt(spec.partId, !standsOn ? "invalid-rests-on" : moving.grade === "unknown" ? moving.reason : pivotReads ? "invalid-turn-axis-or-angle" : "invalid-turn-pivot");

  // The part never leaves a sphere about its pivot. `awayMm` is each obstacle box's distance from that sphere, less rounding.
  const reach = (p: P3) => path ? Math.hypot(p.x - path.pivot.x, p.y - path.pivot.y, p.z - path.pivot.z) : Infinity;
  const reaches = moving.pieces.map(a => Math.max(...a.points.map(reach)));
  const radius = Math.max(0, ...reaches);
  const nearby: { id: string; exact: boolean; reason: string; piece: Convex; awayMm: number; offMm: number; maybeUnder: boolean }[] = [];
  // Use the mounted world axis. Even a slight tilt can lower a corner.
  // Null when only rounding in earlier moves tilts it. The height bound already counts what that can lower a corner by.
  const tilt = path ? Math.hypot(path.axis.x, path.axis.y) : Infinity;
  const upright = tilt === 0 ? true : tilt <= 2*(moving.tiltOff ?? 0) ? null : false;
  const slack = slideRoundoff(moving.pieces, 0);
  const isUnderfoot = underfoot(moving, 0, slack, 0);
  const either = (...said: readonly (boolean | null)[]) => said.includes(true) ? true : said.includes(null) ? null : false;
  let rings: Ring[] | undefined;
  const isPassedOver = (obstacle: Body): boolean | null => {
    if (!path || moving.grade === "unknown" || obstacle.topNotStated || obstacle.grade !== "exact" && obstacle.grade !== "outer" || !obstacle.pieces.length) return false;
    const over = rings ??= moving.pieces.map(a => ringOf(a, path.pivot));
    const offMm = (moving.offMm ?? 0) + (obstacle.offMm ?? 0), heightOffMm = (moving.heightOffMm ?? 0) + (obstacle.heightOffMm ?? 0);
    const said = obstacle.pieces.flatMap(b => {
      const under = ringOf(b, path.pivot);
      // Only the radial separation proof needs extra allowance for the pivot and projections.
      // Heights are unchanged by the turn, so use the same contact tolerance as underfoot.
      const heightSlack = Math.max(slack, slideRoundoff([b], 0));
      const apartMm = 1024 * Number.EPSILON * Math.max(1, radius, Math.abs(path.pivot.x), Math.abs(path.pivot.y), ...b.points.map(reach));
      return over.map(a => either(within(under.high - a.low, heightSlack, heightOffMm),
        within(a.outer - under.inner, -apartMm, offMm), within(under.outer - a.inner, -apartMm, offMm)));
    });
    return said.includes(false) ? false : said.includes(null) ? null : true;
  };
  for (const [id, stands] of obstacleBodies) {
    const obstacle = path ? readFor(stands, path.pivot.z + radius) : stands;
    const named = standsOn?.has(id), under = named && upright !== false && either(isUnderfoot(obstacle), isPassedOver(obstacle)), excused = upright === true && under === true;
    coverage.push({ id, grade: obstacle.grade, reason: note(id, obstacle.reason) +
      (excused ? "; stood-on-and-excused" : named ? "; named-as-stood-on-but-not-excused" : "") });
    if (excused) continue;
    if (obstacle.grade === "unknown") doubt(id, obstacle.reason);
    if (!path) continue;
    const { x, y, z } = path.pivot, offMm = (moving.offMm ?? 0) + (obstacle.offMm ?? 0);
    for (const piece of obstacle.pieces) {
      const { min, max } = aabbOfPoints(piece.points);
      const gap = Math.max(min.x - x, x - max.x, min.y - y, y - max.y, min.z - z, z - max.z);
      const rounding = 1024 * Number.EPSILON * Math.max(1, radius, reach(min), reach(max));
      nearby.push({ id, exact: moving.grade === "exact" && obstacle.grade === "exact", piece, offMm, maybeUnder: under !== false, awayMm: gap - radius - rounding - offMm,
        reason: obstacle.grade === "exact" ? "moving-body-is-outer" : obstacle.reason });
    }
  }
  // Nearest first, so a measured gap soon rules out everything farther away.
  nearby.sort((a, b) => a.awayMm - b.awayMm || byCodePoint(a.id, b.id));
  if (path && startsAway(spec.fromDeg, spec.toDeg)) {
    const { pivot: about, axis: along } = path, met = new Set<string>();
    for (const { id, piece, awayMm } of nearby) for (const [i, a] of moving.pieces.entries()) {
      if (met.has(id) || awayMm + radius - (reaches[i] ?? radius) > 0) continue;
      const way = sweepTurn(a, piece, about, along, spec.fromDeg, 0, 0);
      // What the part only touches where it's parked isn't in the way of leaving, if it then turns away from it.
      if (way.state === "clear" || way.state === "blocked" && way.atDeg === 0 && way.overlapMm === 0 &&
        turnsAway(a, piece, about, along, Math.sign(spec.fromDeg) * (way.hiDeg - way.loDeg))) continue;
      met.add(id);
      doubt(id, WAY_NOT_CLEAR);
    }
  }
  // `nearestMm` is the smallest gap found to any shape. One to an enclosing shape can end a search but is never reported as measured.
  let lowerMm = Infinity, nearestMm = Infinity;
  let best: { upperMm: number; atDeg: number; obstacleId: string } | undefined;
  for (const { id, exact, reason, piece, awayMm, offMm, maybeUnder } of nearby) {
    if (!path) break;
    for (const [i, a] of moving.pieces.entries()) {
      // Once the turn can't read clear, only obstacles it can reach matter.
      const withinMm = contacts.length || unresolvedEvidence.length ? 0 : exact ? best?.upperMm ?? Infinity : nearestMm;
      if (awayMm + radius - (reaches[i] ?? radius) > withinMm) continue;
      const result = sweepTurn(a, piece, path.pivot, path.axis, spec.fromDeg, spec.toDeg, withinMm, offMm);
      if (result.state === "clear") {
        lowerMm = Math.min(lowerMm, result.lowerMm);
        nearestMm = Math.min(nearestMm, result.upperMm);
        if (exact && result.upperMm < withinMm) best = { upperMm: result.upperMm, atDeg: result.atDeg, obstacleId: id };
      } else if (result.state === "not-proven") {
        doubt(id, result.reason, result.travelDeg);
      } else if (!exact) {
        doubt(id, reason, startOf(result));
      } else if (maybeUnder) {
        // Named, and only rounding in earlier moves keeps it from being excused.
        doubt(id, ROUNDING_OF_MOVES, startOf(result));
      } else {
        const { loDeg, hiDeg, atDeg, overlapMm } = result;
        contacts.push({ partId: spec.partId, obstacleId: id, atDeg, overlapMm, loDeg, hiDeg, widthDeg: hiDeg - loDeg });
      }
    }
  }

  contacts.sort((a, b) => progress(a.atDeg) - progress(b.atDeg) || byCodePoint(a.obstacleId, b.obstacleId));
  unresolvedEvidence.sort((a, b) => a.travelDeg - b.travelDeg || byCodePoint(a.obstacleId, b.obstacleId));
  const unresolved = [...new Set(unresolvedEvidence.map(e => e.obstacleId))].sort(byCodePoint);
  const first = contacts[0], unknownAt = unresolvedEvidence[0]?.travelDeg ?? Infinity;
  // Brackets of different pieces can overlap: take the shortest proven turn and the earliest pose that touches.
  const start = Math.min(...contacts.map(startOf));
  const travelDeg = path ? Math.min(start, unknownAt, progress(spec.toDeg)) : 0;
  const limitsOf = (kind: MovePrefix["limits"][number]["kind"], ids: string[]) => [...new Set(ids)].map(obstacleId => ({ kind, obstacleId }));
  const limits = [
    ...limitsOf("witness", contacts.filter(c => startOf(c) === travelDeg).map(c => c.obstacleId)),
    ...limitsOf("uncertainty", unresolvedEvidence.filter(e => e.travelDeg === travelDeg).map(e => e.obstacleId)),
  ];
  let firstContactDeg: TurnBracket | null = null;
  if (first && progress(first.atDeg) <= unknownAt) {
    const free = spec.fromDeg + (spec.toDeg < spec.fromDeg ? -start : start);
    const loDeg = Math.min(free, first.atDeg), hiDeg = Math.max(free, first.atDeg);
    firstContactDeg = { loDeg, hiDeg, widthDeg: hiDeg - loDeg };
  }
  const state = first ? "blocked" : unresolved.length ? "not-proven" : "clear";
  return {
    kind: "turn", state, contacts, firstContactDeg, unresolved, unresolvedEvidence,
    prefix: { travelDeg, includesLimit: limits.length === 0, limits }, coverage: [...coverage, ...context], basis,
    minimumClearance: state === "clear" && Number.isFinite(lowerMm)
      ? { lowerMm, upperMm: best?.upperMm ?? null, atDeg: best?.atDeg ?? null, obstacleId: best?.obstacleId ?? null } : null,
  };
}
