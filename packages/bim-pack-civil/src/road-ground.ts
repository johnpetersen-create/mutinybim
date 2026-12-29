// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, type ElementId, type ModelState, type Vec2, unitSystemOf } from "@permitzip/bim-kernel";
import { z } from "zod";
import { offsetPoint, roadStationAt, roadStations, type RoadPath, type RoadStation } from "./road-geometry";
import { pathOfStrip, roadStrips, stripProblem, stripSection } from "./road-strips";
import { gradingJunctionReads, stripCuts } from "./road-junction-solve";
import { civilStationText } from "./stationing";
import { decodeGradingRecord, GRADING_SURFACE_KIND, gradingSurfaceQuery, type TinFace } from "./surfaces";

/** A road against the ground: its cross-sections down to the ground on each side, and the cut and fill between them. */

type Units = "imperial" | "metric";

export const ROAD_GROUND_HEIGHTS = ["underside", "finish"] as const;

export interface RoadGroundAsk {
  readonly roadId: string;
  readonly groundId: string;
  /** Grade to the underside of the road's layers, or to its finished top. Default: underside. */
  readonly at?: (typeof ROAD_GROUND_HEIGHTS)[number] | undefined;
  /** Side slopes, run for a rise of 1. Absent: straight down at the road's edges. */
  readonly slopes?: { readonly cutRun: number; readonly fillRun: number; readonly maxDistanceMm: number } | undefined;
  /** Spacing of the sections. Default: 10 m, or 25 ft. */
  readonly everyMm?: number | undefined;
}

/** One point of the graded cross-section. Offsets are + to the left. */
interface Point { readonly offsetMm: number; readonly z: number }

/** Where one side ends: at the road's edge, or where its slope meets the ground. */
export interface GradedSide {
  readonly edge: Point;
  readonly mode: "cut" | "fill" | "level" | "none";
  readonly landing: Point | null;
  readonly why: "no_ground" | "no_landing" | null;
}

export interface GradedSection {
  readonly station: RoadStation;
  /** From the right to the left, slopes included. A step has two points at one offset. */
  readonly points: readonly Point[];
  readonly right: GradedSide;
  readonly left: GradedSide;
  /** Null when some of the section has no ground under it, or a slope doesn't land. */
  readonly areas: SectionAreas | null;
  /** Null off the ground surface. */
  readonly groundAtCentre: number | null;
}

/** mm², and mm³ about the centreline, + left. */
export interface SectionAreas { readonly cut: number; readonly fill: number; readonly cutMoment: number; readonly fillMoment: number }

export interface GradedRoad {
  readonly roadId: string;
  readonly name: string;
  readonly alignmentId: string;
  readonly road: RoadPath;
  readonly everyMm: number;
  readonly sections: readonly GradedSection[];
  /** A junction ends this road early: its mouth and corners aren't in these sections. */
  readonly endsAtJunction: boolean;
  /** Elements the answer was read from. */
  readonly reads: readonly ElementId[];
}

const MAX_SECTIONS = 4000;
/** Two pieces of ground this close along a section are one surface. */
const SEAM_MM = 2;
/** A step between two strips is drawn this wide, because a surface has one height at each point. */
export const STEP_MM = 10;

interface GroundPiece { readonly from: number; readonly to: number; readonly z0: number; readonly z1: number }

/** The ground along a section between two plan distances from the centreline, in order, with no overlap. */
function groundAlong(ground: NonNullable<ReturnType<typeof gradingSurfaceQuery>>, s: RoadStation, from: number, to: number): GroundPiece[] {
  const at = (d: number): Vec2 => ({ x: s.point.x + s.left.x * d, y: s.point.y + s.left.y * d });
  const out: GroundPiece[] = [];
  if (!(to - from > 1e-6)) return out;
  let reached = from;
  for (const p of [...(ground.profileAlong?.(at(from), at(to)) ?? [])].sort((a, b) => a.fromMm - b.fromMm || a.toMm - b.toMm)) {
    const a = from + p.fromMm, b = from + p.toMm;
    if (b <= reached + 1e-9 || b - a <= 1e-9) continue;
    const start = Math.max(a, reached);
    const z = (d: number): number => p.fromElevationMm + ((d - a) / (b - a)) * (p.toElevationMm - p.fromElevationMm);
    out.push({ from: start, to: b, z0: z(start), z1: z(b) });
    reached = b;
  }
  return out;
}

