// SPDX-License-Identifier: Apache-2.0
import { convexIntersectionArea, pathPieces, profileElevationAt, type ConvexLoft, type PathPiece, type PathPlacement, type Vec2 } from "@permitzip/bim-kernel";

/**
 * A strip of road swept along a stationed centreline: its plan edges, heights, exact plan area and closed body.
 * Offsets are signed, + left of travel. Pure functions of plain data in mm.
 */

/** Neighbouring centreline pieces may turn this much at their joint (a spiral imported as chords). A sharper corner needs a curve. */
export const ROAD_JOINT_MAX_DEG = 5;
/** An arc is drawn by chords that stay this close to the centreline. */
const CHORD_TOLERANCE_MM = 5;
const MAX_CHORD_RAD = (5 * Math.PI) / 180;
const MAX_STATIONS = 20_000;
export const ROAD_TOLERANCE_MM = 1e-6;

/** Where one strip lies across the road. Rises are above the centreline's own height at the same station. */
export interface StripSection {
  readonly innerOffsetMm: number;
  readonly outerOffsetMm: number;
  readonly innerRiseMm: number;
  readonly outerRiseMm: number;
}

/** One cross-section of the centreline: where it is, which way is left, and how far a joint stretches an offset. */
export interface RoadStation {
  readonly stationMm: number;
  readonly point: Vec2;
  /** Unit vector to the left of travel. */
  readonly left: Vec2;
  readonly stretch: number;
  /** Model height of the centreline. */
  readonly z: number;
}

interface CutPiece {
  readonly startMm: number;
  readonly lengthMm: number;
  /** 1 / radius, + turning left. */
  readonly curvature: number;
  readonly piece: PathPiece;
  /** Distance into `piece` where the cut starts. */
  readonly fromMm: number;
}

export interface RoadPath {
  readonly fromMm: number;
  readonly toMm: number;
  readonly pieces: readonly CutPiece[];
  /** Turn at the joint before each piece, radians, + left. The first is 0. */
  readonly turns: readonly number[];
  readonly path: PathPlacement;
  readonly levelMm: number;
}

const wrap = (rad: number): number => Math.atan2(Math.sin(rad), Math.cos(rad));

export function pathHeadingAt(piece: PathPiece, s: number): number {
  if (piece.kind === "line") return Math.atan2(piece.to.y - piece.from.y, piece.to.x - piece.from.x);
  const dir = Math.sign(piece.sweep);
  return piece.startAngle + (dir * s) / piece.radiusMm + (dir * Math.PI) / 2;
}

function pointAt(piece: PathPiece, s: number): Vec2 {
  if (piece.kind === "line") {
    const t = piece.lengthMm === 0 ? 0 : s / piece.lengthMm;
    return { x: piece.from.x + (piece.to.x - piece.from.x) * t, y: piece.from.y + (piece.to.y - piece.from.y) * t };
  }
  const a = piece.startAngle + (Math.sign(piece.sweep) * s) / piece.radiusMm;
  return { x: piece.center.x + piece.radiusMm * Math.cos(a), y: piece.center.y + piece.radiusMm * Math.sin(a) };
}

/** Why a centreline can't carry a road, with the station it is about. */
export interface RoadPathProblem {
  readonly problem: "no_length" | "off_alignment" | "sharp_corner";
  readonly stationMm: number;
  /** The corner's turn, degrees. 0 for the others. */
  readonly turnDeg: number;
}

/** The part of a centreline a road covers, by station. Absent ends are the centreline's own. */
export function roadPath(path: PathPlacement, levelMm: number, range: { readonly fromMm?: number; readonly toMm?: number } = {}): RoadPath | RoadPathProblem {
  const all = pathPieces(path).filter((p) => p.lengthMm > ROAD_TOLERANCE_MM);
  const first = path.startStationMm ?? 0;
  const last = first + all.reduce((sum, p) => sum + p.lengthMm, 0);
  const fromMm = range.fromMm ?? first, toMm = range.toMm ?? last;
  if (fromMm < first - 0.5 || fromMm > last + 0.5) return { problem: "off_alignment", stationMm: fromMm, turnDeg: 0 };
  if (toMm > last + 0.5 || toMm < first - 0.5) return { problem: "off_alignment", stationMm: toMm, turnDeg: 0 };
  if (!(toMm - fromMm > 1)) return { problem: "no_length", stationMm: fromMm, turnDeg: 0 };
  const pieces: CutPiece[] = [];
  const turns: number[] = [];
  let at = first;
  let before: { readonly piece: PathPiece } | null = null;
  for (const piece of all) {
    const start = Math.max(fromMm, at), end = Math.min(toMm, at + piece.lengthMm);
    if (end - start > ROAD_TOLERANCE_MM) {
      const turn = before ? wrap(pathHeadingAt(piece, 0) - pathHeadingAt(before.piece, before.piece.lengthMm)) : 0;
      if (Math.abs(turn) > (ROAD_JOINT_MAX_DEG * Math.PI) / 180) return { problem: "sharp_corner", stationMm: at, turnDeg: (turn * 180) / Math.PI };
      turns.push(turn);
      pieces.push({ startMm: start, lengthMm: end - start, curvature: piece.kind === "arc" ? Math.sign(piece.sweep) / piece.radiusMm : 0, piece, fromMm: start - at });
      before = { piece };
    }
    at += piece.lengthMm;
  }
  return pieces.length > 0 ? { fromMm, toMm, pieces, turns, path, levelMm } : { problem: "no_length", stationMm: fromMm, turnDeg: 0 };
}

