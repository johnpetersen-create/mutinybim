// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { asElementId, isLiveElement, lengthText, recordSlots, recordsOfKinds, triangulateProfileLoops, type BimElement, type ElementId, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { offsetPoint, pathHeadingAt, roadPath, roadStationAt, roadStations, type RoadPath, type StripSection } from "./road-geometry";
import { alignmentPath, pathOfStrip, roadPathWords, roadStrips, ROAD_STRIP_USES, type RoadStrip, type RoadStripUse } from "./road-strips";
import { civilStationText } from "./stationing";

/**
 * Where a side road ends on a through road. The junction names the two roads and a radius for each corner; everything else is
 * worked out from the roads as they are now. The through road's own lanes run on untouched. Its curb and sidewalk open for the
 * side road, the side road stops at its mouth, and the mouth's paving and the corner strips fill exactly what is between.
 */

export const ROAD_JUNCTION_KIND = "civil.road_junction";
export const ROAD_CORNER_KIND = "civil.road_corner_strip";

/** Strips that belong to the part vehicles use. Everything from the first other strip outward turns the corner. */
const CARRIAGEWAY: ReadonlySet<RoadStripUse> = new Set(["lane", "shoulder", "parking", "cycle_lane", "median"]);
/** Roads meeting flatter than this put the corner far from the junction. Not a road standard. */
export const JUNCTION_MIN_ANGLE_DEG = 15;
/** A side road's centreline may stop this far past the through road's, from rounding. */
const END_TOLERANCE_MM = 10;

const id = z.string().trim().min(1).max(120);
const mm = z.number().finite();
const values = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional();
const storedJunction = z.looseObject({
  kind: z.literal(ROAD_JUNCTION_KIND), id: z.string(), name: id, levelId: id, throughRoadId: id, sideRoadId: id,
  sideEnd: z.enum(["start", "end"]),
  /** Radius of the through road's lane edge as it turns into the side road, on each side looking from the side road to the through road. */
  leftRadiusMm: mm.positive().max(1_000_000), rightRadiusMm: mm.positive().max(1_000_000),
  depthMm: mm.min(1).max(10_000).optional(), values,
});
export type RoadJunction = z.output<typeof storedJunction>;
const storedCorner = z.looseObject({
  kind: z.literal(ROAD_CORNER_KIND), id: z.string(), name: id, levelId: id, junctionId: id, corner: z.enum(["left", "right"]), use: z.enum(ROAD_STRIP_USES),
  /** From the lane edge outward, and heights above that edge. */
  innerMm: mm.min(0).max(200_000), widthMm: mm.min(10).max(50_000), innerRiseMm: mm.min(-20_000).max(20_000), riseMm: mm.min(-20_000).max(20_000),
  depthMm: mm.min(1).max(10_000).optional(), values,
});
export type RoadCornerStrip = z.output<typeof storedCorner>;
export type JunctionCorner = RoadCornerStrip["corner"];

export function readRoadJunction(record: object | undefined): RoadJunction | null {
  const read = storedJunction.safeParse(record);
  return read.success ? read.data : null;
}
export function readRoadCorner(record: object | undefined): RoadCornerStrip | null {
  const read = storedCorner.safeParse(record);
  return read.success ? read.data : null;
}

/** The two roads and the corner radii: what a junction is worked out from. */
export type JunctionInput = Pick<RoadJunction, "throughRoadId" | "sideRoadId" | "sideEnd" | "leftRadiusMm" | "rightRadiusMm">;

