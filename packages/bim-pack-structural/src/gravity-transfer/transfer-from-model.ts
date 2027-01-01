// SPDX-License-Identifier: Apache-2.0
import { areaRingsProblem, hasBeamEndCuts, beamTopZ, beamVerticalDepthMm, clipPolygonToConvex, elementsOfKind, lengthText, levelOf, memberSectionHoleOutline, memberSectionOutline, planHostHoles, pointInPolygon, quantityText, signedPolygonArea, wallBodyProfile, type BimElement, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { wallCornerReach } from "../wood-framing/wall-corner";
import { frameSupportsOf, type FrameSupports } from "../frame";
import { areaMoment, carryingMembers, Grid, PLAN_SLACK_MM, POCKET_FIT_MM, type WallGeom } from "./carrying-beams";
import { foundationPad } from "../load-path";
import { beamSectionBox, floorFramingOf, type PlacedFloorMember } from "../wood-floor/floor-framing-from-model";
import { isFloorFraming, readFloorSettings } from "../wood-floor/floor-framing-settings";
import { openingsOf } from "../wood-framing/wall-framing-from-model";
import { roofFramingOf, type PlacedRoofMember, type RoofLoadedArea } from "../wood-roof/roof-framing-from-model";
import type { RoofTrussFit } from "../truss-fit";
import { framedSurfaceOf } from "../wood-roof/framed-surface";
import { planeZ, type RoofPlane } from "../wood-roof/roof-framing-members";
import { isRoofFraming, readRoofSettings } from "../wood-roof/roof-framing-settings";
import {
  addForces, byCase, NO_FORCE, scaleForces, solveTransfer, takesPatterns, TRANSFER_CASES,
  type AddedLoad, type AppliedLoad, type BelowResolver, type CaseForces, type PostNode, type SpanNode, type Target, type TrussNode, type TransferCase, type TransferEdge, type TransferNode, type TransferResult, type TransferVia, type WallNode,
} from "./transfer-engine";
import { patternedSupports } from "./transfer-patterns";
import { framingSetsByWall } from "../wall-material";
import { wallFramingOf } from "../wood-framing/wall-framing-from-model";
import { cfsWallFramingIndex, readCfsWallSettings } from "../cfs/cfs-wall-settings";
import { ownWeightId, steelOnPath } from "./steel-on-path";
import { trussCasesDiffer, trussNodeOf } from "./truss-reactions";
import { GRAVITY_TRANSFER_CLASS, isGravityTransfer, readTransferSettings, type GravityTransferSettings, type StatedAreaLoad } from "./transfer-settings";

/**
 * A gravity transfer set read from the model: the graph built from the
 * framing it lists, the walls, posts and footings under it, and the engine's
 * answer, with what the reader itself reports.
 *
 * Bearing rules (all geometric; a bearing is verified only by an engineer's
 * current review that names it):
 *
 * - A framing member bears on what its framing set says (`bearsOn`): a wall,
 *   a beam, a column, another member of the set, or a post. Nothing else is
 *   inferred for a member.
 * - A wall or post bears on a touching wall, beam or column. Otherwise
 *   the floor zone is searched for a wall whose top is at
 *   most `FLOOR_ZONE_MM` below (the floor framing between them, a rim or
 *   blocking, is assumed to pass the load and is not checked), then a floor
 *   member of a listed framing set under it (the load is a point load on that
 *   member; between two parallel members, it is shared by the lever rule, the
 *   deck spreading it, where there is deck: not over an opening), then a
 *   footing or a member across the floor zone.
 *   A carrying beam bears on its actual contact areas. Timber columns carry
 *   their reactions down. Other columns and nonwood beams are handed off.
 *   A beam carries only what lands on its top: within its section's width
 *   (its drawn outline's box, else its stated width) of its line, between its
 *   ends, with its top at that point (a sloped beam's from its end heights)
 *   no higher than the base and at most the floor zone below it. A beam with
 *   no section size, or rolled, is refused as a support with the reason.
 *   Otherwise it bears on nothing: a missing support.
 * - The plies of a built-up member are one member. A rafter over interior walls
 *   is one continuous member on all of them. So is a floor joist cantilevered
 *   over its last support: what lands past that support acts on the overhang.
 * - A truss carries the reactions its supplier states, case by case, and none
 *   of the roof's area loads.
 * - A stud pack in a wall's framing takes the concentrated load over it, and so do the studs under a beam pocket.
 * - A wall that stands on a roof (a dormer's face or cheek) bears on the rafters under it, each at its own height there.
 * - A sloped floor framed as rafters carries the floor's loads, stated on plan.
 * - A joist's or rafter's own load is its stated area loads over its net
 *   tributary area: a strip to half way to the next parallel member each side
 *   (to the floor's or roof's edge at the outside), over the member's length,
 *   less the holes drawn in the floor or roof and the voids of what it hosts
 *   (stairs, shafts, skylights). A roof whose openings overlap or leave it gives
 *   no net area and carries nothing (an error). Headers, girders, hips,
 *   valleys, purlins and ridge beams carry only what bears on them.
 * - Roofs framed together: each plane's rafters carry what shows of it. Where
 *   a smaller roof is built over the main one, the main rafters underneath
 *   keep the dead load and get the rest through the valley plates.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** A wall or post above bears on a support whose top is at most this far below its base (the floor zone between storeys). */
export const FLOOR_ZONE_MM = 600;
/** A load between two parallel floor members farther than this from either is on the deck alone: a missing support. */
const DECK_SPREAD_MM = 900;
/** psf in N/mm². */
const LBF = 4.4482216152605;
const PSF = LBF / (304.8 * 304.8);
/** A strip that narrows beside an angled edge is carried as stretches no longer than this. */
const TAPER_STEP_MM = 300;
/** An added line load is carried as stretches no longer than this. */
const ADDED_LOAD_STEP_MM = 400;

export interface TransferLoad {
  /** "floor.dead", "roof.snow". */
  readonly id: string;
  readonly applies: "floor" | "roof";
  readonly loadCase: TransferCase;
  readonly psf: number;
  readonly source: string;
}

export interface TransferReaderFinding {
  readonly code: string;
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
  readonly ids: readonly string[];
  readonly at?: Vec2;
  readonly z?: number;
}

export interface VerifiedEdge extends TransferEdge {
  /** Geometric: the members touch, as the model is. Verified: an engineer's current review names this bearing. */
  readonly basis: "geometric" | "verified";
}

/** The path itself, for a load the gravity cases don't hold (roof uplift): the same members, walls and supports, with other loads on them. */
export interface TransferPath {
  /** Net tributary area by member, mm². */
  readonly areas: ReadonlyMap<string, number>;
  readonly wall: (id: string) => WallNode | null;
  /** Wind-up loads added by hand to the gravity path: uplift too, for whoever solves it with other loads. */
  readonly addedUplift: readonly AddedLoad[];
  /** The members with another load on them, spread over their own area. */
  readonly loaded: (own: (n: SpanNode) => CaseForces) => readonly SpanNode[];
  readonly solve: (own: (n: SpanNode) => CaseForces, applied?: readonly AppliedLoad[]) => TransferResult;
  /** What carries a load that leaves a wall or post at a point. */
  readonly below: BelowResolver;
  /** Everything read so far to answer; it grows as `solve` reaches more. */
  readonly dependsOn: ReadonlySet<string>;
}

export interface GravityTransferRead {
  readonly path: TransferPath;
  readonly id: string;
  readonly settings: GravityTransferSettings;
  readonly loads: readonly TransferLoad[];
  readonly framing: readonly { readonly id: string; readonly kind: "floor" | "roof"; readonly levelId: string | null; readonly members: number; readonly carried: boolean }[];
  readonly result: TransferResult;
  /** The same path with live load left off wherever that makes a support's load heavier, for sizing what is pushed. It doesn't balance. The same object as `result` where no member is continuous or cantilevered. */
  readonly heaviest: TransferResult;
  /** The spanning members and posts the path was worked out from, for what connects to their ends. */
  readonly nodes: readonly (SpanNode | PostNode)[];
  readonly edges: readonly VerifiedEdge[];
  /** The reader's and the engine's findings together, errors first. */
  readonly findings: readonly TransferReaderFinding[];
  readonly signatures: { readonly geometry: string; readonly loads: string; readonly supports: string };
  readonly review: { readonly state: "none" | "current" | "stale"; readonly changed: readonly ("geometry" | "loads" | "supports")[]; readonly by: string | null; readonly date: string | null; readonly source: string | null };
  /** No error: every load reaches a foundation or a member handed off, nothing is unreadable. */
  readonly complete: boolean;
  /** What the path was worked out from: a change to one can change it. */
  readonly dependsOn: readonly string[];
}

/** A short, stable digest of a string (FNV-1a, 32 bits, hex). Not a security digest: it tells two inputs apart. */
function digest(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const unit = (v: Vec2): Vec2 => { const l = Math.hypot(v.x, v.y) || 1; return { x: v.x / l, y: v.y / l }; };
const along = (o: Vec2, d: Vec2, s: number): Vec2 => ({ x: o.x + d.x * s, y: o.y + d.y * s });

/** A polygon clipped to the half plane `dot(p - o, n) >= c` (Sutherland–Hodgman). */
function clipHalf(poly: readonly Vec2[], n: Vec2, c: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec2;
    const q = poly[(i + 1) % poly.length] as Vec2;
    const fp = dot(p, n) - c;
    const fq = dot(q, n) - c;
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const t = fp / (fp - fq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return out;
}

/** The part of a polygon inside the strip `s0 <= dot(p, d) <= s1`, `t0 <= dot(p, n) <= t1`. */
function inStrip(poly: readonly Vec2[], d: Vec2, n: Vec2, s0: number, s1: number, t0: number, t1: number): Vec2[] {
  let p = clipHalf(poly, d, s0);
  p = clipHalf(p, { x: -d.x, y: -d.y }, -s1);
  p = clipHalf(p, n, t0);
  return clipHalf(p, { x: -n.x, y: -n.y }, -t1);
}

/** A local post and a missing end are framing facts, even if a model element shares the label. */
export type EndSupport = "bearing" | "hung" | "post" | "missing";

/** A spanning member of a framing set, its plies as one. */
interface Group {
  readonly id: string;
  readonly label: string;
  readonly setId: string;
  readonly set: "floor" | "roof";
  readonly role: string;
  readonly keys: readonly string[];
  readonly beam?: string;
  readonly bearsOn: readonly [string, string];
  readonly openingId?: string;
  readonly girderId?: string;
  readonly facetId?: string;
  /** Centreline: from p0 (the end on `bearsOn[0]`) to p1, the member's physical ends. */
  readonly p0: Vec2;
  readonly p1: Vec2;
  readonly widthMm: number;
  readonly footprints: readonly (readonly Vec2[])[];
  readonly baseZ: number;
  readonly topZ: number;
  readonly ends: readonly [EndSupport, EndSupport];
  readonly bearAtMm?: readonly [number, number];
  readonly between?: readonly { readonly on: string; readonly atMm: number }[];
  readonly overhang?: readonly [number, number];
  /** A sloped member's top, as a plane. */
  readonly top?: RoofPlane;
}

const FLOOR_AREA_ROLES = new Set(["joist", "tail_joist", "trimmer"]);
const ROOF_AREA_ROLES = new Set(["rafter", "jack_rafter", "tail_rafter", "trimmer"]);
const CONCENTRATED_ROLES = new Set(["girder", "header", "ridge_beam", "hip_rafter", "valley_rafter", "purlin"]);

export interface Ply {
  readonly id: string;
  readonly key: string;
  /** The member it is a ply of, where its key says only which ply. */
  readonly beam?: string;
  readonly role: string;
  readonly bearsOn: readonly [string, string];
  readonly openingId?: string;
  readonly girderId?: string;
  readonly facetId?: string;
  readonly p0: Vec2;
  readonly p1: Vec2;
  readonly width: number;
  readonly outline: readonly Vec2[];
  readonly baseZ: number;
  readonly topZ: number;
  readonly ends: readonly [EndSupport, EndSupport];
  readonly bearAtMm?: readonly [number, number];
  readonly assembly?: string;
  readonly between?: readonly { readonly on: string; readonly atMm: number }[];
  readonly overhang?: readonly [number, number];
  readonly top?: RoofPlane;
  /** What its plies share, where an angled cut ends each at a different place. */
  readonly pack?: string;
}

/** The plies of one built-up piece: same role, bearings and ends, side by side. */
function groupPlies(setId: string, set: "floor" | "roof", plies: readonly Ply[]): Group[] {
  const buckets = new Map<string, Ply[]>();
  for (const p of plies) {
    const d = unit(sub(p.p1, p.p0));
    const key = [p.role, p.openingId ?? "", p.girderId ?? "", p.facetId ?? "", p.bearsOn.join("|"), p.ends.join("|"), ...(p.pack ? [p.pack] : [Math.round(dot(p.p0, d) / 5), Math.round(dot(p.p1, d) / 5)]), Math.round(d.x * 100), Math.round(d.y * 100)].join(":");
    const list = buckets.get(key);
    if (list) list.push(p);
    else buckets.set(key, [p]);
  }
  const out: Group[] = [];
  for (const list of buckets.values()) {
    const first = list[0] as Ply;
    const d = unit(sub(first.p1, first.p0));
    const n = { x: -d.y, y: d.x };
    const sorted = [...list].sort((a, b) => dot(a.p0, n) - dot(b.p0, n));
    let run: Ply[] = [];
    const flush = () => {
      if (!run.length) return;
      const lead = run[0] as Ply;
      const c0 = run.reduce((s, p) => ({ x: s.x + p.p0.x / run.length, y: s.y + p.p0.y / run.length }), { x: 0, y: 0 });
      const c1 = run.reduce((s, p) => ({ x: s.x + p.p1.x / run.length, y: s.y + p.p1.y / run.length }), { x: 0, y: 0 });
      const width = run.reduce((s, p) => s + p.width, 0);
      out.push({
        id: lead.id, label: run.length > 1 ? `${lead.key} (${lead.assembly ?? `${run.length} plies`})` : lead.key, setId, set, role: lead.role, keys: run.map((p) => p.key), ...(lead.beam ? { beam: lead.beam } : {}), bearsOn: lead.bearsOn,
        ...(lead.openingId ? { openingId: lead.openingId } : {}), ...(lead.girderId ? { girderId: lead.girderId } : {}), ...(lead.facetId ? { facetId: lead.facetId } : {}),
        p0: c0, p1: c1, widthMm: width, footprints: run.map((p) => p.outline), baseZ: Math.min(...run.map((p) => p.baseZ)), topZ: Math.max(...run.map((p) => p.topZ)), ends: lead.ends, ...(lead.bearAtMm ? { bearAtMm: lead.bearAtMm } : {}),
        ...(lead.between ? { between: lead.between } : {}), ...(lead.overhang ? { overhang: lead.overhang } : {}), ...(lead.top ? { top: lead.top } : {}),
      });
      run = [];
    };
    for (const p of sorted) {
      const last = run[run.length - 1];
      // Plies touch: their centres are about a ply's width apart.
      if (last && Math.abs(dot(p.p0, n) - dot(last.p0, n)) > (p.width + last.width) / 2 + 2) flush();
      run.push(p);
    }
    flush();
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function floorPlies(m: readonly PlacedFloorMember[], levelZ: number): Ply[] {
  const out: Ply[] = [];
  for (const x of m) {
    if (!x.bearsOn || x.spanMm === undefined) continue;
    const support = (end: 0 | 1): EndSupport => {
      const kind = x.ends?.[end];
      if (!kind || kind === "none") return "missing";
      if (x.role === "girder" && x.postEnds?.[end]) return "post";
      return kind === "hung" ? "hung" : "bearing";
    };
    // The outline is [at(u0,v0), at(u1,v0), at(u1,v1), at(u0,v1)]: the long way is the member's axis, low end first.
    const [o0, o1, o2, o3] = x.outline as [Vec2, Vec2, Vec2, Vec2];
    // Which way is long comes from the outline itself: where a member is cut off square to an angled edge, its u and v run
    // across the plan and their extents are the box round the member, not its length and width.
    const alongU = Math.hypot(o1.x - o0.x, o1.y - o0.y) >= Math.hypot(o3.x - o0.x, o3.y - o0.y);
    const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const p0 = alongU ? mid(o0, o3) : mid(o0, o1);
    const p1 = alongU ? mid(o1, o2) : mid(o3, o2);
    const axis = unit(sub(p1, p0));
    const across = x.outline.map((o) => -axis.y * o.x + axis.x * o.y);
    const width = Math.max(...across) - Math.min(...across);
    out.push({
      id: x.id, key: x.key, role: x.role, bearsOn: x.bearsOn, ...(x.openingId ? { openingId: x.openingId } : {}), ...(x.girderId ? { girderId: x.girderId } : {}),
      p0, p1, width, outline: x.outline, baseZ: levelZ + x.zBottom, topZ: levelZ + x.zTop,
      ...(x.bearAtMm ? { bearAtMm: x.bearAtMm } : {}),
      ends: [support(0), support(1)], ...(x.assembly ? { assembly: x.assembly } : {}), ...(x.between ? { between: x.between } : {}), ...(x.overhangMm ? { overhang: x.overhangMm } : {}),
      ...(x.corners ? { pack: x.key.replace(/^(J\d+)b:/, "$1:").replace(/(-trimmer-[ab])\d+:/, "$1:") } : {}),
    });
  }
  return out;
}

function roofPlies(m: readonly PlacedRoofMember[]): Ply[] {
  const out: Ply[] = [];
  for (const x of m) {
    if (!x.bearsOn || x.spanMm === undefined || x.role === "post") continue;
    out.push({
      id: x.id, key: x.key, role: x.role, bearsOn: x.bearsOn, ...(x.openingId ? { openingId: x.openingId } : {}), ...(x.facetId ? { facetId: x.facetId } : {}),
      p0: x.a, p1: x.b, width: x.widthMm, outline: x.outline, baseZ: x.zMin, topZ: x.zMax, top: x.top,
      ends: [x.bearingMm?.[0] === 0 ? "hung" : "bearing", x.bearingMm?.[1] === 0 ? "hung" : "bearing"], ...(x.assembly ? { assembly: x.assembly } : {}), ...(x.between ? { between: x.between } : {}),
    });
  }
  return out;
}

/** A height along a wall from its corners, each [along, height]. */
function profileAt(points: readonly (readonly [number, number])[], s: number): number {
  const first = points[0] ?? [0, 0];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1] ?? first, points[i] ?? first];
    if (s <= b[0] + 1e-6) return b[0] - a[0] > 1e-6 ? a[1] + ((b[1] - a[1]) * Math.max(0, s - a[0])) / (b[0] - a[0]) : b[1];
  }
  return (points[points.length - 1] ?? first)[1];
}

const wallIndexes = new WeakMap<Elements, { readonly grid: Grid<WallGeom>; readonly byId: ReadonlyMap<string, WallGeom> }>();
function wallIndex(elements: Elements) {
  const hit = wallIndexes.get(elements);
  if (hit) return hit;
  const grid = new Grid<WallGeom>(4000);
  const byId = new Map<string, WallGeom>();
  for (const w of elementsOfKind(elements, "wall")) {
    if (w.kind !== "wall" || (w.placement && w.placement.kind !== "line")) continue;
    const level = levelOf(elements, w);
    const z0 = level?.elevationMm ?? 0;
    const profile = wallBodyProfile(w);
    const base = profile ? Math.min(...profile.map((p) => p.baseMm)) : 0;
    const top = profile ? Math.min(...profile.map((p) => p.topMm)) : w.height;
    const g: WallGeom = { id: w.id, a: w.start, b: w.end, baseZ: z0 + base, topZ: z0 + top, thickness: w.thickness, levelId: level?.id ?? "", ...(profile?.some((p) => Math.abs(p.baseMm - base) > 0.5) ? { baseAt: (s: number) => z0 + profileAt(profile.map((p) => [p.atMm, p.baseMm] as const), s) } : {}) };
    byId.set(w.id, g);
    const pad = w.thickness / 2 + PLAN_SLACK_MM;
    grid.add(g, { x: Math.min(w.start.x, w.end.x) - pad, y: Math.min(w.start.y, w.end.y) - pad }, { x: Math.max(w.start.x, w.end.x) + pad, y: Math.max(w.start.y, w.end.y) + pad });
  }
  const out = { grid, byId };
  wallIndexes.set(elements, out);
  return out;
}

/** Geometry at the receiving end of each load path. A support can move under
 * the same post without losing the handoff. Keep labels, revisions and other
 * candidates out of the review, and order by id regardless of model order. */
function terminalGeometry(elements: Elements, supports: FrameSupports, result: TransferResult, modeled: Iterable<string>) {
  const point = (p: Vec2) => [r1(p.x), r1(p.y)];
  const angle = (deg: number) => ((deg % 360) + 360) % 360;
  return [...[...result.foundations, ...result.handoffs].map(t => t.id), ...modeled].sort().map((id) => {
    const member = elements[id];
    if (member?.kind === "column" || member?.kind === "beam") {
      const section = [memberSectionOutline(member)?.map(point), memberSectionHoleOutline(member)?.map(point)];
      if (member.kind === "column") {
        const column = supports.columnById.get(id);
        const rotation = member.placement?.kind === "point" ? member.placement.rotationDeg ?? 0 : 0;
        return [id, member.kind, point(member.position), point(member.size), angle(rotation), column && r1(column.topZMm), section];
      }
      const box = beamSectionBox(member);
      const top = beamTopZ(member, levelOf(elements, member)?.elevationMm ?? 0, box?.depth ?? 0);
      const roll = member.placement?.kind === "line" ? member.placement.rollDeg ?? 0 : 0;
      return [id, member.kind, point(member.start), point(member.end), r1(top.start), r1(top.end), box && [r1(box.width), r1(beamVerticalDepthMm(member, box.depth))], angle(roll), section, ...(hasBeamEndCuts(member) ? [member.startCutDeg ?? 0, member.endCutDeg ?? 0] : [])];
    }
    // A named foundation may itself be a pedestal. The pad index excludes those.
    const f = foundationPad(supports.footings, id) ?? supports.footings.find((candidate) => candidate.id === id);
    if (!f) return [id, "missing"];
    const shape = f.outline ? f.outline.map(point) : f.pedestal?.round ? r1(f.size.x) : point(f.size);
    return [id, f.pedestal ? "pedestal" : "footing", point(f.position), r1(f.topZMm), f.pedestal?.round ? 0 : angle(f.rotationDeg), shape];
  });
}

/** How much a covered part counts in where a rafter's load acts, against a part in the open: its share of the load. */
const coveredWeight = (q: CaseForces): number => { const all = TRANSFER_CASES.reduce((s, c) => s + Math.abs(q[c]), 0); return all > 0 ? Math.abs(q.dead) / all : 0; };

/** Where `p` is on segment a-b: station, and distance off its line. */
function onSegment(a: Vec2, b: Vec2, p: Vec2): { readonly s: number; readonly off: number; readonly length: number } {
  const d = sub(b, a);
  const length = Math.hypot(d.x, d.y);
  if (length < 1e-9) return { s: 0, off: Math.hypot(p.x - a.x, p.y - a.y), length: 0 };
  const u = { x: d.x / length, y: d.y / length };
  const q = sub(p, a);
  return { s: dot(q, u), off: Math.abs(q.x * u.y - q.y * u.x), length };
}

/** Where line a+t·d meets the support's centreline, or the projection of the support's middle. */
function bearingPoint(p0: Vec2, d: Vec2, s0: number, s1: number, supportA: Vec2, supportB: Vec2): number {
  const e = sub(supportB, supportA);
  const den = d.x * e.y - d.y * e.x;
  let t: number;
  if (Math.abs(den) > 1e-6 * Math.hypot(e.x, e.y)) {
    const q = sub(supportA, p0);
    t = (q.x * e.y - q.y * e.x) / den;
  } else {
    t = dot(sub({ x: (supportA.x + supportB.x) / 2, y: (supportA.y + supportB.y) / 2 }, p0), d);
  }
  return Math.min(Math.max(t, s0), s1);
}

const readCache = new WeakMap<Elements, Map<string, GravityTransferRead | null>>();

export function gravityTransferOf(elements: Elements, el: BimElement, units: UnitSystem = "imperial"): GravityTransferRead | null {
  if (!isGravityTransfer(el)) return null;
  let byEl = readCache.get(elements);
  if (!byEl) readCache.set(elements, (byEl = new Map<string, GravityTransferRead | null>()));
  const key = `${el.id}|${units}`;
  if (byEl.has(key)) return byEl.get(key) ?? null;
  const read = readTransfer(elements, el, units);
  byEl.set(key, read);
  return read;
}

/** Every gravity transfer set in the model, by id. */
export function gravityTransferSets(elements: Elements): BimElement[] {
  return elementsOfKind(elements, "component").filter((c) => c.kind === "component" && c.classId === GRAVITY_TRANSFER_CLASS).sort((a, b) => a.id.localeCompare(b.id));
}

function readTransfer(elements: Elements, el: BimElement, units: UnitSystem): GravityTransferRead {
  const { settings, problems } = readTransferSettings(el);
  const findings: TransferReaderFinding[] = problems.map((p) => ({ code: "bad-setting", severity: "error", message: `A stored gravity transfer setting can't be read: ${p}.`, ids: [el.id] }));
  const force = (n: number) => quantityText(units, "force", n);
  const len = (mm: number) => lengthText(mm, units);
  const loads: TransferLoad[] = [];
  const addLoad = (applies: "floor" | "roof", loadCase: TransferCase, l: StatedAreaLoad | undefined) => { if (l) loads.push({ id: `${applies}.${loadCase}`, applies, loadCase, psf: l.psf, source: l.source }); };
  addLoad("floor", "dead", settings.floorLoads.dead);
  addLoad("floor", "floor_live", settings.floorLoads.floor_live);
  addLoad("roof", "dead", settings.roofLoads.dead);
  addLoad("roof", "roof_live", settings.roofLoads.roof_live);
  addLoad("roof", "snow", settings.roofLoads.snow);
  addLoad("roof", "wind_down", settings.roofLoads.wind_down);
  addLoad("roof", "wind_up", settings.roofLoads.wind_up);
  const q = (applies: "floor" | "roof"): CaseForces => {
    // Wind that lifts is stated as a size and carried as a negative load.
    return byCase((c) => loads.reduce((s, l) => s + (l.applies === applies && l.loadCase === c ? l.psf * PSF * (c === "wind_up" ? -1 : 1) : 0), 0));
  };
  const loadIds = (applies: "floor" | "roof") => loads.filter((l) => l.applies === applies).map((l) => l.id);

  /** Framing sets of a sloped floor, framed as rafters: they carry the floor's loads. */
  const slopedFloors = new Set<string>();
  // A joined set can have both load families. Each visible facet belongs to
  // one physical host, regardless of which was picked as the primary surface.
  const mixed = new Set<string>();
  const facetHoles = new Map<string, readonly (readonly Vec2[])[]>();
  const floorFacets: [string, string, string][] = [];
  // The framing it carries, each counted once.
  const seen = new Set<string>();
  const framing: { id: string; kind: "floor" | "roof"; levelId: string | null; members: number; carried: boolean }[] = [];
  const groups: Group[] = [];
  const listedSupports = new Map<string, ReadonlySet<string>>();
  const posts: PostNode[] = [];
  const trusses: TrussNode[] = [];
  const trussSets: { readonly id: string; readonly fits: readonly RoofTrussFit[] }[] = [];
  const ridgeBoards = new Map<string, readonly Pick<PlacedRoofMember, "key" | "a" | "b">[]>();
  const outlines = new Map<string, { readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[]; readonly areas?: ReadonlyMap<string, RoofLoadedArea> }>();
  const dependsOn = new Set<string>();
  const others = gravityTransferSets(elements).filter((t) => t.id !== el.id);
  for (const o of others) dependsOn.add(o.id);
  if (settings.framing.length === 0 && problems.length === 0) {
    findings.push({ code: "no-framing", severity: "error", ids: [el.id], message: "The gravity transfer carries no framing. List the floor and roof framing sets whose loads it carries." });
  }
  for (const id of settings.framing) {
    if (seen.has(id)) {
      findings.push({ code: "listed-twice", severity: "warning", ids: [el.id, id], message: `Framing set ${id} is listed twice; it is counted once.` });
      continue;
    }
    seen.add(id);
    const set = elements[id];
    dependsOn.add(id);
    const twice = others.filter((o) => readTransferSettings(o).settings.framing.includes(id));
    if (twice.length) findings.push({ code: "duplicate-load", severity: "error", ids: [el.id, id, ...twice.map((t) => t.id)], message: `Framing set ${id} is also carried by gravity transfer ${twice.map((t) => t.id).join(", ")}: its loads would be counted twice. Carry it in one transfer only.` });
    const levelZ = set ? (levelOf(elements, set)?.elevationMm ?? 0) : 0;
    const steel = set ? steelOnPath(elements, set, units) : null;
    if (set && isFloorFraming(set)) {
      const read = floorFramingOf(elements, set, units);
      if (!read) continue;
      for (const dep of read.dependsOn) dependsOn.add(dep);
      if (read.duplicateOf) {
        findings.push({ code: "duplicate-load", severity: "warning", ids: [el.id, id, read.duplicateOf], message: `Floor framing ${id} duplicates ${read.duplicateOf} on the same floor and frames nothing: it carries no load here. Carry ${read.duplicateOf} instead.` });
        framing.push({ id, kind: "floor", levelId: levelOf(elements, set)?.id ?? null, members: 0, carried: false });
        continue;
      }
      if (!read.complete) findings.push({ code: "framing-incomplete", severity: "warning", ids: [el.id, id], message: `Floor framing ${id} is incomplete: the part of the floor it could not frame carries no load here, so the path is incomplete. Fix the framing's own findings first.` });
      const slab = read.floorId ? elements[read.floorId] : undefined;
      if (slab?.kind === "slab") {
        // The floor's net area: less its drawn holes and the voids of what it hosts (stairs, shafts), as the framing frames them.
        // Openings that overlap are the framing's own error, and it then has no members to carry a load.
        outlines.set(id, { outline: slab.outline, holes: planHostHoles(elements, slab) });
      }
      listedSupports.set(id, new Set(read.settings.settings.supports));
      groups.push(...groupPlies(id, "floor", floorPlies(read.members, levelZ)));
      for (const m of read.members) {
        if (m.role !== "post") continue;
        const c = m.outline.reduce((s, p) => ({ x: s.x + p.x / m.outline.length, y: s.y + p.y / m.outline.length }), { x: 0, y: 0 });
        posts.push({ kind: "post", id: m.id, label: m.key, setId: id, at: c, baseZ: levelZ + m.zBottom, topZ: levelZ + m.zTop, size: m.assembly ?? m.size, widthMm: Math.max(...m.outline.map((p) => p.x)) - Math.min(...m.outline.map((p) => p.x)), depthMm: Math.max(...m.outline.map((p) => p.y)) - Math.min(...m.outline.map((p) => p.y)) });
      }
      framing.push({ id, kind: "floor", levelId: levelOf(elements, set)?.id ?? null, members: read.members.length, carried: true });
    } else if (set && isRoofFraming(set)) {
      const read = roofFramingOf(elements, set, units);
      if (!read) continue;
      listedSupports.set(id, new Set(read.settings.settings.supports));
      for (const dep of read.dependsOn) dependsOn.add(dep);
      if (read.duplicateOf) {
        findings.push({ code: "duplicate-load", severity: "warning", ids: [el.id, id, read.duplicateOf], message: `Roof framing ${id} duplicates ${read.duplicateOf} on the same roof and frames nothing: it carries no load here. Carry ${read.duplicateOf} instead.` });
        framing.push({ id, kind: "roof", levelId: levelOf(elements, set)?.id ?? null, members: 0, carried: false });
        continue;
      }
      if (read.system === "trusses") {
        if (!read.complete) findings.push({ code: "framing-incomplete", severity: "warning", ids: [el.id, id], message: `Roof framing ${id} is incomplete: check each truss and its bearing on the listed walls or beams. Fix the framing's own findings first.` });
        for (const t of read.trusses) dependsOn.add(t.partId);
        trussSets.push({ id, fits: read.trusses });
        framing.push({ id, kind: "roof", levelId: levelOf(elements, set)?.id ?? null, members: read.trusses.length, carried: read.trusses.length > 0 });
        continue;
      }
      const roof = read.roofId ? elements[read.roofId] : undefined;
      const outline = roof ? (framedSurfaceOf(roof)?.footprint(roof, elements) ?? []) : [];
      const areas = read.areas ? new Map(read.areas.map((a) => [a.facetId, a])) : undefined;
      // The roof's net area: less its drawn holes and the voids of what it hosts (skylights), as the framing frames them.
      const holes = roof ? planHostHoles(elements, roof) : [];
      const ringsProblem = roof && holes.length > 0 && outline.length >= 3 ? areaRingsProblem(outline, holes) : null;
      if (roof && ringsProblem) {
        findings.push({ code: "roof-openings", severity: "error", ids: [el.id, id, roof.id], message: `Roof ${roof.id}'s openings can't give a net area (${ringsProblem}), so roof framing ${id} carries no load here: the path is incomplete. Make each opening separate and inside the roof.` });
        framing.push({ id, kind: "roof", levelId: levelOf(elements, set)?.id ?? null, members: 0, carried: false });
        continue;
      }
      if (!read.complete) findings.push({ code: "framing-incomplete", severity: "warning", ids: [el.id, id], message: `Roof framing ${id} is incomplete: the part of the roof it could not frame carries no load here, so the path is incomplete. Fix the framing's own findings first.` });
      outlines.set(id, { outline, holes, ...(areas ? { areas } : {}) });
      if (areas?.size) {
        const kinds = new Set<string>();
        for (const area of areas.values()) {
          const host = elements[area.hostId];
          if (!host) continue;
          if (!facetHoles.has(area.hostId)) facetHoles.set(area.hostId, planHostHoles(elements, host));
          kinds.add(host.kind === "slab" ? "floor" : "roof");
          if (host.kind === "slab") floorFacets.push([id, area.facetId, area.hostId]);
        }
        if (kinds.size > 1) mixed.add(id);
        else if (kinds.has("floor")) slopedFloors.add(id);
      } else if (roof?.kind === "slab") slopedFloors.add(id);
      const plies = roofPlies(read.members);
      groups.push(...groupPlies(id, "roof", plies));
      for (const m of read.members) {
        if (m.role !== "post") continue;
        posts.push({ kind: "post", id: m.id, label: m.key, setId: id, at: m.a, baseZ: m.zBottom ?? m.zMin, topZ: m.zTop ?? m.zMax, size: m.assembly ?? m.size, widthMm: m.widthMm, depthMm: m.depthMm });
      }
      if (read.members.some((m) => m.role === "ridge_board") && read.members.some((m) => m.role === "purlin")) findings.push({ code: "purlin-ridge-board", severity: "warning", ids: [el.id, id], message: `Roof framing ${id} has purlins and a ridge board: how much each purlin takes depends on the ties, so none is given to it here and the rafters' whole load is on their lower supports. Use a ridge beam, or work the purlins out by hand.` });
      const boards = read.members.filter((m) => m.role === "ridge_board");
      if (boards.length) ridgeBoards.set(id, boards);
      for (const board of boards) {
        const runs = read.members.filter((m) => m.role === "rafter" && m.bearsOn?.[1] === board.key && m.spanMm).map((m) => m.spanMm ?? 0);
        if (runs.length && Math.max(...runs) > 1.1 * Math.min(...runs)) findings.push({ code: "ridge-board-uneven", severity: "warning", ids: [el.id, id], message: `The rafters each side of ridge board ${board.key} have different runs, so they share their load through it and each support's reaction is not just its own side's, as taken here. structural.designRafterTies gives the reactions of a pair.` });
      }
      if (read.members.some((m) => m.role === "ridge_board")) findings.push({ code: "ridge-board-ties", severity: "warning", ids: [el.id, id], message: `Roof framing ${id} has a ridge board: each rafter's load is put on its lower support, which holds only if ties (ceiling joists or rafter ties) take the thrust. ${read.members.some((m) => m.role === "rafter_tie") ? "It has rafter ties: structural.designRafterTies gives their force." : "None are framed here."} The ties are not checked here.` });
      framing.push({ id, kind: slopedFloors.has(id) ? "floor" : "roof", levelId: levelOf(elements, set)?.id ?? null, members: read.members.length, carried: true });
    } else if (set && steel) {
      for (const dep of steel.dependsOn) dependsOn.add(dep);
      const level = levelOf(elements, set)?.id ?? null;
      const uncarried = (members = 0) => framing.push({ id, kind: steel.kind, levelId: level, members, carried: false });
      const named = steel.kind === "floor" ? "floor" : "roof";
      if (steel.duplicateOf) {
        findings.push({ code: "duplicate-load", severity: "warning", ids: [el.id, id, steel.duplicateOf], message: `Steel framing ${id} duplicates ${steel.duplicateOf} on the same ${named} and frames nothing: it carries no load here. Carry ${steel.duplicateOf} instead.` });
        uncarried();
        continue;
      }
      if (!steel.complete) findings.push({ code: "framing-incomplete", severity: "warning", ids: [el.id, id], message: `Steel framing ${id} is incomplete, so the part it could not frame carries no load here and neither does the path. ${steel.why ?? "Fix the framing's own findings first."}` });
      if (steel.trusses.length) {
        for (const t of steel.trusses) dependsOn.add(t.partId);
        trussSets.push({ id, fits: steel.trusses });
        framing.push({ id, kind: steel.kind, levelId: level, members: steel.trusses.length, carried: true });
        continue;
      }
      const host = steel.hostId ? elements[steel.hostId] : undefined;
      const outline = host?.kind === "slab" && steel.kind === "floor" ? host.outline : host ? (framedSurfaceOf(host)?.footprint(host, elements) ?? []) : [];
      const holes = host ? planHostHoles(elements, host) : [];
      const ringsProblem = holes.length > 0 && outline.length >= 3 ? areaRingsProblem(outline, holes) : null;
      if (ringsProblem || !steel.members) {
        if (ringsProblem) findings.push({ code: "roof-openings", severity: "error", ids: [el.id, id], message: `The openings in ${steel.hostId} can't give a net area (${ringsProblem}), so steel framing ${id} carries no load here: the path is incomplete. Make each opening separate and inside the ${named}.` });
        uncarried();
        continue;
      }
      const planes = steel.planes.length ? new Map(steel.planes.map((a) => [a.facetId, a])) : undefined;
      for (const a of steel.planes) { const h = elements[a.hostId]; if (h && !facetHoles.has(a.hostId)) facetHoles.set(a.hostId, planHostHoles(elements, h)); }
      outlines.set(id, { outline, holes, ...(planes ? { areas: planes } : {}) });
      listedSupports.set(id, new Set(steel.supports));
      groups.push(...groupPlies(id, steel.kind, steel.plies));
      posts.push(...steel.posts);
      if (steel.ridgeBoards.length) {
        ridgeBoards.set(id, steel.ridgeBoards);
        findings.push({ code: "ridge-board-ties", severity: "warning", ids: [el.id, id], message: `Roof framing ${id} is on ties: each rafter's load is put on its low wall, which holds only if the ties take the thrust. The roof's own checks give each tie's force.` });
      }
      framing.push({ id, kind: steel.kind, levelId: level, members: steel.members, carried: true });
    } else {
      findings.push({ code: "not-framing", severity: "error", ids: [el.id, id], message: `${id} is not a floor or roof framing set in the model, so it carries nothing. Remove it from the transfer, or frame it first.` });
    }
  }
  for (const applies of ["floor", "roof"] as const) {
    if (!framing.some((f) => (f.kind === applies || mixed.has(f.id)) && f.carried && !trussSets.some((t) => t.id === f.id))) {
      if (applies === "roof" && trussSets.length && loads.some((l) => l.applies === "roof")) findings.push({ code: "roof-loads-not-used", severity: "info", ids: [el.id], message: "The stated roof loads are carried by nothing here: the roof is trusses, which carry the reactions their supplier states." });
      continue;
    }
    const cases = applies === "floor" ? (["dead", "floor_live"] as const) : (["dead", "roof_live", "snow"] as const);
    const unset = cases.filter((c) => !loads.some((l) => l.applies === applies && l.loadCase === c));
    if (unset.length === cases.length) findings.push({ code: "no-loads", severity: "error", ids: [el.id], message: `No ${applies} load is stated: the ${applies} framing carries nothing. State the ${applies} loads with their source.` });
    else if (unset.length) findings.push({ code: "load-unset", severity: "info", ids: [el.id], message: `${unset.map((c) => c.replace("_", " ")).join(" and ")} on the ${applies} is not stated, so it is carried as nothing (not as zero by default). State it, even as 0 psf, to say so.` });
  }

  // Which group a named bearing is, for each set: a member key, its group name ("H-hole1", "hole1-trimmer-a", "G1"), or "post".
  const bySet = new Map<string, Group[]>();
  for (const g of groups) (bySet.get(g.setId) ?? bySet.set(g.setId, []).get(g.setId) as Group[]).push(g);
  const postsBySet = new Map<string, PostNode[]>();
  for (const p of posts) (postsBySet.get(p.setId) ?? postsBySet.set(p.setId, []).get(p.setId) as PostNode[]).push(p);
  const nameMatches = (g: Group, name: string): boolean =>
    g.beam === name || g.keys.some((k) => k === name || k.startsWith(`${name}:`) || (k.startsWith(name) && /^[0-9-]/.test(k.slice(name.length)))) ||
    (name === `H-${g.openingId ?? "\u0000"}` && g.role === "header") || (g.role === "girder" && g.girderId === name) || (g.role === name && name === "ridge_beam");
  // Distance to the piece itself, not its line: collinear pieces of one girder or ridge are told apart by where they are.
  const distToGroup = (g: Group, p: Vec2) => {
    const o = onSegment(g.p0, g.p1, p);
    const past = o.s < 0 ? -o.s : o.s > o.length ? o.s - o.length : 0;
    return Math.hypot(o.off, past);
  };
  const walls = wallIndex(elements);
  const wallNodes = new Map<string, WallNode>();
  const wallSets = framingSetsByWall(elements);
  const wallNode = (id: string): WallNode | null => {
    const had = wallNodes.get(id);
    if (had) return had;
    const w = elements[id];
    const geom = walls.byId.get(id);
    if (!geom || w?.kind !== "wall") return null;
    const openings = openingsOf(elements, w).map((o) => ({ id: o.id, label: o.mark || o.id, u0: o.centerMm - o.widthMm / 2, u1: o.centerMm + o.widthMm / 2 }));
    for (const o of openings) dependsOn.add(o.id);
    dependsOn.add(id);
    const at = elements[id];
    const corner = at?.kind === "wall" ? wallCornerReach(elements, at) : { start: 0, end: 0, met: [] };
    for (const other of corner.met) dependsOn.add(other);
    const set = wallSets.get(id)?.[0];
    const framed = set ? wallFramingOf(elements, set, units) : null;
    if (framed) dependsOn.add(framed.framingId);
    const packs = (framed?.settings.settings.packs ?? []).flatMap((p) => {
      const studs = framed?.members.filter((m) => m.role === "pack_stud" && m.key.startsWith(`pack-${p.id}-`)) ?? [];
      return studs.length ? [{ id: p.id, label: `${p.id} (${studs.length}-${studs[0]?.size})`, u0: Math.min(...studs.map((m) => m.u0)), u1: Math.max(...studs.map((m) => m.u1)) }] : [];
    });
    // The studs under a beam pocket are a pack too: what the beam brings goes down them.
    for (const p of framed?.settings.settings.details?.pockets ?? []) {
      const studs = framed?.members.filter((m) => m.role === "pocket_stud" && m.key.startsWith(`pocket-${p.id}-`) && /-\d+$/.test(m.key)) ?? [];
      if (studs.length) packs.push({ id: `pocket-${p.id}`, label: `under pocket ${p.id} (${studs.length}-${studs[0]?.size})`, u0: Math.min(...studs.map((m) => m.u0)), u1: Math.max(...studs.map((m) => m.u1)) });
    }
    const node: WallNode = { kind: "wall", ...(packs.length ? { packs } : {}), reach: [corner.start, corner.end], id, label: id, levelId: geom.levelId, a: geom.a, b: geom.b, baseZ: geom.baseZ, topZ: geom.topZ, thicknessMm: geom.thickness, openings };
    wallNodes.set(id, node);
    return node;
  };
  const supports = frameSupportsOf({ elements });

  const modeled = carryingMembers({
    elements, supports, walls: walls.grid, dependsOn,
    wallDetails(id) {
      const set = wallSets.get(id)?.[0];
      const framed = set && wallFramingOf(elements, set, units);
      if (set) dependsOn.add(set.id);
      for (const dep of framed?.dependsOn ?? []) dependsOn.add(dep);
      const settings = framed?.settings.settings;
      const pockets = (settings?.details?.pockets ?? []).map(p => ({
        ...p, framed: !!wallNode(id)?.packs?.some(pack => pack.id === `pocket-${p.id}`),
      }));
      return { bearing: settings?.bearing !== "non_bearing", pockets };
    },
    pocketError(beam, wall, pocket, at, off) {
      const why = `${beam} is ${len(Math.abs(off))} ${off > 0 ? "above" : "below"} pocket ${pocket} in wall ${wall}`;
      findings.push({ code: "pocket-height", severity: "error", ids: [el.id, beam, wall], at, message: `${why}. Set the pocket bearing at the underside of the beam.` });
      return why;
    },
  });
  const namedTarget = (src: string, id: string): Target => modeled.compatible(src, id)
    ? modeled.target(id) : { kind: "missing", why: `${id} is in another structure or phase` };

  // Local names (ridge, girder, post, purlin) must stay inside their framing set.
  // A remote model element can take a reaction only when explicitly listed.
  const modelSupport = (setId: string, id: string) => listedSupports.get(setId)?.has(id) ? elements[id] : undefined;

  const targetOf = (g: Group, end: 0 | 1, at: Vec2): { target: Target; via: TransferVia; centre: [Vec2, Vec2] | null; allToA?: boolean } => {
    const name = g.bearsOn[end];
    const support = g.ends[end];
    const via: TransferVia = support === "hung" ? "hung" : "bearing";
    if (support === "missing" || (g.set === "roof" && name === "nothing")) return { target: { kind: "missing", why: "the framing found nothing under this end" }, via, centre: null };
    if (support === "post") {
      const near = (postsBySet.get(g.setId) ?? []).map((p) => ({ p, d: Math.hypot(p.at.x - at.x, p.at.y - at.y) })).sort((a, b) => a.d - b.d)[0];
      return near && near.d < 300 ? { target: { kind: "node", id: near.p.id }, via: "post", centre: [near.p.at, { x: near.p.at.x + 1, y: near.p.at.y }] } : { target: { kind: "missing", why: "no post of its framing set is under this end" }, via, centre: null };
    }
    const named = modelSupport(g.setId, name);
    if (named?.kind === "wall") {
      const node = wallNode(name);
      return node ? { target: { kind: "node", id: name }, via, centre: [node.a, node.b] } : { target: { kind: "missing", why: `wall ${name} is not a straight wall on a line` }, via, centre: null };
    }
    if (named?.kind === "beam" || named?.kind === "column") {
      dependsOn.add(name);
      return { target: namedTarget(g.setId, name), via, centre: named.kind === "beam" ? [named.start, named.end] : null };
    }
    if (named?.kind === "component" && supports.footings.some((f) => f.id === name)) {
      dependsOn.add(name);
      return { target: { kind: "foundation", id: name }, via, centre: null };
    }
    if (named) return { target: { kind: "missing", why: `it names ${name}, a ${named.kind}, which carries no load in this transfer` }, via, centre: null };
    const keyed = (postsBySet.get(g.setId) ?? []).find((p) => p.label === name);
    if (keyed) return { target: { kind: "node", id: keyed.id }, via: "post", centre: [keyed.at, { x: keyed.at.x + 1, y: keyed.at.y }] };
    const cands = (bySet.get(g.setId) ?? []).filter((c) => c !== g && nameMatches(c, name)).map((c) => ({ c, d: distToGroup(c, at) })).sort((a, b) => a.d - b.d);
    const best = cands[0];
    const board = best ? undefined : ridgeBoards.get(g.setId)?.find((m) => m.key === name);
    // A ridge board carries nothing: the two rafters lean on each other through it.
    if (board) return { target: { kind: "node", id: `${g.setId}~${name}` }, via: "ridge_board", centre: [board.a, board.b], allToA: true };
    if (!best) return { target: { kind: "missing", why: `it names ${name}, which is not a member of ${g.setId}` }, via, centre: null };
    return { target: { kind: "node", id: best.c.id }, via, centre: [best.c.p0, best.c.p1] };
  };

  // Spans: bearing centres, net tributary areas.
  const spans: SpanNode[] = [];
  const areas = new Map<string, number>();
  const groupById0 = new Map(groups.map((g) => [g.id, g]));
  // First where each member bears and how far along it its tributary strip reaches; then the strips.
  interface Pre {
    readonly g: Group; readonly d: Vec2; readonly n: Vec2; readonly s1: number; readonly c: number; readonly sMin: number;
    readonly t0: ReturnType<typeof targetOf>; readonly t1: ReturnType<typeof targetOf>; readonly ridgeBoard: boolean;
    readonly sa: number; readonly sb: number; s0r: number; s1r: number;
  }
  const pres: Pre[] = groups.map((g) => {
    const d = unit(sub(g.p1, g.p0));
    const n = { x: -d.y, y: d.x };
    const s1 = dot(sub(g.p1, g.p0), d);
    const t0 = targetOf(g, 0, g.p0);
    const t1 = targetOf(g, 1, g.p1);
    const ridgeBoard = t1.allToA === true;
    // A girder may sit on just part of a wall or share a post. Its seat centre
    // comes from the layout, even when the support axis falls outside the cut.
    const sa = g.bearAtMm?.[0] ?? (t0.centre ? bearingPoint(g.p0, d, 0, s1, t0.centre[0], t0.centre[1]) : 0);
    const sb = g.bearAtMm?.[1] ?? (ridgeBoard || !t1.centre ? s1 : bearingPoint(g.p0, d, 0, s1, t1.centre[0], t1.centre[1]));
    return { g, d, n, s1, c: dot(g.p0, n), sMin: dot(g.p0, d), t0, t1, ridgeBoard, sa, sb, s0r: 0, s1r: s1 };
  });
  const parallel = (a: Pre, b: Pre) => Math.abs(a.d.x * b.d.y - a.d.y * b.d.x) <= 0.02;
  /** Roofs framed together overlap in plan, and strips run on past a hip: only rafters of one plane share its area. */
  const sameLayer = (a: Pre, b: Pre) => !outlines.get(a.g.setId)?.areas || a.g.facetId === b.g.facetId;
  /** Where a rafter of a roof read by its planes ends on a hip, valley or ridge, its plane's own edge ends its load. */
  const atPlaneEdge = (p: Pre, t: Pre["t0"]) => !!outlines.get(p.g.setId)?.areas && t.target.kind === "node" && (t.allToA === true || ["hip_rafter", "valley_rafter", "valley_plate", "ridge_beam"].includes(groupById0.get(t.target.id)?.role ?? ""));
  const areaMember = (p: Pre) => (p.g.set === "floor" ? FLOOR_AREA_ROLES : ROOF_AREA_ROLES).has(p.g.role);
  const bySetPre = new Map<string, Pre[]>();
  for (const p of pres) if (areaMember(p)) (bySetPre.get(p.g.setId) ?? bySetPre.set(p.g.setId, []).get(p.g.setId) as Pre[]).push(p);
  // Along the member: to the bearing centre where it bears on another member (a girder, header or ridge) or where a
  // member continues past its wall; else on to the floor's or roof's edge (eaves, rims), which the outline clips.
  for (const p of bySetPre.values()) {
    for (const x of p) {
      const continues = (end: 0 | 1) => p.some((o) => {
        if (o === x || !parallel(o, x) || !sameLayer(o, x) || Math.abs(dot(o.g.p0, x.n) - x.c) > (o.g.widthMm + x.g.widthMm) / 2 + PLAN_SLACK_MM) return false;
        const os0 = Math.min(dot(o.g.p0, x.d), dot(o.g.p1, x.d)) - x.sMin;
        const os1 = Math.max(dot(o.g.p0, x.d), dot(o.g.p1, x.d)) - x.sMin;
        return end === 0 ? os1 <= 300 && os0 < 0 : os0 >= x.s1 - 300 && os1 > x.s1;
      });
      const reach = (end: 0 | 1, t: Pre["t0"]): number => {
        const free = end === 0 ? -1e7 : x.s1 + 1e7;
        if (x.g.overhang?.[end] || atPlaneEdge(x, t)) return free;
        if (!t.centre) return t.target.kind === "missing" ? (end === 0 ? 0 : x.s1) : free;
        const centre = bearingPoint(x.g.p0, x.d, -1e7, x.s1 + 1e7, t.centre[0], t.centre[1]);
        return t.allToA || (t.target.kind === "node" && groupById0.has(t.target.id)) || continues(end) ? centre : free;
      };
      x.s0r = reach(0, x.t0);
      x.s1r = reach(1, x.t1);
    }
  }
  for (const pre of pres) {
    const { g, d, n, s1, t0, t1, ridgeBoard, sa, sb, c, sMin } = pre;
    const a = along(g.p0, d, sa);
    const b = along(g.p0, d, sb);
    let own: CaseForces = NO_FORCE;
    let ownAt = (sb - sa) / 2;
    const pieces: { from: number; to: number; area: number; load: CaseForces }[] = [];
    let loaded: readonly [number, number] | undefined;
    const shape = outlines.get(g.setId);
    const mine = shape?.areas?.get(g.facetId ?? "");
    const family = mine ? (elements[mine.hostId]?.kind === "slab" ? "floor" : "roof") : slopedFloors.has(g.setId) ? "floor" : g.set;
    if (areaMember(pre) && shape && shape.outline.length >= 3) {
      // Piecewise along the member: on each stretch, half way to the nearest parallel member each side whose own strip
      // covers that stretch (a trimmer beside a hole reaches the tails beyond it, not the far trimmer).
      const lo0 = sMin + pre.s0r;
      const hi0 = sMin + pre.s1r;
      const others = (bySetPre.get(g.setId) ?? []).filter((o) => o !== pre && parallel(o, pre) && sameLayer(o, pre)).map((o) => {
        const e0 = dot(along(o.g.p0, o.d, o.s0r), d);
        const e1 = dot(along(o.g.p0, o.d, o.s1r), d);
        return { c: dot(o.g.p0, n), s0: Math.min(e0, e1), s1: Math.max(e0, e1) };
      }).filter((o) => o.s1 > lo0 && o.s0 < hi0);
      const cuts = [...new Set([lo0, hi0, ...[...others.flatMap((o) => [o.s0, o.s1]), ...(g.overhang ? [sa, sb, ...(g.between ?? []).map((x) => x.atMm)].map((s) => sMin + s) : [])].filter((v) => v > lo0 && v < hi0)])].sort((x, y) => x - y);
      // The plane's own part of a roof framed with others, and what of it lies under another roof: that keeps its dead load only.
      const qa = q(family);
      const holes = mine ? facetHoles.get(mine.hostId) ?? [] : shape.holes;
      const cutBy = (ring: readonly Vec2[]) => holes.flatMap((h) => { const c = clipPolygonToConvex(ring, signedPolygonArea(h) < 0 ? [...h].reverse() : h); return c.length > 2 ? [c] : []; });
      const parts = mine
        ? [...mine.loaded.map((ring) => ({ ring, holes: cutBy(ring), q: qa, counts: true, weight: 1 })), ...mine.covered.map((ring) => ({ ring, holes: cutBy(ring), q: { ...NO_FORCE, dead: qa.dead }, counts: false, weight: coveredWeight(qa) }))]
        : [{ ring: shape.outline, holes: shape.holes, q: qa, counts: true, weight: 1 }];
      let area = 0;
      let moment = 0;
      let weight = 0;
      let total: CaseForces = NO_FORCE;
      for (let i = 0; i + 1 < cuts.length; i++) {
        const u = cuts[i] as number;
        const v = cuts[i + 1] as number;
        if (v - u < 1) continue;
        const m = (u + v) / 2;
        let lo = -Infinity;
        let hi = Infinity;
        for (const o of others) {
          if (m < o.s0 || m > o.s1) continue;
          if (o.c > c + 1 && o.c < hi) hi = o.c;
          if (o.c < c - 1 && o.c > lo) lo = o.c;
        }
        const tLo = Number.isFinite(lo) ? (c + lo) / 2 : c - 1e7;
        const tHi = Number.isFinite(hi) ? (c + hi) / 2 : c + 1e7;
        const strip = (poly: readonly Vec2[]) => areaMoment(inStrip(poly, d, n, u, v, tLo, tHi));
        for (const part of parts) {
          const whole = strip(part.ring);
          let net = whole.area;
          if (part.counts) area += whole.area;
          moment += part.weight * whole.area * dot({ x: whole.cx, y: whole.cy }, d);
          weight += part.weight * whole.area;
          for (const h of part.holes) {
            const cut = strip(h);
            if (part.counts) area -= cut.area;
            net -= cut.area;
            moment -= part.weight * cut.area * dot({ x: cut.cx, y: cut.cy }, d);
            weight -= part.weight * cut.area;
          }
          // Where the stretch's area really is along the member: the strip runs on past the roof's edge, and is clipped to it.
          if (net > 1) {
            const ring = inStrip(part.ring, d, n, u, v, tLo, tHi);
            const at = ring.map((p) => dot(p, d) - sMin - sa);
            const load = scaleForces(part.q, net);
            total = addForces(total, load);
            // Beside a floor's angled edge the strip narrows along the member: short stretches keep the load where it is.
            const wide = ring.map((p) => dot(p, n));
            const [f0, f1] = [Math.min(...at), Math.max(...at)];
            if (part.counts) loaded = [Math.min(loaded?.[0] ?? f0, f0), Math.max(loaded?.[1] ?? f1, f1)];
            if (g.set === "floor" && whole.area < (f1 - f0) * (Math.max(...wide) - Math.min(...wide)) * 0.99) {
              const steps = Math.max(1, Math.ceil((f1 - f0) / TAPER_STEP_MM));
              for (let k = 0; k < steps; k++) {
                const [f, t] = [f0 + ((f1 - f0) * k) / steps, f0 + ((f1 - f0) * (k + 1)) / steps];
                const within = (poly: readonly Vec2[]) => areaMoment(inStrip(poly, d, n, sMin + sa + f, sMin + sa + t, tLo, tHi)).area;
                const step = within(part.ring) - part.holes.reduce((sum, h) => sum + within(h), 0);
                if (step > 1) pieces.push({ area: step, from: f, to: t, load: scaleForces(part.q, step) });
              }
              continue;
            }
            // At a valley or hip the plane's edge is askew: what lies past the end is on the end.
            const [lo1, hi1] = [atPlaneEdge(pre, t0) ? 0 : -Infinity, atPlaneEdge(pre, t1) ? sb - sa : Infinity];
            const from = Math.min(Math.max(f0, lo1), hi1 - 1);
            pieces.push({ area: part.counts ? net : 0, from, to: Math.max(from + 1, Math.min(f1, hi1)), load });
          }
        }
      }
      if (weight > 1) {
        areas.set(g.id, area);
        own = mine ? total : scaleForces(qa, area);
        // Beside a valley, hip or ridge the strip runs askew past a short jack's end: the deck there bears on that member, at the jack's end.
        const centre = moment / weight - sMin - sa;
        ownAt = Math.min(Math.max(centre, atPlaneEdge(pre, t0) ? 0 : -Infinity), atPlaneEdge(pre, t1) ? sb - sa : Infinity);
      }
    }
    spans.push({
      kind: "span", id: g.id, label: g.label, setId: g.setId, role: g.role, a, b, baseZ: g.baseZ, topZ: g.topZ,
      supports: [t0.target, ridgeBoard ? t0.target : t1.target], vias: [t0.via, t1.via], ownLoad: own, ownAt, loadIds: TRANSFER_CASES.some((k) => own[k] !== 0) ? loadIds(family) : [],
      ...(ridgeBoard ? { allToA: true } : {}), ...(CONCENTRATED_ROLES.has(g.role) ? { concentrated: true } : {}),
      keys: g.keys, widthMm: g.widthMm, ...(loaded ? { loaded } : {}), ...(pieces.length ? { ownPieces: pieces } : {}),
      ...(g.overhang ? { overhang: [g.overhang[0] ? sa : 0, g.overhang[1] ? s1 - sb : 0] as const } : {}),
      ...((g.between ?? g.overhang) && !ridgeBoard ? { continuous: { pieces, between: (g.between ?? []).map((b) => {
        // A floor joist can run over a girder of its own framing: found by name where it crosses, as an end's support is.
        if (g.set === "floor") {
          const under = targetOf({ ...g, bearsOn: [b.on, b.on], ends: ["bearing", "bearing"] }, 0, along(g.p0, d, b.atMm));
          return { station: b.atMm - sa, target: under.target, via: under.via };
        }
        const named = modelSupport(g.setId, b.on);
        // A purlin, or a rafter under a valley plate: a member of the same framing.
        const at = along(g.p0, d, b.atMm);
        const member = named ? undefined : (bySet.get(g.setId) ?? []).filter((c) => c !== g && nameMatches(c, b.on)).sort((x, y) => distToGroup(x, at) - distToGroup(y, at))[0];
        if (member) return { station: b.atMm - sa, target: { kind: "node", id: member.id }, via: "bearing" as TransferVia };
        const target: Target = named?.kind === "wall" && wallNode(b.on) ? { kind: "node", id: b.on } : named?.kind === "beam" ? namedTarget(g.setId, b.on) : { kind: "missing", why: `it names ${b.on}, which carries no load in this transfer` };
        if (named) dependsOn.add(b.on);
        return { station: b.atMm - sa, target, via: "bearing" as TransferVia };
      }) } } : {}),
    });
  }

  const spanGrid = new Grid<SpanNode>(4000);
  for (const s of spans) {
    const g = groups.find((x) => x.id === s.id) as Group;
    const corners = g.footprints.flat();
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    spanGrid.add(s, { x: Math.min(...xs) - DECK_SPREAD_MM, y: Math.min(...ys) - DECK_SPREAD_MM }, { x: Math.max(...xs) + DECK_SPREAD_MM, y: Math.max(...ys) + DECK_SPREAD_MM });
  }
  const groupById = new Map(groups.map((g) => [g.id, g]));
  /** A member with a deck on it, which spreads a load between it and the next one. */
  const deckedSpan = (s: SpanNode) => (groupById.get(s.id)?.set === "floor" ? FLOOR_AREA_ROLES : ROOF_AREA_ROLES).has(s.role);
  /** A member's top at a point: a rafter's is on its slope. */
  const topAt = (s: SpanNode, at: Vec2): number => { const top = groupById.get(s.id)?.top; return top ? planeZ(top, at) : s.topZ; };
  /** Whether a member's own floor or roof has deck at a point: inside its edge and in none of its openings. */
  const deckAt = (s: SpanNode, at: Vec2): boolean => {
    const g = groupById.get(s.id) as Group;
    const shape = outlines.get(g.setId);
    if (!shape) return false;
    // In a joined roof each plane has its own host, with that host's openings.
    const mine = shape.areas?.get(g.facetId ?? "");
    const rings = mine ? [...mine.loaded, ...mine.covered] : [shape.outline];
    const holes = mine ? facetHoles.get(mine.hostId) ?? [] : shape.holes;
    return rings.some((r) => pointInPolygon(at, r, PLAN_SLACK_MM)) && !holes.some((h) => pointInPolygon(at, h, 0));
  };
  /** The member of `zone` right under a point, or the two either side where there is deck to spread the load, with each one's share. */
  const membersUnder = (zone: readonly SpanNode[], at: Vec2): { readonly s: SpanNode; readonly share: number; readonly via: TransferVia }[] => {
    for (const s of zone) {
      const g = groupById.get(s.id) as Group;
      // A skew cut can put empty space inside the group's box. Keep each ply's actual ends and edges.
      if (g.footprints.some((ring) => pointInPolygon(at, ring, PLAN_SLACK_MM))) return [{ s, share: 1, via: "through_floor" }];
    }
    let left: { s: SpanNode; d: number } | null = null;
    let right: { s: SpanNode; d: number } | null = null;
    for (const s of zone) {
      if (!deckedSpan(s)) continue;
      const g = groupById.get(s.id) as Group;
      const d = unit(sub(g.p1, g.p0));
      const o = onSegment(g.p0, g.p1, at);
      if (o.s < 0 || o.s > o.length || o.off > DECK_SPREAD_MM) continue;
      const side = (at.x - g.p0.x) * -d.y + (at.y - g.p0.y) * d.x;
      if (side >= 0 && (!left || o.off < left.d)) left = { s, d: o.off };
      if (side < 0 && (!right || o.off < right.d)) right = { s, d: o.off };
    }
    // Over an opening nothing takes the load to the members either side of it.
    if (!left || !right || !deckAt(left.s, at) || !deckAt(right.s, at)) return [];
    const total = left.d + right.d;
    return [{ s: left.s, share: right.d / total, via: "deck_spread" }, { s: right.s, share: left.d / total, via: "deck_spread" }];
  };

  const below: BelowResolver = (node, at) => {
    // A wall that follows a roof's slope, such as a dormer's cheek, stands at its own height at each point.
    const own = node.kind === "wall" ? walls.byId.get(node.id) : undefined;
    const z = own?.baseAt ? own.baseAt(onSegment(own.a, own.b, at).s) : node.baseZ;
    const src = node.kind === "post" && !elements[node.id] ? node.setId : node.id;
    // A wall under it.
    let best: { w: WallGeom; gap: number } | null = null;
    for (const w of walls.grid.at(at)) {
      if (!modeled.compatible(src, w.id)) continue;
      const gap = z - w.topZ;
      if (gap < -PLAN_SLACK_MM || gap > FLOOR_ZONE_MM) continue;
      const o = onSegment(w.a, w.b, at);
      if (o.off > w.thickness / 2 + PLAN_SLACK_MM || o.s < -PLAN_SLACK_MM || o.s > o.length + PLAN_SLACK_MM) continue;
      if (!best || gap < best.gap) best = { w, gap };
    }
    // A wall, floor or footing can be within the floor zone but under the beam carrying this load.
    if (!best || best.gap > PLAN_SLACK_MM) {
      const touching = modeled.below(src, at, z, Math.min(50, best?.gap ?? 50));
      if (touching) return [{ ...touching, share: 1, via: "bearing" }];
    }
    if (best && wallNode(best.w.id)) return [{ target: { kind: "node", id: best.w.id }, share: 1, via: best.gap > PLAN_SLACK_MM ? "through_floor" : "bearing" }];
    // A floor member under it, or the two either side.
    const zone = spanGrid.at(at).filter((s) => z - topAt(s, at) >= -PLAN_SLACK_MM && z - topAt(s, at) <= FLOOR_ZONE_MM && s.setId !== (node.kind === "post" ? node.setId : "") && modeled.compatible(src, s.setId));
    const under = membersUnder(zone, at);
    if (under.length) return under.map((u) => ({ target: { kind: "node", id: u.s.id } as Target, share: u.share, via: u.via }));
    // A footing under it.
    const pads = modeled.padsAt(src, at, z);
    if (pads.length) {
      for (const p of pads) dependsOn.add(p.id);
      return pads.map((p) => ({ target: { kind: "foundation", id: p.id } as Target, share: 1 / pads.length, via: "bearing" as TransferVia }));
    }
    const lower = modeled.below(src, at, z, FLOOR_ZONE_MM);
    return lower ? [{ ...lower, share: 1, via: "bearing" }] : [];
  };

  const foundationLabels = new Map(supports.footings.map((f) => [f.id, f.label || f.id]));
  const handoffLabels = new Map<string, string>();
  for (const id of dependsOn) if (elements[id]?.kind === "beam" || elements[id]?.kind === "column") handoffLabels.set(id, id);
  for (const t of trussSets) {
    const mine: TrussNode[] = [];
    for (const fit of t.fits) {
      const r = trussNodeOf(fit, t.id, (id) => {
        const target = id ? elements[id] : undefined;
        if (id && target?.kind === "wall" && wallNode(id)) return { kind: "node", id };
        if (id && target?.kind === "beam") return namedTarget(t.id, id);
        return { kind: "missing", why: "the roof framing found no listed wall or beam under this truss bearing" };
      }, units);
      for (const f of r.findings) findings.push({ ...f, ids: [el.id, t.id, fit.partId], ...(fit.bearings[0] ? { at: fit.bearings[0].at, z: fit.bearings[0].zMm } : {}) });
      if (r.node) mine.push(r.node);
    }
    const differ = trussCasesDiffer(mine, t.fits);
    if (differ) findings.push({ code: "truss-case-missing", severity: "warning", ids: [el.id, t.id], message: `In roof framing ${t.id}, ${differ}: check they were designed for the same roof.` });
    trusses.push(...mine);
  }
  const added: AddedLoad[] = [];
  for (const l of settings.added) {
    // A point load on framing: a chimney, a tank, a unit on the roof. It is on the member under it, or shared by the two either side.
    if (l.x_mm !== undefined && l.y_mm !== undefined) {
      const at = { x: l.x_mm, y: l.y_mm };
      const under = seen.has(l.on) ? membersUnder(spanGrid.at(at).filter((s) => s.setId === l.on), at) : [];
      if (!under.length) {
        findings.push({ code: "added-load", severity: "error", ids: [el.id, ...(elements[l.on] ? [l.on] : [])], at, message: seen.has(l.on) ? `Added load ${l.id} at (${len(at.x)}, ${len(at.y)}) is on no member of ${l.on}, nor on deck between two: it is not carried.` : `Added load ${l.id} is on ${l.on}, which is not framing this transfer carries: it is not carried.` });
        continue;
      }
      for (const u of under) added.push({ id: l.id, label: `added load ${l.id}`, at, z: topAt(u.s, at), target: { kind: "node", id: u.s.id }, load: byCase((c) => (c === l.case ? (l.lb ?? 0) * LBF * u.share * (l.case === "wind_up" ? -1 : 1) : 0)), concentrated: true });
      continue;
    }
    const node = elements[l.on]?.kind === "wall" ? wallNode(l.on) : null;
    if (!node) {
      findings.push({ code: "added-load", severity: "error", ids: [el.id, ...(elements[l.on] ? [l.on] : [])], message: `Added load ${l.id} is on ${l.on}, which is not a straight wall in the model: it is not carried.` });
      continue;
    }
    const length = Math.hypot(node.b.x - node.a.x, node.b.y - node.a.y);
    const at = (s: number): Vec2 => ({ x: node.a.x + ((node.b.x - node.a.x) * s) / length, y: node.a.y + ((node.b.y - node.a.y) * s) / length });
    const sign = l.case === "wind_up" ? -1 : 1;
    const put = (k: string, s: number, n: number, concentrated: boolean) => added.push({ id: k, label: `added load ${l.id}`, at: at(s), z: node.topZ, target: { kind: "node", id: l.on }, load: byCase((c) => (c === l.case ? n * sign : 0)), concentrated });
    const [from, to] = [Math.max(l.from_mm ?? 0, 0), Math.min(l.to_mm ?? length, length)];
    if ((l.at_mm !== undefined && (l.at_mm < 0 || l.at_mm > length)) || (l.from_mm ?? 0) < 0 || (l.to_mm ?? 0) > length + 1 || to <= from) {
      findings.push({ code: "added-load", severity: "error", ids: [el.id, l.on], message: `Added load ${l.id} is past the ends of wall ${l.on} (${len(length)} long): it is not carried.` });
      continue;
    }
    if (l.lb !== undefined) { put(l.id, l.at_mm ?? 0, l.lb * LBF, true); continue; }
    // A line load as short even stretches, cut at the openings so each opening's part goes to its own jambs.
    const cuts = [...new Set([from, to, ...node.openings.flatMap((o) => [o.u0, o.u1]).filter((u) => u > from && u < to)])].sort((x, y) => x - y);
    cuts.slice(1).forEach((hi, i) => {
      const lo = cuts[i] as number;
      const n = Math.max(1, Math.ceil((hi - lo) / ADDED_LOAD_STEP_MM));
      for (let k = 0; k < n; k++) put(l.id, lo + ((k + 0.5) * (hi - lo)) / n, (((l.plf ?? 0) * LBF) / 304.8) * ((hi - lo) / n), false);
    });
  }

  // A steel wall designed from this path states its own weight with its other loads: it goes down from there once.
  const weights: { readonly wall: string; readonly psf: number; readonly source: string }[] = [];
  for (const [wallId, framed] of cfsWallFramingIndex(elements)) {
    const set = elements[framed.setIds[0] ?? ""];
    const down = set ? readCfsWallSettings(set).settings.design?.takedown : undefined;
    const wall = elements[wallId];
    if (!set || down?.path !== el.id || !down.ownWeight || wall?.kind !== "wall") continue;
    dependsOn.add(set.id);
    const node = wallNode(wallId);
    if (!node) continue;
    weights.push({ wall: wallId, psf: down.ownWeight.psf, source: down.ownWeight.source });
    const again = settings.added.filter((l) => l.on === wallId && l.case === "dead" && l.plf !== undefined && !l.not_own_weight);
    if (again.length) findings.push({ code: "wall-weight-twice", severity: "error", ids: [el.id, wallId], message: `Wall ${wallId} states its own weight, and dead load ${again.map((l) => l.id).join(", ")} runs along it too, so its weight may be in twice. Take it out, or say that it is something else (notOwnWeight).` });
    const length = Math.hypot(node.b.x - node.a.x, node.b.y - node.a.y);
    const clear = openingsOf(elements, wall).map((o) => ({ u0: o.centerMm - o.widthMm / 2, u1: o.centerMm + o.widthMm / 2, heightMm: o.heightMm }));
    const cuts = [...new Set([0, length, ...clear.flatMap((o) => [o.u0, o.u1]).filter((u) => u > 0 && u < length)])].sort((x, y) => x - y);
    cuts.slice(1).forEach((hi, i) => {
      const lo = cuts[i] as number;
      const n = Math.max(1, Math.ceil((hi - lo) / ADDED_LOAD_STEP_MM));
      const open = clear.find((o) => (lo + hi) / 2 > o.u0 && (lo + hi) / 2 < o.u1);
      const dead = (down.ownWeight?.psf ?? 0) * PSF * Math.max(0, node.topZ - node.baseZ - (open?.heightMm ?? 0)) * ((hi - lo) / n);
      for (let k = 0; dead > 0 && k < n; k++) {
        const s = (lo + ((k + 0.5) * (hi - lo)) / n) / length;
        added.push({ id: ownWeightId(wallId), label: `own weight of wall ${wallId}`, at: { x: node.a.x + (node.b.x - node.a.x) * s, y: node.a.y + (node.b.y - node.a.y) * s }, z: node.topZ, target: { kind: "node", id: wallId }, load: { ...NO_FORCE, dead }, concentrated: false });
      }
    });
  }

  // A girder that ends in a framed pocket: its underside against the pocket's bearing.
  for (const s of spans) s.supports.forEach((t, end) => {
    const wall = t.kind === "node" ? wallNodes.get(t.id) : undefined;
    const set = wall ? wallSets.get(wall.id)?.[0] : undefined;
    if (!wall || !set || !CONCENTRATED_ROLES.has(s.role)) return;
    const at = onSegment(wall.a, wall.b, end ? s.b : s.a).s;
    for (const p of wallFramingOf(elements, set, units)?.settings.settings.details?.pockets ?? []) {
      const off = s.baseZ - (wall.baseZ + p.bearingMm);
      if (Math.abs(at - p.atMm) <= p.widthMm / 2 + PLAN_SLACK_MM && Math.abs(off) > POCKET_FIT_MM) findings.push({ code: "pocket-height", severity: "error", ids: [el.id, wall.id, s.id], message: `${s.label} is ${len(Math.abs(off))} ${off > 0 ? "above" : "below"} the bearing of pocket ${p.id} in wall ${wall.id}: it doesn't sit on the studs under it. Set the pocket's bearing to the beam's underside.` });
    }
  });

  const members = modeled.drain();
  const member = (id: string) => modeled.drain().get(id);
  const nodes: TransferNode[] = [...spans, ...posts, ...trusses, ...members.values()];
  const graph = { nodes, added, foundations: foundationLabels, handoffs: handoffLabels, below, member, wall: (id: string) => wallNode(id) };
  const result = solveTransfer(graph, { force, length: len });

  for (const n of members.values()) {
    if (n.kind === "span") spans.push(n);
    else posts.push(n);
  }

  // Solving discovers additional carrying beams below walls and posts.
  // Include these in the pattern check, reusing the same resolver.
  const heaviest = takesPatterns(spans) ? solveTransfer(graph, { force, length: len }, true) : result;

  // Reuse geometry, never the original gravity forces, for an independent load case.
  // Supplier reactions arrive through the stated bearings below exactly once.
  const path: TransferPath = {
    areas, dependsOn, below, wall: (id) => wallNode(id), addedUplift: added.filter((a) => a.load.wind_up !== 0),
    loaded(own) {
      return spans.map((n): SpanNode => {
        const ownLoad = n.role === "carrying_beam" ? NO_FORCE : own(n);
        const area = areas.get(n.id) ?? 0;
        const pieces = n.ownPieces?.map((p) => ({ ...p, load: area ? scaleForces(ownLoad, (p.area ?? 0) / area) : NO_FORCE }));
        return { ...n, ownLoad, ownPieces: pieces, ...(n.continuous ? { continuous: { ...n.continuous, pieces: pieces ?? [] } } : {}) };
      });
    },
    solve(own, applied = []) {
      const reactions = applied.map((l) => ({ id: l.from, label: l.from, at: l.at, z: l.z, target: l.to, load: l.load, concentrated: false }));
      return solveTransfer({ nodes: [...path.loaded(own), ...posts], added: reactions, foundations: foundationLabels, handoffs: handoffLabels, below, member, wall: (id) => wallNode(id) }, { force, length: len });
    },
  };

  // Signatures: what was reviewed. Geometry, loads and the supports each loaded member was found to bear on.
  const terminals = terminalGeometry(elements, supports, result, members.keys());
  const geometry = digest(JSON.stringify([
    spans.map((s) => [s.id, r1(s.a.x), r1(s.a.y), r1(s.b.x), r1(s.b.y), r1(s.baseZ), Math.round((areas.get(s.id) ?? 0) / 100), r1(s.ownAt), s.supports.map((t) => (t.kind === "missing" ? "missing" : t.id)),
      ...(s.seats ? [s.seats.map(p => [r1(p.at.x), r1(p.at.y), r1(p.z)])] : []),
      ...(s.continuous?.between.length ? [s.continuous.between.map(m => [r1(m.station), m.target, m.at, m.z])] : [])]),
    [...wallNodes.values()].map((w) => [w.id, r1(w.a.x), r1(w.a.y), r1(w.b.x), r1(w.b.y), r1(w.baseZ), r1(w.topZ), w.openings.map((o) => [o.id, r1(o.u0), r1(o.u1)])]),
    posts.map((p) => [p.id, r1(p.at.x), r1(p.at.y), r1(p.baseZ)]),
    // Added after the first reviews: only paths that have them read them.
    ...(trusses.length ? [trusses.map((t) => [t.id, t.bearings.map((b) => [b.id, r1(b.at.x), r1(b.at.y), r1(b.z)])])] : []),
    ...([...wallNodes.values()].some((w) => w.packs) ? [[...wallNodes.values()].flatMap((w) => (w.packs ?? []).map((k) => [w.id, k.id, r1(k.u0), r1(k.u1)]))] : []),
    // Older reviews lack this evidence. Only paths with terminals need it.
    ...(terminals.length ? [terminals] : []),
  ]));
  const loadSig = digest(JSON.stringify([...loads, ...settings.added, ...weights, ...floorFacets, ...trussSets.flatMap((t) => t.fits.map((x) => [x.partId, x.data.supplier, x.data.source, x.data.bearings.map((b) => b.cases)]))]));
  const supportSig = digest(JSON.stringify([...new Set(result.edges.map((e) => `${e.from}>${e.to}`))].sort()));
  const rv = settings.review;
  const changed = rv ? ([["geometry", rv.geometry !== geometry], ["loads", rv.loads !== loadSig], ["supports", rv.supports !== supportSig]] as const).filter(([, c]) => c).map(([k]) => k) : [];
  const state = !rv ? "none" : changed.length ? "stale" : "current";
  const verifiedAll = settings.verified.includes("*");
  const verified = new Set(settings.verified);
  const edges: VerifiedEdge[] = result.edges.map((e) => ({ ...e, basis: state === "current" && e.toKind !== "missing" && (verifiedAll || verified.has(e.to)) ? "verified" : "geometric" }));
  if (state === "stale") findings.push({ code: "review-stale", severity: "warning", ids: [el.id], message: `The engineer's review (${rv?.by}, ${rv?.date}) is stale: the ${changed.join(", ")} changed since. Its bearings read as geometric only until the path is reviewed again.` });
  if (state === "current") for (const v of settings.verified) if (v !== "*" && !result.edges.some((e) => e.to === v)) findings.push({ code: "verified-not-on-path", severity: "warning", ids: [el.id, v], message: `The review verifies the bearing on ${v}, which the path no longer reaches. Review the path again.` });

  for (const f of result.findings) findings.push({ code: f.code, severity: f.severity, message: f.message, ids: [el.id, ...f.ids], ...(f.at ? { at: f.at } : {}), ...(f.z !== undefined ? { z: f.z } : {}) });
  const patterned = patternedSupports(result, heaviest);
  if (patterned.length) findings.push({ code: "pattern-load", severity: "info", ids: [el.id], message: `${patterned.length} support${patterned.length === 1 ? " carries" : "s carry"} more with live load left off another span of the members on ${patterned.length === 1 ? "it" : "them"} than with every span loaded: ${patterned.slice(0, 4).map((p) => p.label).join(", ")}${patterned.length > 4 ? ` and ${patterned.length - 4} more` : ""}. Members, connectors and footings designed from this path use the heavier load.` });
  const rank = (s: TransferReaderFinding["severity"]) => (s === "error" ? 0 : s === "warning" ? 1 : 2);
  findings.sort((a, b) => rank(a.severity) - rank(b.severity));
  return {
    id: el.id, settings, loads, framing, result, heaviest, nodes: [...spans, ...posts], path, edges, findings,
    signatures: { geometry, loads: loadSig, supports: supportSig },
    review: { state, changed, by: rv?.by ?? null, date: rv?.date ?? null, source: rv?.source ?? null },
    complete: !findings.some((f) => f.severity === "error" || f.code === "framing-incomplete"),
    dependsOn: [...dependsOn].filter((id) => id !== el.id && elements[id]).sort(),
  };
}

export type { TransferResult };

/**
 * Where a new transfer set goes: on the lowest level among the listed framing sets and the walls they bear on (the
 * storey the path comes down to), at the first framing set's point. Its level's plan draws the whole path: that storey
 * in ink, the storeys above in halftone. Null when no framing set has a level.
 */
export function gravityTransferPlacement(elements: Elements, framingIds: readonly string[]): { readonly levelId: string; readonly at: Vec2 } | null {
  const framing = framingIds.map((id) => elements[id]).filter((el): el is BimElement => !!el);
  const first = framing[0];
  if (!first) return null;
  const supports = framing.flatMap((f) => (isFloorFraming(f) ? readFloorSettings(f).settings.supports : isRoofFraming(f) ? readRoofSettings(f).settings.supports : (steelOnPath(elements, f)?.supports ?? [])));
  let lowest: { readonly id: string; readonly elevationMm: number } | null = null;
  for (const el of [...framing, ...supports.map((id) => elements[id]).filter((x): x is BimElement => !!x)]) {
    const level = levelOf(elements, el);
    if (level && (!lowest || level.elevationMm < lowest.elevationMm)) lowest = level;
  }
  if (!lowest) return null;
  const at = first.kind === "component" && first.placement?.kind === "point" ? first.placement.position : { x: 0, y: 0 };
  return { levelId: lowest.id, at };
}