/** The length of the line at one offset along each piece: shorter inside a curve, longer outside, and cut or stretched where a joint turns. */
function offsetLengths(road: RoadPath, offsetMm: number): number[] {
  return road.pieces.map((p, i) => {
    const joints = Math.tan((road.turns[i] ?? 0) / 2) + Math.tan((road.turns[i + 1] ?? 0) / 2);
    return p.lengthMm * (1 - p.curvature * offsetMm) - offsetMm * joints;
  });
}

/** The length of the line at one offset from the centreline, in plan. Exact on lines and arcs. */
export function offsetLengthMm(road: RoadPath, offsetMm: number): number {
  return offsetLengths(road, offsetMm).reduce((sum, l) => sum + l, 0);
}

/** The station of the first curve too tight for a line at this offset, or null. */
export function foldStation(road: RoadPath, offsetMm: number): number | null {
  const at = offsetLengths(road, offsetMm).findIndex((l) => l <= ROAD_TOLERANCE_MM);
  return at < 0 ? null : (road.pieces[at]?.startMm ?? null);
}

/** Plan area of a strip, mm². The length at an offset is linear in it, so width times the length at the strip's middle is exact. */
export function stripAreaMm2(road: RoadPath, section: Pick<StripSection, "innerOffsetMm" | "outerOffsetMm">): number {
  return Math.abs(section.outerOffsetMm - section.innerOffsetMm) * offsetLengthMm(road, (section.innerOffsetMm + section.outerOffsetMm) / 2);
}

function frame(road: RoadPath, index: number, stationMm: number): RoadStation {
  const p = road.pieces[index];
  if (!p) throw new RangeError("That station isn't on the road.");
  const s = stationMm - p.startMm;
  const atStart = s < ROAD_TOLERANCE_MM && index > 0, atEnd = p.lengthMm - s < ROAD_TOLERANCE_MM && index + 1 < road.pieces.length;
  const turn = atStart ? (road.turns[index] ?? 0) : atEnd ? (road.turns[index + 1] ?? 0) : 0;
  const heading = pathHeadingAt(p.piece, p.fromMm + s) + (atStart ? -turn / 2 : turn / 2);
  return {
    stationMm, point: pointAt(p.piece, p.fromMm + s), left: { x: -Math.sin(heading), y: Math.cos(heading) },
    stretch: 1 / Math.cos(turn / 2), z: road.levelMm + profileElevationAt(road.path, stationMm),
  };
}

/** The centreline's section at a station, or null off the road. */
export function roadStationAt(road: RoadPath, stationMm: number): RoadStation | null {
  if (stationMm < road.fromMm - 0.5 || stationMm > road.toMm + 0.5) return null;
  const s = Math.min(Math.max(stationMm, road.fromMm), road.toMm);
  const found = road.pieces.findIndex((p) => s <= p.startMm + p.lengthMm + ROAD_TOLERANCE_MM);
  return frame(road, found < 0 ? road.pieces.length - 1 : found, s);
}

/** Every section the body is drawn through: the ends, each joint, each point of the profile, and enough on a curve. Null: too many. */
export function roadStations(road: RoadPath): readonly RoadStation[] | null {
  const out: RoadStation[] = [];
  const profile = (road.path.profile ?? []).map((p) => p.stationMm);
  for (const [i, p] of road.pieces.entries()) {
    const step = p.curvature === 0 ? p.lengthMm : Math.min(MAX_CHORD_RAD, 2 * Math.acos(Math.max(0, 1 - CHORD_TOLERANCE_MM * Math.abs(p.curvature)))) / Math.abs(p.curvature);
    const count = Math.max(1, Math.ceil(p.lengthMm / step));
    if (out.length + count > MAX_STATIONS) return null;
    const end = p.startMm + p.lengthMm;
    const at = [...Array.from({ length: count + 1 }, (_, k) => p.startMm + (p.lengthMm * k) / count), ...profile.filter((s) => s > p.startMm + 0.5 && s < end - 0.5)].sort((a, b) => a - b);
    for (const s of at) {
      const last = out.at(-1);
      if (!last || s - last.stationMm > 0.01) out.push(frame(road, i, s));
    }
  }
  return out;
}