interface Point3 extends Vec2 { readonly z: number }
export interface SolvedCorner {
  readonly radiusMm: number;
  /** The lane edge round the corner, from the through road to the side road. */
  readonly path: RoadPath;
  /** Which side of that line is away from the lanes: +1 left, -1 right. */
  readonly out: 1 | -1;
  readonly throughStationMm: number;
  readonly sideStationMm: number;
}
/** Strips outside the lanes, in the corner's own offsets. */
export interface OuterStrip { readonly strip: RoadStrip; readonly innerMm: number; readonly innerRiseMm: number }
export interface SolvedJunction {
  readonly at: Vec2;
  readonly throughStationMm: number;
  readonly throughSide: "left" | "right";
  readonly opening: { readonly fromMm: number; readonly toMm: number };
  /** The side road's station where its lanes stop. */
  readonly mouthStationMm: number;
  /** Between the two centrelines, 90 when square. */
  readonly angleDeg: number;
  readonly corners: Readonly<Record<JunctionCorner, SolvedCorner>>;
  readonly outer: readonly OuterStrip[];
  readonly mouth: { readonly outline: readonly Point3[]; readonly triangles: readonly number[]; readonly areaMm2: number };
  /** Station ranges each strip gives up to the junction, by strip id. */
  readonly cuts: ReadonlyMap<string, { readonly fromMm: number; readonly toMm: number }>;
  /** Slope from the through road's lane edge up (+) or down (-) to the side road's mouth, %, along the side road's centreline. */
  readonly mouthGradePct: number;
}

type Elements = Readonly<Record<string, BimElement>>;
const add = (p: Vec2, d: Vec2, by: number): Vec2 => ({ x: p.x + d.x * by, y: p.y + d.y * by });
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
/** Where p + t·d meets q + u·e. The two aren't parallel. */
const meet = (p: Vec2, d: Vec2, q: Vec2, e: Vec2): Vec2 => add(p, d, cross({ x: q.x - p.x, y: q.y - p.y }, e) / cross(d, e));

interface ReadRoad { readonly name: string; readonly strips: readonly RoadStrip[]; readonly path: RoadPath }

function readRoad(elements: Elements, roadId: string, units: UnitSystem): ReadRoad | { readonly refused: string } {
  const strips = roadStrips(elements, roadId);
  const first = strips[0];
  if (!first) return { refused: `there's no road ${roadId}` };
  if (strips.some((s) => s.alignmentId !== first.alignmentId || s.fromStationMm !== first.fromStationMm || s.toStationMm !== first.toStationMm)) return { refused: `the strips of ${first.roadName} don't all follow the same stations` };
  const path = pathOfStrip(elements, first);
  if (!path || "problem" in path) return { refused: `${first.roadName} can't be drawn: ${roadPathWords(path, first.alignmentId, units)}` };
  return { name: first.roadName, strips, path };
}

/** One side of a road split at the edge of its lanes. */
function split(road: ReadRoad, side: "left" | "right"): { readonly lanes: readonly RoadStrip[]; readonly outer: readonly OuterStrip[]; readonly edgeMm: number; readonly edgeRiseMm: number } {
  const all = road.strips.filter((s) => s.side === side).sort((a, b) => a.innerMm - b.innerMm);
  const at = all.findIndex((s) => !CARRIAGEWAY.has(s.use));
  const lanes = at < 0 ? all : all.slice(0, at), last = lanes.at(-1);
  const edgeMm = last ? last.innerMm + last.widthMm : 0, edgeRiseMm = last ? last.innerRiseMm + last.riseMm : 0;
  return { lanes, edgeMm, edgeRiseMm, outer: (at < 0 ? [] : all.slice(at)).map((strip) => ({ strip, innerMm: strip.innerMm - edgeMm, innerRiseMm: strip.innerRiseMm - edgeRiseMm })) };
}

const stripWords = (o: OuterStrip | undefined, units: UnitSystem): string => (o ? `${o.strip.use.replace("_", " ")} ${lengthText(o.strip.widthMm, units)} wide` : "nothing");
/** The first strip two edges don't share, in words, or null when they match. */
function mismatch(a: readonly OuterStrip[], b: readonly OuterStrip[], units: UnitSystem): string | null {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const p = a[i], q = b[i];
    if (!p || !q || p.strip.use !== q.strip.use || Math.abs(p.strip.widthMm - q.strip.widthMm) > 1 || Math.abs(p.innerMm - q.innerMm) > 1) return `${stripWords(p, units)} against ${stripWords(q, units)}`;
    if (Math.abs(p.innerRiseMm - q.innerRiseMm) > 1 || Math.abs(p.strip.riseMm - q.strip.riseMm) > 1) return `${stripWords(p, units)}, at a different height or fall`;
  }
  return null;
}