const covers = (pieces: readonly GroundPiece[], from: number, to: number): boolean => {
  let reached = from;
  for (const p of pieces) { if (p.from - reached > SEAM_MM) return false; reached = Math.max(reached, p.to); }
  return to - reached <= SEAM_MM;
};

/** Follow a slope out from the road's edge until it meets the ground. */
function landingOf(ground: NonNullable<ReturnType<typeof gradingSurfaceQuery>>, s: RoadStation, edge: Point, way: 1 | -1, slopes: RoadGroundAsk["slopes"]): GradedSide {
  if (!slopes) return { edge, mode: "none", landing: null, why: null };
  const start = edge.offsetMm * s.stretch;
  const at = offsetPoint(s, edge.offsetMm);
  const here = ground.elevationAt(at.x, at.y);
  if (here === null) return { edge, mode: "none", landing: null, why: "no_ground" };
  if (Math.abs(here - edge.z) < 0.5) return { edge, mode: "level", landing: edge, why: null };
  const cut = here > edge.z;
  const rise = cut ? 1 / slopes.cutRun : -1 / slopes.fillRun;
  const pieces = way === 1 ? groundAlong(ground, s, start, start + slopes.maxDistanceMm) : groundAlong(ground, s, start - slopes.maxDistanceMm, start).reverse();
  let reached = 0;
  for (const p of pieces) {
    const [d0, z0, d1, z1] = way === 1 ? [p.from - start, p.z0, p.to - start, p.z1] : [start - p.to, p.z1, start - p.from, p.z0];
    if (d0 - reached > SEAM_MM) return { edge, mode: cut ? "cut" : "fill", landing: null, why: "no_ground" };
    reached = d1;
    const g0 = z0 - (edge.z + rise * d0), g1 = z1 - (edge.z + rise * d1);
    if (cut ? g1 > 0 : g1 < 0) continue;
    const t = g0 === g1 ? 0 : Math.min(1, Math.max(0, g0 / (g0 - g1)));
    const d = d0 + (d1 - d0) * t;
    return { edge, mode: cut ? "cut" : "fill", landing: { offsetMm: (start + way * d) / s.stretch, z: edge.z + rise * d }, why: null };
  }
  return { edge, mode: cut ? "cut" : "fill", landing: null, why: slopes.maxDistanceMm - reached > SEAM_MM ? "no_ground" : "no_landing" };
}

/** Cut and fill between a graded section and the ground. Both are straight between their own points, so this is exact. */
export function sectionAreas(points: readonly { readonly d: number; readonly z: number }[], ground: readonly GroundPiece[]): SectionAreas {
  const sum = { cut: 0, fill: 0, cutMoment: 0, fillMoment: 0 };
  const add = (a: number, b: number, h0: number, h1: number): void => {
    if (b - a < 1e-9) return;
    const area = ((h0 + h1) / 2) * (b - a);
    const moment = ((b - a) / 6) * (h0 * a + 4 * ((h0 + h1) / 2) * ((a + b) / 2) + h1 * b);
    if (area > 0) { sum.cut += area; sum.cutMoment += moment; } else { sum.fill -= area; sum.fillMoment -= moment; }
  };
  for (const [i, q] of points.entries()) {
    const p = points[i - 1];
    if (!p || q.d - p.d < 1e-9) continue;
    const zAt = (d: number): number => p.z + ((d - p.d) / (q.d - p.d)) * (q.z - p.z);
    for (const g of ground) {
      const a = Math.max(p.d, g.from), b = Math.min(q.d, g.to);
      if (b - a < 1e-9) continue;
      const high = (d: number): number => g.z0 + ((d - g.from) / (g.to - g.from)) * (g.z1 - g.z0) - zAt(d);
      const h0 = high(a), h1 = high(b);
      if (h0 * h1 < 0) { const m = a + ((b - a) * h0) / (h0 - h1); add(a, m, h0, 0); add(m, b, 0, h1); } else add(a, b, h0, h1);
    }
  }
  return sum;
}