export function offsetPoint(station: RoadStation, offsetMm: number): Vec2 {
  const d = offsetMm * station.stretch;
  return { x: station.point.x + station.left.x * d, y: station.point.y + station.left.y * d };
}

/** The strip's plan outline: along its inner edge and back along its outer edge. */
export function stripOutline(stations: readonly RoadStation[], section: Pick<StripSection, "innerOffsetMm" | "outerOffsetMm">): Vec2[] {
  return [...stations.map((s) => offsetPoint(s, section.innerOffsetMm)), ...stations.map((s) => offsetPoint(s, section.outerOffsetMm)).reverse()];
}

export interface StripBody {
  readonly positionsMm: number[];
  readonly indices: number[];
  readonly convex: ConvexLoft[];
}

/** A strip's closed body, `depthMm` thick measured straight down. Null when it folds over itself. */
export function stripBody(road: RoadPath, section: StripSection, depthMm: number): StripBody | null {
  if (!(depthMm > 0) || foldStation(road, section.innerOffsetMm) !== null || foldStation(road, section.outerOffsetMm) !== null) return null;
  const stations = roadStations(road);
  if (!stations || stations.length < 2) return null;
  // Each ring runs the same way seen from the start, so the faces point out on both sides of the road.
  const ends = [{ offset: section.innerOffsetMm, rise: section.innerRiseMm }, { offset: section.outerOffsetMm, rise: section.outerRiseMm }].sort((a, b) => a.offset - b.offset);
  const rings = stations.map((s) => {
    const [right, left] = ends.map((e) => ({ ...offsetPoint(s, e.offset), z: s.z + e.rise }));
    if (!right || !left) throw new RangeError("A strip has two edges.");
    return [right, left, { ...left, z: left.z - depthMm }, { ...right, z: right.z - depthMm }];
  });
  const indices: number[] = [];
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < 4; k++) {
      const a = i * 4 + k, b = i * 4 + ((k + 1) % 4);
      // The underside is split along the same line as the top. Otherwise a strip that climbs round a curve has more or less than its depth between them.
      if (k === 2) indices.push(a, a + 4, b + 4, a, b + 4, b);
      else indices.push(a, a + 4, b, b, a + 4, b + 4);
    }
  }
  const end = (rings.length - 1) * 4;
  indices.push(0, 1, 2, 0, 2, 3, end, end + 2, end + 1, end, end + 3, end + 2);
  return {
    positionsMm: rings.flatMap((ring) => ring.flatMap((p) => [p.x, p.y, p.z])), indices,
    convex: rings.slice(1).map((r1, i) => ({ r0: rings[i] ?? r1, r1 })),
  };
}

/** Several bodies as one. */
export function mergeBodies(bodies: readonly StripBody[]): StripBody {
  let base = 0;
  const indices = bodies.flatMap((b) => { const from = base; base += b.positionsMm.length / 3; return b.indices.map((i) => i + from); });
  return { positionsMm: bodies.flatMap((b) => b.positionsMm), indices, convex: bodies.flatMap((b) => b.convex) };
}

/** The first station where the road between two offsets runs over itself in plan, or null. */
export function selfCrossing(road: RoadPath, rightMm: number, leftMm: number): number | null {
  const stations = roadStations(road);
  if (!stations) return null;
  // Compare the footprints between stations. Parallel returns can overlap
  // through their ends without either longitudinal edge crossing another.
  const byX = [];
  for (let i = 0; i + 1 < stations.length; i++) {
    const s = stations[i], t = stations[i + 1];
    if (!s || !t) continue;
    const ring = stripOutline([s, t], { innerOffsetMm: rightMm, outerOffsetMm: leftMm });
    const xs = ring.map((p) => p.x), ys = ring.map((p) => p.y);
    byX.push({ i, ring, lo: Math.min(...xs), hi: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) });
  }
  byX.sort((p, q) => p.lo - q.lo);
  let found: number | null = null;
  for (const [n, e] of byX.entries()) {
    for (let m = n + 1; m < byX.length; m++) {
      const f = byX[m];
      if (!f || f.lo >= e.hi) break;
      if (Math.abs(f.i - e.i) <= 1 || f.bottom >= e.top || f.top <= e.bottom) continue;
      const area = convexIntersectionArea(e.ring, f.ring);
      if (area <= 0) continue;
      // Interpolating a rotated shared edge can leave a sliver. Convert the road's
      // linear tolerance to area over the possible contact span, not the whole road.
      const span = Math.hypot(Math.min(e.hi, f.hi) - f.lo, Math.min(e.top, f.top) - Math.max(e.bottom, f.bottom));
      if (area > ROAD_TOLERANCE_MM * span) {
        const at = stations[Math.max(e.i, f.i)]?.stationMm ?? null;
        if (at !== null && (found === null || at < found)) found = at;
      }
    }
  }
  return found;
}