/** Everything about a junction that its roads decide, or why it can't be worked out, in words that finish "because …". */
export function solveJunction(elements: Elements, input: JunctionInput, units: UnitSystem): SolvedJunction | { readonly refused: string } {
  if (input.throughRoadId === input.sideRoadId) return { refused: "a road can't end on itself" };
  const through = readRoad(elements, input.throughRoadId, units);
  if ("refused" in through) return through;
  const side = readRoad(elements, input.sideRoadId, units);
  if ("refused" in side) return side;
  const atEnd = input.sideEnd === "end";
  const endMm = atEnd ? side.path.toMm : side.path.fromMm;
  const sidePiece = atEnd ? side.path.pieces.at(-1) : side.path.pieces[0];
  const end = roadStationAt(side.path, endMm);
  if (!sidePiece || !end) return { refused: `${side.name} has no length` };
  if (sidePiece.curvature !== 0) return { refused: `${side.name} ends on a curve. Only a straight end is supported` };
  const heading = pathHeadingAt(sidePiece.piece, 0) + (atEnd ? 0 : Math.PI);
  /** Along the side road toward the through road, and its left. */
  const u: Vec2 = { x: Math.cos(heading), y: Math.sin(heading) }, uLeft: Vec2 = { x: -u.y, y: u.x };

  let found: { readonly at: Vec2; readonly stationMm: number; readonly t: Vec2; readonly fromMm: number; readonly toMm: number; readonly past: number } | null = null;
  for (const p of through.path.pieces) {
    if (p.curvature !== 0) continue;
    if (p.piece.kind !== "line") continue;
    const from = add(p.piece.from, { x: Math.cos(pathHeadingAt(p.piece, 0)), y: Math.sin(pathHeadingAt(p.piece, 0)) }, p.fromMm);
    const h = pathHeadingAt(p.piece, 0), t = { x: Math.cos(h), y: Math.sin(h) };
    if (Math.abs(cross(u, t)) < 1e-9) continue;
    const at = meet(end.point, u, from, t);
    const along = dot({ x: at.x - from.x, y: at.y - from.y }, t);
    if (along < -0.5 || along > p.lengthMm + 0.5) continue;
    const past = -dot({ x: at.x - end.point.x, y: at.y - end.point.y }, u);
    if (!found || Math.abs(past) < Math.abs(found.past)) found = { at, stationMm: p.startMm + along, t, fromMm: p.startMm, toMm: p.startMm + p.lengthMm, past };
  }
  if (!found) return { refused: `${side.name} doesn't point at a straight stretch of ${through.name}. A junction on a curve isn't supported` };
  const { at, t } = found, tLeft: Vec2 = { x: -t.y, y: t.x };
  const sin = Math.abs(cross(u, t)), angleDeg = (Math.asin(Math.min(1, sin)) * 180) / Math.PI;
  if (angleDeg < JUNCTION_MIN_ANGLE_DEG) return { refused: `the roads meet at ${angleDeg.toFixed(1)} degrees. Under ${JUNCTION_MIN_ANGLE_DEG} degrees isn't supported` };
  const throughSide = dot(u, tLeft) < 0 ? "left" as const : "right" as const;
  const out: Vec2 = throughSide === "left" ? tLeft : { x: -tLeft.x, y: -tLeft.y };
  const edge = split(through, throughSide);
  if (edge.edgeMm <= 0) return { refused: `${through.name} has no lane on that side for ${side.name} to open onto` };
  const short = -found.past * sin;
  if (short < -END_TOLERANCE_MM) return { refused: `${side.name} runs ${lengthText(-short, units)} past the centreline of ${through.name}. For a crossroads, end one road there and join a second side road from the other side` };
  if (short > edge.edgeMm) return { refused: `${side.name} stops ${lengthText(short - edge.edgeMm, units)} short of the lanes of ${through.name}. Run its centreline on to the other centreline` };

  const throughLine = add(at, out, edge.edgeMm);
  const solved: Partial<Record<JunctionCorner, SolvedCorner>> = {};
  const edges: Record<JunctionCorner, ReturnType<typeof split>> = { left: split(side, atEnd ? "left" : "right"), right: split(side, atEnd ? "right" : "left") };
  const zOf = (path: RoadPath, stationMm: number): number => roadStationAt(path, stationMm)?.z ?? 0;
  /** Station of a point beside the side road. */
  const sideStation = (p: Vec2): number => endMm + dot({ x: p.x - end.point.x, y: p.y - end.point.y }, u) * (atEnd ? 1 : -1);
  for (const corner of ["left", "right"] as const) {
    const s = edges[corner], sign = corner === "left" ? 1 : -1;
    if (s.edgeMm <= 0) return { refused: `${side.name} has no lane on the ${corner} side of its end` };
    const differ = mismatch(edge.outer, s.outer, units);
    if (differ) return { refused: `the strips outside the lanes don't match at the ${corner} corner (${through.name} has ${differ} on ${side.name}). Corners between different edges aren't supported` };
    const radiusMm = corner === "left" ? input.leftRadiusMm : input.rightRadiusMm;
    const widest = edge.outer.at(-1), needs = widest ? widest.innerMm + widest.strip.widthMm : 0;
    if (radiusMm <= needs) return { refused: `the ${corner} corner's radius of ${lengthText(radiusMm, units)} has no room for the ${lengthText(needs, units)} of curb and sidewalk inside it` };
    const x = meet(throughLine, t, add(end.point, uLeft, sign * s.edgeMm), u);
    const back: Vec2 = { x: -u.x, y: -u.y }, away = Math.sign(dot(t, uLeft)) * sign;
    const along: Vec2 = { x: t.x * away, y: t.y * away };
    const phi = Math.acos(Math.max(-1, Math.min(1, dot(back, along)))), reach = radiusMm / Math.tan(phi / 2);
    const p0 = add(x, along, reach), p1 = add(x, back, reach);
    const throughStationMm = found.stationMm + dot({ x: p0.x - at.x, y: p0.y - at.y }, t), sideStationMm = sideStation(p1);
    if (throughStationMm < found.fromMm - 0.5 || throughStationMm > found.toMm + 0.5) return { refused: `the ${corner} corner reaches ${civilStationText(throughStationMm, units)}, off the straight stretch of ${through.name}. Use a smaller radius` };
    if (sideStationMm < sidePiece.startMm + 0.5 || sideStationMm > sidePiece.startMm + sidePiece.lengthMm - 0.5) return { refused: `the ${corner} corner reaches ${civilStationText(sideStationMm, units)}, off the straight end of ${side.name}. Use a smaller radius` };
    const turn = Math.PI - phi, way = Math.sign(cross(along, back)) > 0 ? -1 : 1;
    const z0 = zOf(through.path, throughStationMm) + edge.edgeRiseMm, z1 = zOf(side.path, sideStationMm) + s.edgeRiseMm;
    const path = roadPath({
      kind: "path", levelId: asElementId("corner"), start: p0, segments: [{ kind: "arc", to: p1, bulge: way * Math.tan(turn / 4) }], offsetMm: 0, lateral: "center",
      profile: [{ stationMm: 0, elevationMm: z0 }, { stationMm: radiusMm * turn, elevationMm: z1 }],
    }, 0);
    if ("problem" in path) return { refused: `the ${corner} corner has no length` };
    solved[corner] = { radiusMm, path, out: way as 1 | -1, throughStationMm, sideStationMm };
  }
  const { left, right } = solved;
  if (!left || !right) return { refused: "a corner is missing" };

  /** Further from the through road first. */
  const further = (a: number, b: number): number => (atEnd ? Math.min(a, b) : Math.max(a, b));
  const mouthStationMm = further(left.sideStationMm, right.sideStationMm);
  const cuts = new Map<string, { fromMm: number; toMm: number }>();
  const opening = { fromMm: Math.min(left.throughStationMm, right.throughStationMm), toMm: Math.max(left.throughStationMm, right.throughStationMm) };
  for (const o of edge.outer) cuts.set(o.strip.id, opening);
  const toEnd = (from: number) => (atEnd ? { fromMm: from, toMm: endMm } : { fromMm: endMm, toMm: from });
  for (const s of side.strips) cuts.set(s.id, toEnd(mouthStationMm));
  for (const corner of ["left", "right"] as const) for (const o of edges[corner].outer) cuts.set(o.strip.id, toEnd((corner === "left" ? left : right).sideStationMm));

  const outline: Point3[] = [];
  const push = (p: Vec2, z: number): void => {
    const last = outline.at(-1);
    if (!last || Math.hypot(last.x - p.x, last.y - p.y) > 0.01) outline.push({ x: p.x, y: p.y, z });
  };
  const arc = (c: SolvedCorner): Point3[] => (roadStations(c.path) ?? []).map((s) => ({ ...offsetPoint(s, 0), z: s.z }));
  /** Heights along an edge change grade only at its road's profile points. */
  const edgePoints = (path: RoadPath, offsetMm: number, riseMm: number, from: number, to: number): Point3[] => {
    const breaks = (path.path.profile ?? []).map((p) => p.stationMm).filter((s) => s > Math.min(from, to) + 1 && s < Math.max(from, to) - 1).sort((a, b) => (from < to ? a - b : b - a));
    return [from, ...breaks, to].flatMap((s) => { const f = roadStationAt(path, s); return f ? [{ ...offsetPoint(f, offsetMm), z: f.z + riseMm }] : []; });
  };
  const sideSign = (corner: JunctionCorner): number => ((corner === "left") === atEnd ? 1 : -1);
  for (const p of arc(left)) push(p, p.z);
  for (const p of edgePoints(side.path, sideSign("left") * edges.left.edgeMm, edges.left.edgeRiseMm, left.sideStationMm, mouthStationMm)) push(p, p.z);
  const mouthAt = roadStationAt(side.path, mouthStationMm);
  if (!mouthAt) return { refused: `${side.name} is too short for these corners` };
  for (const corner of ["left", "right"] as const) {
    const across = edges[corner].lanes.flatMap((s) => [{ offsetMm: s.innerMm, riseMm: s.innerRiseMm }, { offsetMm: s.innerMm + s.widthMm, riseMm: s.innerRiseMm + s.riseMm }]);
    for (const p of corner === "left" ? across.reverse() : across) push(offsetPoint(mouthAt, sideSign(corner) * p.offsetMm), mouthAt.z + p.riseMm);
  }
  for (const p of edgePoints(side.path, sideSign("right") * edges.right.edgeMm, edges.right.edgeRiseMm, mouthStationMm, right.sideStationMm)) push(p, p.z);
  for (const p of arc(right).reverse()) push(p, p.z);
  for (const p of edgePoints(through.path, (throughSide === "left" ? 1 : -1) * edge.edgeMm, edge.edgeRiseMm, right.throughStationMm, left.throughStationMm).slice(0, -1)) push(p, p.z);
  let twice = 0;
  for (const [i, p] of outline.entries()) twice += cross(p, outline[(i + 1) % outline.length] ?? p);
  if (twice < 0) outline.reverse();
  const triangles = triangulateProfileLoops(outline.map((p, i) => ({ x: p.x, y: p.y, id: i })), []);
  if (!triangles) return { refused: "the paving at its mouth can't be drawn" };
  // The corners are drawn by chords, inside the arcs' own curve. Take off the slivers between, so the area is the arcs' own.
  const slivers = [left, right].reduce((sum, c) => {
    const stations = roadStations(c.path) ?? [];
    return sum + stations.slice(1).reduce((all, s, i) => { const a = (s.stationMm - (stations[i]?.stationMm ?? 0)) / c.radiusMm; return all + (c.radiusMm ** 2 * (a - Math.sin(a))) / 2; }, 0);
  }, 0);
  const onEdge = zOf(through.path, found.stationMm) + edge.edgeRiseMm, runMm = Math.abs(sideStation(at) - mouthStationMm) - edge.edgeMm / sin;
  return {
    at, throughStationMm: found.stationMm, throughSide, opening, mouthStationMm, angleDeg, corners: { left, right }, outer: edge.outer,
    mouth: { outline, triangles, areaMm2: Math.abs(twice) / 2 - slivers }, cuts, mouthGradePct: runMm > 1 ? ((mouthAt.z - onEdge) / runMm) * 100 : 0,
  };
}