const listed = (names: readonly string[]): string => names.join(", ");

/** Volumes are worked on sections at most this far apart, so a slope that tapers to nothing isn't overstated. */
export const VOLUME_STEP_MM = 900;

export const roadStationSpacing = z.number().min(500).max(1_000_000);

/** The read, stored mesh and freshness check all need the same intermediate sections. */
export function gradeRoad(model: ModelState, ask: RoadGroundAsk): GradedRoad | { readonly refused: string } {
  const { elements } = model;
  const units: Units = unitSystemOf(model);
  const strips = roadStrips(elements, ask.roadId);
  const first = strips[0];
  if (!first) return { refused: `There's no road ${ask.roadId} in this model.` };
  const record = elements[asElementId(ask.groundId)];
  if (!isLiveElement(record) || String(record.kind) !== GRADING_SURFACE_KIND) return { refused: `There's no grading surface ${ask.groundId} in this model.` };
  const decoded = decodeGradingRecord(record);
  const ground = decoded.ok ? gradingSurfaceQuery(record) : null;
  if (!ground?.profileAlong) return { refused: decoded.ok ? `${decoded.surface.name} has no triangles to read.` : `${decoded.reason}.` };
  const undrawn = strips.flatMap((s) => { const why = stripProblem(elements, s, units); return why ? [`${s.name} isn't drawn: ${why}`] : []; });
  if (undrawn[0]) return { refused: `${undrawn[0]}.` };
  if (strips.some((s) => s.alignmentId !== first.alignmentId || s.fromStationMm !== first.fromStationMm || s.toStationMm !== first.toStationMm)) return { refused: `Give all of ${first.roadName}'s strips the same centreline and stations first.` };
  const toUnderside = ask.at !== "finish";
  const bare = toUnderside ? strips.filter((s) => s.depthMm === undefined) : [];
  if (bare.length > 0) return { refused: `Give ${listed(bare.map((s) => s.name))} a depth, or grade to the finished top.` };
  const whole = pathOfStrip(elements, first);
  if (!whole || "problem" in whole) return { refused: `${first.roadName}'s centreline can't be read.` };
  // A junction takes a side road's lanes over the last stretch. The through road's ground is there, so it isn't counted again.
  let fromMm = whole.fromMm, toMm = whole.toMm;
  for (const cut of strips.filter((s) => s.innerMm === 0).flatMap((s) => stripCuts(elements, s))) {
    if (cut.toMm >= whole.toMm - 1) toMm = Math.min(toMm, cut.fromMm);
    if (cut.fromMm <= whole.fromMm + 1) fromMm = Math.max(fromMm, cut.toMm);
  }
  const endsAtJunction = fromMm > whole.fromMm || toMm < whole.toMm;
  const road = endsAtJunction ? pathOfStrip(elements, { alignmentId: first.alignmentId, fromStationMm: fromMm, toStationMm: toMm }) : whole;
  if (!road || "problem" in road) return { refused: `${first.roadName} has nothing left to grade outside its junctions.` };

  // Right to left, each strip's two edges at the height the ground is graded to.
  const across = strips.map((s) => {
    const c = stripSection(s), down = toUnderside ? (s.depthMm ?? 0) : 0;
    const [a, b] = [{ offsetMm: c.innerOffsetMm, z: c.innerRiseMm - down }, { offsetMm: c.outerOffsetMm, z: c.outerRiseMm - down }].sort((p, q) => p.offsetMm - q.offsetMm);
    return { name: s.name, a: a as Point, b: b as Point };
  }).sort((p, q) => p.a.offsetMm - q.a.offsetMm);
  const shape: Point[] = [];
  for (const [i, s] of across.entries()) {
    const before = across[i - 1];
    if (before && Math.abs(s.a.offsetMm - before.b.offsetMm) > 1) return { refused: `${before.name} and ${s.name} don't meet. Close the gap or overlap first.` };
    const last = shape.at(-1);
    if (!last || Math.abs(last.z - s.a.z) > 0.5) shape.push(last ? { ...s.a, offsetMm: last.offsetMm } : s.a);
    shape.push(s.b);
  }
  const rightEdge = shape[0], leftEdge = shape.at(-1);
  if (!rightEdge || !leftEdge) return { refused: `${first.roadName} has no strips.` };

  const everyMm = ask.everyMm ?? (units === "metric" ? 10_000 : 7620);
  if (!roadStationSpacing.safeParse(everyMm).success) return { refused: "Space road sections between 500 and 1,000,000 mm apart." };
  const own = roadStations(road);
  const length = road.toMm - road.fromMm;
  // Past 3 km the close sections spread out, to keep the work bounded.
  const step = everyMm / Math.max(1, Math.ceil(everyMm / Math.max(VOLUME_STEP_MM, length / (MAX_SECTIONS * 0.75))));
  const count = Math.floor(length / step);
  if (!own || own.length + count > MAX_SECTIONS) return { refused: `That is more than ${MAX_SECTIONS} sections. Space them further apart.` };
  const at = new Map(own.map((s) => [s.stationMm, s]));
  const taken = own.map((s) => s.stationMm);
  for (let k = Math.ceil(road.fromMm / step), next = 0; k * step < road.toMm; k++) {
    const mm = k * step;
    while (next < taken.length && (taken[next] ?? 0) < mm - 1) next++;
    if (Math.abs((taken[next] ?? Infinity) - mm) < 1) continue;
    const s = roadStationAt(road, mm);
    if (s) at.set(mm, s);
  }
  const sections = [...at.values()].sort((a, b) => a.stationMm - b.stationMm).map((s): GradedSection => {
    const raise = (p: Point): Point => ({ offsetMm: p.offsetMm, z: s.z + p.z });
    const right = landingOf(ground, s, raise(rightEdge), -1, ask.slopes), left = landingOf(ground, s, raise(leftEdge), 1, ask.slopes);
    const points = [...(right.landing && right.mode !== "level" ? [right.landing] : []), ...shape.map(raise), ...(left.landing && left.mode !== "level" ? [left.landing] : [])];
    const flat = points.map((p) => ({ d: p.offsetMm * s.stretch, z: p.z }));
    const from = flat[0]?.d ?? 0, to = flat.at(-1)?.d ?? 0;
    const pieces = groundAlong(ground, s, from, to);
    const whole = right.why === null && left.why === null && covers(pieces, from, to);
    return { station: s, points, right, left, areas: whole ? sectionAreas(flat, pieces) : null, groundAtCentre: ground.elevationAt(s.point.x, s.point.y) };
  });
  const level = road.path.levelId;
  return {
    roadId: ask.roadId, name: first.roadName, alignmentId: first.alignmentId, road, everyMm, sections, endsAtJunction,
    reads: [...new Set([asElementId(first.alignmentId), ...(level ? [level] : []), ...strips.map((s) => asElementId(s.id)), asElementId(ask.groundId), ...gradingJunctionReads(elements, ask.roadId)])],
  };
}