/** Live junctions, by id. */
export function roadJunctions(elements: Elements): RoadJunction[] {
  return recordsOfKinds(elements, [ROAD_JUNCTION_KIND]).flatMap((el) => { const j = isLiveElement(el) ? readRoadJunction(el) : null; return j ? [j] : []; }).sort((a, b) => a.id.localeCompare(b.id));
}
/** An explicit id lookup must follow the same deletion rule as the network scan. */
export function liveJunction(elements: Elements, id: string): RoadJunction | null {
  const row = elements[asElementId(id)];
  return isLiveElement(row) ? readRoadJunction(row) : null;
}

export function roadCorners(elements: Elements, junctionId?: string): RoadCornerStrip[] {
  return recordsOfKinds(elements, [ROAD_CORNER_KIND]).flatMap((el) => { const c = isLiveElement(el) ? readRoadCorner(el) : null; return c && (junctionId === undefined || c.junctionId === junctionId) ? [c] : []; }).sort((a, b) => a.id.localeCompare(b.id));
}

type Solved = ReadonlyMap<string, SolvedJunction | { readonly refused: string }>;
type Owner = Pick<RoadJunction, "id" | "name" | "throughRoadId">;
type Claim = SolvedJunction["opening"] & { readonly owner: Owner };

/** Check every live cut and lane-edge opening together. A proposed replacement
 * takes its old record's place, even when that record already has a conflict. */
function checkJunctions(elements: Elements, units: UnitSystem, proposal?: Owner & { solved: SolvedJunction }) {
  const results = new Map<string, SolvedJunction | { readonly refused: string }>();
  const claims = new Map<string, Claim[]>();
  const claim = (key: string, owner: Owner, range: SolvedJunction["opening"]) => {
    const rows = claims.get(key) ?? [];
    rows.push({ owner, ...range });
    claims.set(key, rows);
  };
  const reserve = (owner: Owner, solved: SolvedJunction) => {
    // No curb or sidewalk means no through-road strip to cut. The lane
    // edge still belongs to one mouth, independently on each side.
    claim(`edge:${solved.throughSide}:${owner.throughRoadId}`, owner, solved.opening);
    for (const [strip, cut] of solved.cuts) claim(`strip:${strip}`, owner, cut);
  };
  for (const j of roadJunctions(elements)) {
    if (j.id === proposal?.id) continue;
    const solution = solveJunction(elements, j, units);
    results.set(j.id, solution);
    if (!("refused" in solution)) reserve(j, solution);
  }
  if (proposal) reserve(proposal, proposal.solved);
  // Keep every claim until the end, including one that already conflicts.
  // The furthest end also catches mouths nested inside a longer opening.
  const overlaps = new Map<string, Owner>();
  for (const rows of claims.values()) {
    let furthest: Claim | undefined;
    for (const row of rows.sort((a, b) => a.fromMm - b.fromMm)) {
      if (furthest && row.fromMm < furthest.toMm - 1 && furthest.fromMm < row.toMm - 1) {
        overlaps.set(row.owner.id, furthest.owner);
        overlaps.set(furthest.owner.id, row.owner);
      }
      if (!furthest || row.toMm > furthest.toMm) furthest = row;
    }
  }
  for (const [id, other] of overlaps) results.set(id, { refused: `its paving or strips overlap ${other.name}. Move them apart or use smaller radii` });
  return { results, overlaps };
}