export interface CutFillVolume { readonly cutM3: number; readonly fillM3: number }

/**
 * Average end area between each pair of sections. On a curve each section is weighed by how far it is from the
 * centreline, so the inside of the curve counts for less (Pappus). Pairs with an unread section are left out.
 */
export function cutFillAlong(graded: GradedRoad): CutFillVolume {
  let cut = 0, fill = 0;
  const { sections, road } = graded;
  for (const [i, b] of sections.entries()) {
    const a = sections[i - 1];
    if (!a?.areas || !b.areas) continue;
    const length = b.station.stationMm - a.station.stationMm, middle = (a.station.stationMm + b.station.stationMm) / 2;
    const k = road.pieces.find((p) => middle >= p.startMm && middle <= p.startMm + p.lengthMm)?.curvature ?? 0;
    cut += (length * (a.areas.cut - k * a.areas.cutMoment + b.areas.cut - k * b.areas.cutMoment)) / 2;
    fill += (length * (a.areas.fill - k * a.areas.fillMoment + b.areas.fill - k * b.areas.fillMoment)) / 2;
  }
  return { cutM3: cut / 1e9, fillM3: fill / 1e9 };
}

/** The graded shape as triangles, model mm. Every section has the same points across, so the faces are strips between them. */
export function gradedMesh(graded: GradedRoad, units: Units): { readonly points: readonly { readonly x: number; readonly y: number; readonly z: number }[]; readonly faces: readonly TinFace[] } | { readonly refused: string } {
  const at = (s: GradedSection): string => civilStationText(s.station.stationMm, units);
  for (const s of graded.sections) {
    for (const [side, name] of [[s.right, "right"], [s.left, "left"]] as const) {
      if (side.why === "no_ground") return { refused: `At ${at(s)} the ground surface doesn't reach the ${name} slope.` };
      if (side.why === "no_landing") return { refused: `At ${at(s)} the ${name} slope doesn't meet the ground in the distance given. Give it more room, or a steeper slope.` };
    }
    if (!s.areas) return { refused: `At ${at(s)} the ground surface doesn't reach across the section.` };
  }
  const rings = graded.sections.map((s) => {
    const inner = s.points.slice(s.right.mode === "cut" || s.right.mode === "fill" ? 1 : 0, s.left.mode === "cut" || s.left.mode === "fill" ? -1 : undefined);
    const ring = [s.right.landing ?? s.right.edge, ...inner.map((p, i) => ({ ...p, offsetMm: p.offsetMm + (inner[i + 1]?.offsetMm === p.offsetMm ? -STEP_MM / 2 : inner[i - 1]?.offsetMm === p.offsetMm ? STEP_MM / 2 : 0) })), s.left.landing ?? s.left.edge];
    return ring.map((p) => ({ ...offsetPoint(s.station, p.offsetMm), z: p.z }));
  });
  const points: { x: number; y: number; z: number }[] = [];
  const index = rings.map((ring) => ring.map((p) => {
    // A slope that starts on the ground has no width, so its two ends are one point.
    const last = points.at(-1);
    if (last && ring[0] !== p && Math.hypot(last.x - p.x, last.y - p.y) < 1) return points.length - 1;
    return points.push(p) - 1;
  }));
  const faces: TinFace[] = [];
  for (const [i, b] of index.entries()) {
    const a = index[i - 1];
    if (!a) continue;
    for (let j = 0; j + 1 < b.length; j++) {
      const [a0, a1, b0, b1] = [a[j], a[j + 1], b[j], b[j + 1]] as [number, number, number, number];
      for (const [p, q, r] of [[a0, b0, b1], [a0, b1, a1]] as const) {
        const P = points[p], Q = points[q], R = points[r];
        if (!P || !Q || !R || p === q || q === r || p === r) continue;
        const twice = (Q.x - P.x) * (R.y - P.y) - (Q.y - P.y) * (R.x - P.x);
        if (twice < -1) { const s = graded.sections[i]; return { refused: `The slopes fold over each other near ${s ? at(s) : "the curve"}, inside the curve. Use a steeper slope or a wider curve.` }; }
        if (twice > 1) faces.push({ a: p, b: q, c: r });
      }
    }
  }
  return { points, faces };
}