/** The other junction that would share a cut or a mouth with this proposal. */
export function junctionConflict(elements: Elements, proposal: Owner & { solved: SolvedJunction }): Owner | undefined {
  return checkJunctions(elements, "metric", proposal).overlaps.get(proposal.id);
}

const solvedJunctions = new WeakMap<Elements, Map<UnitSystem, Solved>>();
/** Every junction worked out once for one state of the model. A draft still being written is never remembered. */
export function junctionsSolved(elements: Elements, units: UnitSystem = "metric"): Solved {
  const cache = solvedJunctions.get(elements);
  const kept = cache?.get(units);
  if (kept) return kept;
  const { results } = checkJunctions(elements, units);
  if (recordSlots(elements)) solvedJunctions.set(elements, (cache ?? new Map<UnitSystem, Solved>()).set(units, results));
  return results;
}

/** Station ranges junctions take from a strip, in order. */
export function stripCuts(elements: Elements, strip: Pick<RoadStrip, "id">, solved = junctionsSolved(elements)): { readonly fromMm: number; readonly toMm: number }[] {
  return [...solved.values()].flatMap((j) => { const c = "refused" in j ? undefined : j.cuts.get(strip.id); return c ? [c] : []; }).sort((a, b) => a.fromMm - b.fromMm);
}

/** The parts of a strip that are left once junctions have taken theirs, in station order. */
export function stripPieces(elements: Elements, strip: RoadStrip, path: RoadPath): RoadPath[] {
  const cuts = stripCuts(elements, strip);
  if (cuts.length === 0) return [path];
  const found = alignmentPath(elements, strip.alignmentId);
  if (!found) return [];
  const out: RoadPath[] = [];
  let at = path.fromMm;
  for (const c of [...cuts, { fromMm: path.toMm, toMm: path.toMm }]) {
    if (c.fromMm - at > 1) {
      const piece = roadPath(found.path, found.levelMm, { fromMm: at, toMm: Math.min(c.fromMm, path.toMm) });
      if (!("problem" in piece)) out.push(piece);
    }
    at = Math.max(at, c.toMm);
  }
  return out;
}

export function cornerSection(corner: RoadCornerStrip, solved: SolvedCorner): StripSection {
  return { innerOffsetMm: corner.innerMm === 0 ? 0 : solved.out * corner.innerMm, outerOffsetMm: solved.out * (corner.innerMm + corner.widthMm), innerRiseMm: corner.innerRiseMm, outerRiseMm: corner.innerRiseMm + corner.riseMm };
}

/** What a corner strip is drawn along, or null when its junction isn't there or can't be worked out. */
export function cornerOf(elements: Elements, corner: RoadCornerStrip): SolvedCorner | null {
  const j = junctionsSolved(elements).get(corner.junctionId);
  return j && !("refused" in j) ? j.corners[corner.corner] : null;
}

/** Either arm of another junction on these roads can move its opening
 * into ours. Include those alignments in sheet, quantity and grading reads. */
export function junctionReads(elements: Elements, j: Pick<RoadJunction, "throughRoadId" | "sideRoadId"> & { readonly id?: string; readonly junctionId?: string }): ElementId[] {
  const shares = (id: string) => id === j.throughRoadId || id === j.sideRoadId;
  const neighbours = roadJunctions(elements).filter(other => other.id !== (j.junctionId ?? j.id) && (shares(other.throughRoadId) || shares(other.sideRoadId)));
  const roads = new Set([j.throughRoadId, j.sideRoadId, ...neighbours.flatMap(other => [other.throughRoadId, other.sideRoadId])]);
  const strips = [...roads].flatMap(id => roadStrips(elements, id));
  const lines = [...new Set(strips.map((s) => s.alignmentId))];
  return [...neighbours.map(other => other.id), ...strips.map((s) => s.id), ...lines, ...lines.flatMap((l) => { const at = alignmentPath(elements, l)?.path.levelId; return at ? [at] : []; })].map(asElementId);
}

/** Either alignment and either set of strips can change a side road's grading limit. */
export function gradingJunctionReads(elements: Elements, roadId: string): ElementId[] {
  return roadJunctions(elements).flatMap(j => j.sideRoadId === roadId ? [asElementId(j.id), ...junctionReads(elements, j)] : []);
}
