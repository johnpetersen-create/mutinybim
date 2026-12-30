import { BEAM_END_CUT_MAX_DEG } from "../elements/beam-prism";
import type { Vec2 } from "../types";
import { OUTLINE_WITH_HOLES, type ImportExtrusion, type ImportGeometry, type ImportPlacement, type ImportPoint, type ImportProduct, type ImportSweptDisk } from "./types";

/**
 * The few readings of a solid every import rule shares, trade-free: a
 * vertical prism (a footprint pushed up: walls, slabs, rooms, columns), a
 * straight sweep (a section pushed along a line: beams and every kind of run
 * segment), and a plan rectangle's long axis. Each answers null with no
 * guess when the solid isn't that shape.
 */

const VERTICAL_TOLERANCE = 0.02;

const len = (p: ImportPoint): number => Math.hypot(p.x, p.y, p.z);

/** A solid circular section has a positive outer radius and no bore.
 * This says nothing about the path or the completeness of the body. */
export function isSolidSweptDisk(disk: ImportSweptDisk): boolean {
  return Number.isFinite(disk.radiusMm) && disk.radiusMm > 0 && disk.innerRadiusMm === undefined;
}

/** Paths only when the entire imported body consists of uncut solid circular
 * sweeps. A separate opening is a cut even if all body items were readable. */
export function completeSolidSweeps(product: Pick<ImportProduct, "geometry" | "openings">): readonly ImportSweptDisk[] | null {
  const { sweptDisks, extrusions, meshes, unread } = product.geometry;
  if (product.openings || unread || extrusions.length || meshes?.length || !sweptDisks?.length) return null;
  return sweptDisks.every(isSolidSweptDisk) ? sweptDisks : null;
}

export interface VerticalPrism {
  readonly outline: readonly Vec2[];
  /** Bottom and top heights, mm. */
  readonly bottom: number;
  readonly top: number;
}

function prismOf(only: ImportExtrusion): VerticalPrism | null {
  const l = len(only.along);
  if (l <= 0 || Math.hypot(only.along.x, only.along.y) / l > VERTICAL_TOLERANCE) return null;
  const zs = only.base.map((p) => p.z);
  const flat = Math.max(...zs) - Math.min(...zs);
  if (flat > 1) return null;
  const z0 = zs[0] ?? 0;
  const z1 = z0 + only.along.z;
  const outline = dedupe(only.base.map((p) => ({ x: p.x, y: p.y })));
  if (outline.length < 3) return null;
  return { outline, bottom: Math.min(z0, z1), top: Math.max(z0, z1) };
}

/** The solid as one footprint pushed straight up (or down), or null. */
export function verticalPrism(geometry: ImportGeometry): VerticalPrism | null {
  const [only, ...rest] = geometry.extrusions;
  if (!only || rest.length > 0 || geometry.unread) return null;
  return prismOf(only);
}

export interface HoledPrism extends VerticalPrism {
  /** Holes cut through the footprint, each an outline. Empty: none. */
  readonly holes: readonly (readonly Vec2[])[];
}

/**
 * The solid as one footprint pushed straight up, with any holes cut through
 * it, or null. For kinds that can have holes: a shape whose holes are the
 * one thing a plain vertical prism can't say comes back with them.
 */
export function holedPrism(geometry: ImportGeometry): HoledPrism | null {
  const [only, ...rest] = geometry.extrusions;
  if (!only || rest.length > 0) return null;
  if (!geometry.unread) {
    const prism = prismOf(only);
    return prism ? { ...prism, holes: [] } : null;
  }
  if (geometry.unread !== OUTLINE_WITH_HOLES || !only.holes) return null;
  const prism = prismOf(only);
  if (!prism) return null;
  const holes = only.holes.map((hole) => dedupe(hole.map((p) => ({ x: p.x, y: p.y }))));
  return holes.every((hole) => hole.length >= 3) ? { ...prism, holes } : null;
}

export type SweepSection = { readonly shape: "rect"; readonly width: number; readonly height: number } | { readonly shape: "round"; readonly diameter: number };

/** Sine of the section angle tolerated for file rounding, about half a degree. */
const SECTION_SINE = 0.009;

export interface StraightSweep {
  readonly start: ImportPoint;
  readonly end: ImportPoint;
  readonly section: SweepSection;
  /** A rectangle's sides run up and across, not turned about the line. Always true for a circle. */
  readonly upright: boolean;
  /** Unit direction of a rectangle's width, as the file draws it (either way round). Null for a circle. */
  readonly across: ImportPoint | null;
}

/** The solid as a rectangle or circle pushed along a straight line (its centre line), or null. */
export function straightSweep(geometry: ImportGeometry): StraightSweep | null {
  const [only, ...rest] = geometry.extrusions;
  if (!only || rest.length > 0 || geometry.unread) return null;
  if (only.skewedRectangle || len(only.along) < 1) return null;
  const sweep = (centre: ImportPoint) => ({ start: centre, end: { x: centre.x + only.along.x, y: centre.y + only.along.y, z: centre.z + only.along.z } });
  if (only.circle) return { ...sweep(only.circle.centre), section: { shape: "round", diameter: only.circle.radius * 2 }, upright: true, across: null };
  // A rectangle profile, or an outline that is one (a closed polyline, or the section of a brep read as a prism).
  const corners = only.rectangle ? only.base : rectangleCorners(only.base);
  if (!corners) return null;
  // Width across in plan, height up: the profile side closer to vertical is the height.
  const [a, b, c] = corners;
  if (!a || !b || !c) return null;
  const side1 = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const side1Up = Math.abs(side1.z) / Math.max(len(side1), 1e-9);
  const l1 = len(side1);
  const side2 = { x: c.x - b.x, y: c.y - b.y, z: c.z - b.z };
  const l2 = len(side2);
  const [width, height] = side1Up > 0.5 ? [l2, l1] : [l1, l2];
  // Within about half a degree of up (or of level, for the side across).
  const upright = side1Up > 0.99996 || side1Up < SECTION_SINE;
  return { ...sweep(centroid3(corners)), section: { shape: "rect", width, height }, upright, across: unit3(side1Up > 0.5 ? side2 : side1) };
}

/** Source readers and the sweep resolver must agree on which edges match the declared run length. */
export function matchesStatedRunLength(edgeMm: number, statedLengthMm: number | undefined): boolean {
  return statedLengthMm !== undefined && Math.abs(edgeMm - statedLengthMm) <= 1;
}

/** Why a box-shaped run piece stays linked: its stated length is none of its edges. */
export const BOX_LENGTH_UNREAD = "it is drawn as a box, and the length the file states is none of its edges";

/**
 * A straight run piece's line and section (`straightSweep`), or why it can't be told. A rectangle pushed along is a
 * box with three edges, and a tool may draw a run along any of them: Revit writes a level rectangular run as its
 * footprint pushed up by its depth, a short riser as its side pushed across, and a sloped one as its side pushed
 * level. The length the file states for the piece says which edge is its line: the push (read as drawn), or a side of
 * the section (`boxEdgeSweep`). A stated length that is none of them, a reason. With no stated length it is read as
 * drawn (other tools, and this one's own export, draw a run along its push). Its width and height are then named the
 * way a run here lies (`laidAsRun`). Null: not one straight piece.
 */
export function runSweep(geometry: ImportGeometry, statedLengthMm: number | undefined): StraightSweep | string | null {
  const sweep = straightSweep(geometry);
  if (!sweep || sweep.section.shape !== "rect") return sweep;
  if (statedLengthMm === undefined || matchesStatedRunLength(len(sub3(sweep.end, sweep.start)), statedLengthMm)) return laidAsRun(sweep);
  const box = boxEdgeSweep(geometry, statedLengthMm);
  return box ? laidAsRun(box) : BOX_LENGTH_UNREAD;
}

/** A line this close to plumb has no level direction of its own to lay a section by (as the kernel's own risers). */
const PLUMB = 0.999;
/** The plan directions, degrees from x, an upright run's width is kept within: off 45 so runs set at 45 are all named alike. */
const RISER_WIDTH_FROM_DEG = 40;

/**
 * A rectangular run's section with its width and height named the way a run lies. A level or sloped run carries its
 * width level, however steep. An upright one has no level of its own, so which side the file lists first says
 * nothing: its width is the side nearer north-south (the way a riser lies with nothing said, `RISER_DEFAULT_WIDTH_AXIS`),
 * so risers that meet name the same side the same. The body is the file's either way: `across` turns with the names.
 */
function laidAsRun(sweep: StraightSweep): StraightSweep | string {
  const { section: s, across } = sweep;
  if (s.shape !== "rect" || !across) return sweep;
  const u = unit3(sub3(sweep.end, sweep.start));
  const other = unit3({ x: u.y * across.z - u.z * across.y, y: u.z * across.x - u.x * across.z, z: u.x * across.y - u.y * across.x });
  const turned = { ...sweep, section: { shape: "rect", width: s.height, height: s.width }, across: other } as const;
  if (Math.abs(u.z) < PLUMB) {
    // A section side's vertical component is sin(roll) times the centreline's
    // horizontal projection. Test the same roll angle even on steep slopes.
    const level = SECTION_SINE * Math.hypot(u.x, u.y);
    if (Math.abs(across.z) < level) return sweep;
    if (Math.abs(other.z) < level) return { ...turned, upright: true };
    return "its rectangular section is turned about its own length";
  }
  const deg = (((Math.atan2(across.y, across.x) * 180) / Math.PI) + 360) % 180;
  return deg >= RISER_WIDTH_FROM_DEG && deg < RISER_WIDTH_FROM_DEG + 90 ? sweep : turned;
}

const unit3 = (p: ImportPoint): ImportPoint => {
  const l = Math.max(len(p), 1e-9);
  return { x: p.x / l, y: p.y / l, z: p.z / l };
};

const sub3 = (p: ImportPoint, q: ImportPoint): ImportPoint => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z });

/**
 * A box (a rectangle pushed square to itself) read along the side of its section that is `lengthMm` long: its line
 * through the box's middle, its section the other side and the push, width the one nearer level. The line starts at
 * its west end (its south end running north-south, its bottom running up), as a box has no way of its own. Null: not
 * a square box, or not exactly one side that long.
 */
function boxEdgeSweep(geometry: ImportGeometry, lengthMm: number): StraightSweep | null {
  const [only] = geometry.extrusions;
  if (!only) return null;
  const corners = only.rectangle ? only.base : rectangleCorners(only.base);
  const [a, b, c] = corners ?? [];
  if (!corners || !a || !b || !c) return null;
  const push = only.along;
  const sides = [sub3(b, a), sub3(c, b)];
  const dot = (p: ImportPoint, q: ImportPoint): number => p.x * q.x + p.y * q.y + p.z * q.z;
  if (sides.some((side) => Math.abs(dot(side, push)) > 0.009 * len(side) * len(push))) return null;
  const matches = sides.filter((side) => matchesStatedRunLength(len(side), lengthMm));
  const [line] = matches;
  if (!line || matches.length > 1) return null;
  const other = line === sides[0] ? (sides[1] as ImportPoint) : (sides[0] as ImportPoint);
  const middle = centroid3(corners);
  const centre = { x: middle.x + push.x / 2, y: middle.y + push.y / 2, z: middle.z + push.z / 2 };
  const half = { x: line.x / 2, y: line.y / 2, z: line.z / 2 };
  const p = sub3(centre, half);
  const q = { x: centre.x + half.x, y: centre.y + half.y, z: centre.z + half.z };
  const first = Math.abs(line.x) > SAME_LENGTH_MM ? line.x : Math.abs(line.y) > SAME_LENGTH_MM ? line.y : line.z;
  const [start, end] = first < 0 ? [q, p] : [p, q];
  // Width the edge nearer level; the section stands upright when that edge is level.
  const slope = (v: ImportPoint): number => Math.abs(v.z) / Math.max(len(v), 1e-9);
  const [width, height] = slope(other) <= slope(push) ? [other, push] : [push, other];
  return { start, end, section: { shape: "rect", width: len(width), height: len(height) }, upright: slope(width) < SECTION_SINE, across: unit3(width) };
}

/** A single solid right circular cylinder. Its axis may be inclined.
 * A circle extruded obliquely has a different volume for that axis length. */
export function solidCylinder(geometry: ImportGeometry): { start: ImportPoint; end: ImportPoint; diameter: number } | null {
  const { extrusions, sweptDisks = [], meshes, unread } = geometry;
  if (unread || meshes?.length || extrusions.length + sweptDisks.length !== 1) return null;
  const disk = sweptDisks[0];
  if (disk) {
    const [start, end] = disk.pointsMm;
    if (!isSolidSweptDisk(disk) || disk.closed || disk.arcs?.length || disk.pointsMm.length !== 2 || !start || !end) return null;
    const length = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
    if (!Number.isFinite(length) || length <= 0) return null;
    return { start, end, diameter: disk.radiusMm * 2 };
  }
  const prism = extrusions[0];
  if (!prism?.circle || prism.outerBound || prism.holes?.length || prism.topCuts?.length || prism.footCuts?.length || prism.base.length < 3) return null;
  const sweep = straightSweep(geometry);
  if (sweep?.section.shape !== "round" || !Number.isFinite(sweep.section.diameter) || sweep.section.diameter <= 0) return null;
  const { start, end } = sweep;
  const { along } = prism;
  const tolerance = 1e-9 * prism.circle.radius * len(along);
  const perpendicular = prism.base.every(p =>
    Math.abs((p.x - start.x) * along.x + (p.y - start.y) * along.y + (p.z - start.z) * along.z) <= tolerance);
  return perpendicular ? { start, end, diameter: sweep.section.diameter } : null;
}

/**
 * A beam drawn as its plan footprint pushed straight up (ArchiCAD writes a flat steel strip this way), read lying
 * down: its line runs along the footprint's long side, through its middle, and its section is the short side across
 * and the push up deep, starting at its west end. Null unless the footprint is a level rectangle, the push is upright, and the long side is
 * longer than the push (a beam pushed up further than it is long stands upright, and stays so).
 */
export function lyingSweep(geometry: ImportGeometry): StraightSweep | null {
  const [only, ...rest] = geometry.extrusions;
  if (!only || rest.length > 0 || geometry.unread || only.circle || only.skewedRectangle) return null;
  const up = len(only.along);
  if (up < 1 || Math.hypot(only.along.x, only.along.y) > 0.009 * up) return null;
  const corners = only.rectangle ? only.base : rectangleCorners(only.base);
  const [a, b, c, d] = corners ?? [];
  if (!a || !b || !c || !d || [b, c, d].some((q) => Math.abs(q.z - a.z) > SAME_LENGTH_MM)) return null;
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  if (!(Math.max(ab, bc) > up)) return null;
  const mid = (p: ImportPoint, q: ImportPoint): ImportPoint => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 + only.along.z / 2 });
  const [p, q] = ab >= bc ? [mid(a, d), mid(b, c)] : [mid(a, b), mid(d, c)];
  // A footprint has no direction of its own: the line starts at its west end (its south end, running north-south).
  const [start, end] = Math.abs(p.x - q.x) > SAME_LENGTH_MM ? (p.x < q.x ? [p, q] : [q, p]) : p.y < q.y ? [p, q] : [q, p];
  return { start, end, section: { shape: "rect", width: Math.min(ab, bc), height: up }, upright: true, across: unit3(ab >= bc ? sub3(c, b) : sub3(b, a)) };
}

/**
 * An outline's four corners when it is a rectangle, else null: repeated points (a closed polyline's last) and points
 * on a straight edge dropped (within 0.5 mm), then four corners, square at the second, the fourth where the other
 * three put it (within 0.5 mm), so opposite sides are equal and the four lie in one plane.
 */
export function rectangleCorners(outline: readonly ImportPoint[]): readonly ImportPoint[] | null {
  const pts = [...outline];
  const sub = (p: ImportPoint, q: ImportPoint): ImportPoint => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z });
  for (let i = 0; pts.length > 4 && i < pts.length; ) {
    const p = pts[i] as ImportPoint;
    const prev = pts[(i + pts.length - 1) % pts.length] as ImportPoint;
    const next = pts[(i + 1) % pts.length] as ImportPoint;
    const edge = sub(next, prev);
    const l = len(edge);
    const t = l < 1e-9 ? 0 : Math.max(0, Math.min(1, (sub(p, prev).x * edge.x + sub(p, prev).y * edge.y + sub(p, prev).z * edge.z) / (l * l)));
    const off = len(sub(p, { x: prev.x + edge.x * t, y: prev.y + edge.y * t, z: prev.z + edge.z * t }));
    if (len(sub(p, prev)) <= SAME_LENGTH_MM || off <= SAME_LENGTH_MM) {
      pts.splice(i, 1);
      i = 0;
    } else i += 1;
  }
  const [a, b, c, d] = pts;
  if (pts.length !== 4 || !a || !b || !c || !d) return null;
  const ab = sub(a, b);
  const cb = sub(c, b);
  if (len(ab) < 1 || len(cb) < 1 || Math.abs(ab.x * cb.x + ab.y * cb.y + ab.z * cb.z) / (len(ab) * len(cb)) > SQUARE_COS) return null;
  return len(sub(d, { x: a.x + cb.x, y: a.y + cb.y, z: a.z + cb.z })) <= SAME_LENGTH_MM ? pts : null;
}

export interface PlanAxis {
  readonly start: Vec2;
  readonly end: Vec2;
  /** The short side. */
  readonly thickness: number;
}

/** A corner is square when the cosine between its sides is at most this (about half a degree). */
const SQUARE_COS = 0.01;
/** Opposite sides of a rectangle are the same length to this, mm (the figure two points are the same point to). */
const SAME_LENGTH_MM = 0.5;

/**
 * A plan rectangle's centre line along its long side, or null when the outline isn't a rectangle: four corners, each
 * square, and opposite sides the same length, so the answer doesn't hang on which corner the outline starts at (a
 * tapered footprint is no rectangle from any of them).
 */
export function rectangleAxis(outline: readonly Vec2[]): PlanAxis | null {
  if (outline.length !== 4) return null;
  const [a, b, c, d] = outline;
  if (!a || !b || !c || !d) return null;
  const sides = [[a, b], [b, c], [c, d], [d, a]].map(([p, q]) => ({ x: (q as Vec2).x - (p as Vec2).x, y: (q as Vec2).y - (p as Vec2).y }));
  const lengths = sides.map((s) => Math.hypot(s.x, s.y));
  for (let i = 0; i < 4; i++) {
    const s = sides[i] as Vec2;
    const t = sides[(i + 1) % 4] as Vec2;
    const ls = lengths[i] as number;
    const lt = lengths[(i + 1) % 4] as number;
    if (ls < 1 || Math.abs(s.x * t.x + s.y * t.y) / (ls * lt) > SQUARE_COS) return null;
  }
  const [ab, bc, cd, da] = lengths as [number, number, number, number];
  if (Math.abs(ab - cd) > SAME_LENGTH_MM || Math.abs(bc - da) > SAME_LENGTH_MM) return null;
  const mid = (p: Vec2, q: Vec2): Vec2 => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  return ab >= bc ? { start: mid(a, d), end: mid(b, c), thickness: bc } : { start: mid(a, b), end: mid(d, c), thickness: ab };
}

/** A point is on a straight edge when it is this close to it, mm. */
const ON_EDGE_MM = 0.5;
/** Outlines with more corners than this aren't searched for points on a straight edge (the search is quadratic). */
const ON_EDGE_MAX_POINTS = 64;

/**
 * The outline without the points that lie on a straight edge (where another piece touches a face, a file can add a
 * point there), so a straight piece can be read from its corners. Each point dropped is within 0.5 mm of the edge
 * that replaces it, measured against the outline as given, not against what is left after earlier drops: so the
 * error never adds up, and a finely faceted curve keeps its facets. Not for rooms or floors, whose outlines keep
 * such points. An outline of more than 64 points comes back as it is.
 */
export function withoutPointsOnEdges(outline: readonly Vec2[]): Vec2[] {
  const n = outline.length;
  if (n <= 3 || n > ON_EDGE_MAX_POINTS) return [...outline];
  const keep = outline.map((_, i) => i);
  /** Every point of the given outline from `from` round to `to` (both kept) is on the straight line between them. */
  const straight = (from: number, to: number): boolean => {
    const a = outline[from] as Vec2;
    const b = outline[to] as Vec2;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1e-9) return false;
    for (let i = (from + 1) % n; i !== to; i = (i + 1) % n) {
      const p = outline[i] as Vec2;
      const off = Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / l;
      const along = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (l * l);
      if (off > ON_EDGE_MM || along <= 0 || along >= 1) return false;
    }
    return true;
  };
  for (let changed = true; changed && keep.length > 3; ) {
    changed = false;
    for (let k = 0; k < keep.length && keep.length > 3; ) {
      const prev = keep[(k + keep.length - 1) % keep.length] as number;
      const next = keep[(k + 1) % keep.length] as number;
      if (straight(prev, next)) {
        keep.splice(k, 1);
        changed = true;
      } else k += 1;
    }
  }
  return keep.map((i) => outline[i] as Vec2);
}

/** A straight piece's ends may be cut no sharper than this to its length, degrees. */
const MIN_END_ANGLE_DEG = 30;
/** The two long sides of a straight piece are parallel when they are the same distance apart at both ends to this, mm. */
const PARALLEL_MM = 0.5;

export interface AngledEndsAxis extends PlanAxis {
  /** Each end's angle to the piece's length, start end first: 90 is square. */
  readonly endAnglesDeg: readonly [number, number];
}

/**
 * A four-corner footprint of one thickness whose ends may be cut at an angle (a corner mitred in the file): its
 * centre line from the middle of one end edge to the middle of the other, and the distance between its two long
 * sides. Null when no pair of opposite sides is parallel, when the piece isn't longer than it is thick, or when an
 * end is cut sharper than 30 degrees to its length. `short` reads a piece shorter than it is thick too, and `along`
 * takes the reading whose long sides run that way (within about half a degree), not the longest.
 */
export function angledEndsAxis(outline: readonly Vec2[], opts: { readonly short?: boolean; readonly along?: Vec2 } = {}): AngledEndsAxis | null {
  if (outline.length !== 4) return null;
  const [a, b, c, d] = outline as [Vec2, Vec2, Vec2, Vec2];
  const mid = (p: Vec2, q: Vec2): Vec2 => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  // Long sides p0 → p1 and q0 → q1 (q runs the other way round); the end edges are q1 → p0 and p1 → q0.
  const read = (p0: Vec2, p1: Vec2, q0: Vec2, q1: Vec2): (AngledEndsAxis & { readonly length: number }) | null => {
    const ux = p1.x - p0.x;
    const uy = p1.y - p0.y;
    const lp = Math.hypot(ux, uy);
    if (lp < 1 || Math.hypot(q1.x - q0.x, q1.y - q0.y) < 1) return null;
    const away = (r: Vec2): number => ((r.x - p0.x) * uy - (r.y - p0.y) * ux) / lp;
    const d0 = away(q0);
    const d1 = away(q1);
    if (Math.abs(d0 - d1) > PARALLEL_MM || Math.abs(d0) < 1) return null;
    const start = mid(q1, p0);
    const end = mid(p1, q0);
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const thickness = (Math.abs(d0) + Math.abs(d1)) / 2;
    // Longer than thick, and running the way the long sides do (ends that cross over would turn it back).
    if (!(length > 0) || (length < thickness && !opts.short) || ((end.x - start.x) * ux + (end.y - start.y) * uy) / (length * lp) < 0.999) return null;
    if (opts.along && Math.abs(ux * opts.along.x + uy * opts.along.y) / lp < ALONG_COS) return null;
    const angle = (e0: Vec2, e1: Vec2): number => {
      const cos = Math.abs((e1.x - e0.x) * ux + (e1.y - e0.y) * uy) / (Math.hypot(e1.x - e0.x, e1.y - e0.y) * lp);
      return (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
    };
    const endAnglesDeg: readonly [number, number] = [angle(q1, p0), angle(p1, q0)];
    if (Math.min(...endAnglesDeg) < MIN_END_ANGLE_DEG) return null;
    return { start, end, thickness, endAnglesDeg, length };
  };
  const ab = read(a, b, c, d);
  const bc = read(b, c, d, a);
  const best = ab && bc ? (ab.length >= bc.length ? ab : bc) : (ab ?? bc);
  return best ? { start: best.start, end: best.end, thickness: best.thickness, endAnglesDeg: best.endAnglesDeg } : null;
}

/** Two directions are the same line when the cosine between them is at least this (about half a degree). */
const ALONG_COS = 0.99996;

/**
 * A footprint that would read as one straight piece of one thickness, square or with angled ends, but for being
 * shorter than it is thick: its centre line and thickness, or null. Only to say why such a piece stays linked. Read
 * along `along` when given (the way a wall's layers run). Else the one way its sides allow, and only when it is at
 * least half as long as it is thick: a long wall whose faces aren't parallel would read across as a sliver.
 */
export function shortPiece(outline: readonly Vec2[], along?: Vec2): AngledEndsAxis | null {
  const piece = angledEndsAxis(withoutPointsOnEdges(outline), { short: true, ...(along ? { along } : {}) });
  const length = piece ? Math.hypot(piece.end.x - piece.start.x, piece.end.y - piece.start.y) : 0;
  return piece && length < piece.thickness && (along || length >= piece.thickness / 2) ? piece : null;
}

/**
 * A wall's footprint read as one straight piece of one thickness: a rectangle, or (after dropping points on a
 * straight edge) a rectangle or a four-corner piece whose ends are cut at an angle. `outline` is the footprint as
 * read; `angled` is set when an end isn't square. Null when it is none of these.
 */
export function straightPieceAxis(outline: readonly Vec2[], source?: Pick<ImportExtrusion, "skewedRectangle">): { readonly axis: PlanAxis; readonly outline: readonly Vec2[]; readonly angled: boolean; readonly stepped?: boolean } | null {
  // A known skew still permits a mitred wall, but its drawn corners must be checked.
  const plain = source?.skewedRectangle ? null : rectangleAxis(outline);
  if (plain) return { axis: plain, outline, angled: false };
  const corners = withoutPointsOnEdges(outline);
  const square = source?.skewedRectangle ? null : rectangleAxis(corners);
  if (square) return { axis: square, outline: corners, angled: false };
  const cut = angledEndsAxis(corners);
  if (cut) return { axis: cut, outline: corners, angled: true };
  // Or ends that aren't each one straight cut (`stepped`).
  const stepped = steppedEndsAxis(corners);
  return stepped ? { axis: stepped, outline: corners, angled: true, stepped: true } : null;
}

/** Footprints with more corners than this aren't searched for stepped ends. */
const STEPPED_MAX_POINTS = 16;
/** The furthest a corner of such an end may lie from the square end drawn for it: a thick wall's long step stays linked. */
const STEPPED_OFF_MAX_MM = 125;
/** Absorb floating-point roundoff when projecting a rotated footprint exactly at the 125 mm limit. */
const STEPPED_ROUNDOFF_MM = 1e-7;

/**
 * A footprint of one thickness whose ends aren't each one straight cut (Revit writes a wall whose join cut back half
 * its end as a step): its centre line and the distance between its two long sides, or null. The two long sides are
 * each one straight edge, parallel, with every corner between them; each end, from one long side round to the other,
 * goes steadily across the piece, reaches along it no further than an end cut at 30 degrees would, and has no corner
 * further than `STEPPED_OFF_MAX_MM` from the square end drawn for it. The line ends
 * where a square end would leave the footprint's area as it is: for a step, half way along the step. For footprints
 * of five or more corners; a four-corner one is `angledEndsAxis`'s.
 */
export function steppedEndsAxis(outline: readonly Vec2[]): PlanAxis | null {
  const n = outline.length;
  if (n < 5 || n > STEPPED_MAX_POINTS) return null;
  const at = (i: number): Vec2 => outline[((i % n) + n) % n] as Vec2;
  const reach = 1 / Math.tan((MIN_END_ANGLE_DEG * Math.PI) / 180);
  let best: (PlanAxis & { readonly length: number }) | null = null;
  for (let i = 0; i < n; i++) {
    // Long side A runs from p0 to p1; `along` and `across` measure from p0.
    const p0 = at(i);
    const p1 = at(i + 1);
    const lp = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    if (lp < 1) continue;
    const u = { x: (p1.x - p0.x) / lp, y: (p1.y - p0.y) / lp };
    const along = (q: Vec2): number => (q.x - p0.x) * u.x + (q.y - p0.y) * u.y;
    const across = (q: Vec2): number => (q.x - p0.x) * u.y - (q.y - p0.y) * u.x;
    const cs = outline.map(across);
    const far = cs.reduce((m, c) => (Math.abs(c) > Math.abs(m) ? c : m), 0);
    if (Math.abs(far) < 1) continue;
    const s = Math.sign(far);
    // Every corner between the two sides; side B the one edge on the far line, running back the other way.
    if (cs.some((c) => c * s < -PARALLEL_MM)) continue;
    const onFar = [...Array(n).keys()].filter((j) => Math.abs(across(at(j)) - far) <= PARALLEL_MM && Math.abs(across(at(j + 1)) - far) <= PARALLEL_MM);
    const onNear = [...Array(n).keys()].filter((j) => Math.abs(across(at(j))) <= PARALLEL_MM && Math.abs(across(at(j + 1))) <= PARALLEL_MM);
    const [j] = onFar;
    if (onFar.length !== 1 || onNear.length !== 1 || j === undefined) continue;
    const q0 = at(j);
    const q1 = at(j + 1);
    if (along(q1) - along(q0) > -1) continue;
    const thickness = (Math.abs(across(q0)) + Math.abs(across(q1))) / 2;
    // Each long side at least as long as the piece is thick, so its ends are ends and not a piece of their own.
    if (lp < thickness || Math.hypot(q1.x - q0.x, q1.y - q0.y) < thickness) continue;
    // An end, from one side round to the other: steadily across, no further along than a 30-degree cut, and the
    // along position averaged over its width (where a square end would leave the same area).
    const end = (from: number, to: number): number | null => {
      const pts: Vec2[] = [];
      for (let k = from; ; k++) {
        pts.push(at(k));
        if (((k % n) + n) % n === to) break;
      }
      const ts = pts.map(along);
      if (Math.max(...ts) - Math.min(...ts) > thickness * reach + PARALLEL_MM) return null;
      const c0 = across(pts[0] as Vec2);
      const c1 = across(pts[pts.length - 1] as Vec2);
      const way = Math.sign(c1 - c0);
      let sum = 0;
      for (let k = 1; k < pts.length; k++) {
        const dc = across(pts[k] as Vec2) - across(pts[k - 1] as Vec2);
        if (dc * way < -PARALLEL_MM) return null;
        sum += (((ts[k] as number) + (ts[k - 1] as number)) / 2) * dc;
      }
      const square = sum / (c1 - c0);
      return ts.some((t) => Math.abs(t - square) > STEPPED_OFF_MAX_MM + STEPPED_ROUNDOFF_MM) ? null : square;
    };
    const tEnd = end((i + 1) % n, j);
    const tStart = end((j + 1) % n, i);
    if (tEnd === null || tStart === null) continue;
    const length = tEnd - tStart;
    if (length < thickness) continue;
    const point = (t: number): Vec2 => ({ x: p0.x + u.x * t + u.y * (far / 2), y: p0.y + u.y * t - u.x * (far / 2) });
    if (!best || length > best.length) best = { start: point(tStart), end: point(tEnd), thickness, length };
  }
  return best ? { start: best.start, end: best.end, thickness: best.thickness } : null;
}

/** Plan area of a closed outline, mm². */
export function outlineArea(outline: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i];
    const q = outline[(i + 1) % outline.length];
    if (p && q) s += p.x * q.y - q.x * p.y;
  }
  return Math.abs(s / 2);
}

/** The outline's centre (vertex mean). */
export function outlineCentre(outline: readonly Vec2[]): Vec2 {
  const n = Math.max(outline.length, 1);
  return { x: outline.reduce((s, p) => s + p.x, 0) / n, y: outline.reduce((s, p) => s + p.y, 0) / n };
}

/** Whether a plan rectangle's sides run east-west and north-south (within half a degree). */
export function axisAligned(outline: readonly Vec2[]): boolean {
  const [a, b] = outline;
  if (!a || !b) return false;
  const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const off = Math.abs(((angle % 90) + 90) % 90);
  return off < 0.5 || off > 89.5;
}

function centroid3(points: readonly ImportPoint[]): ImportPoint {
  const n = Math.max(points.length, 1);
  return { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n, z: points.reduce((s, p) => s + p.z, 0) / n };
}

function dedupe(points: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.5) out.push(p);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && out.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) <= 0.5) out.pop();
  return out;
}

/** Keep the point seat in all three axes. Rounding centres to 0.1 mm can shift a face
 * across a whole-millimetre rounding boundary. Remove only frame arithmetic noise. */
export const seatCoordinate = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;
export const seatPosition = ({ x, y }: Vec2): Vec2 => ({ x: seatCoordinate(x), y: seatCoordinate(y) });

/** Round a plan point to 0.1 mm, as kernel commands do (never `-0`). */
export function roundPlan(p: Vec2): Vec2 {
  return { x: Math.round(p.x * 10) / 10 + 0, y: Math.round(p.y * 10) / 10 + 0 };
}
/** Pieces of a wall count as on one line, of one thickness and of one height, to this, mm. */
const PIECE_RUN_MM = 0.5;

export interface PieceRun {
  /** The line through the pieces' middle, from the first piece's outer end to the last's. */
  readonly start: Vec2;
  readonly end: Vec2;
  readonly thickness: number;
  /** Bottom and top heights, mm. */
  readonly bottom: number;
  readonly top: number;
  /** The gaps between the pieces, each as its two ends' distances from `start`, mm, in order. */
  readonly gaps: readonly (readonly [number, number])[];
  /** Set when an outer end is cut at an angle: the four outer corners, round the run. */
  readonly angledFootprint?: readonly Vec2[];
}

/**
 * The solid as two or more upright four-corner pieces on one line, of one thickness and one height, with a gap
 * between each piece and the next, or null. Some exporters write a wall with doors this way: a piece on each side
 * of each door and a full-height gap where the door goes. The line runs along the longest piece (a short stub beside
 * a door can be shorter than it is thick), or across it when every piece is such a stub; every piece's sides must
 * lie on the same two lines. Each end facing a gap is square; the run's two outer ends may be cut at an angle (a
 * mitred corner), no sharper than 30 degrees, and the line then ends at the middle of that end.
 */
export function pieceRun(geometry: ImportGeometry): PieceRun | null {
  if (geometry.unread || geometry.extrusions.length < 2) return null;
  const pieces: { prism: VerticalPrism; corners: Vec2[]; axis: PlanAxis }[] = [];
  for (const e of geometry.extrusions) {
    const prism = prismOf(e);
    const corners = prism ? withoutPointsOnEdges(prism.outline) : null;
    const axis = corners ? (rectangleAxis(corners) ?? angledEndsAxis(corners)) : null;
    if (!prism || !corners || !axis) return null;
    pieces.push({ prism, corners, axis });
  }
  const length = (a: PlanAxis): number => Math.hypot(a.end.x - a.start.x, a.end.y - a.start.y);
  const longest = pieces.reduce((a, b) => (length(b.axis) > length(a.axis) ? b : a));
  const l = length(longest.axis);
  if (!(l > 0)) return null;
  for (const prism of pieces.map((piece) => piece.prism)) {
    if (Math.abs(prism.bottom - longest.prism.bottom) > PIECE_RUN_MM || Math.abs(prism.top - longest.prism.top) > PIECE_RUN_MM) return null;
  }
  const u = { x: (longest.axis.end.x - longest.axis.start.x) / l, y: (longest.axis.end.y - longest.axis.start.y) / l };
  const run = runAlong(pieces.map((piece) => piece.corners), u) ?? runAlong(pieces.map((piece) => piece.corners), { x: -u.y, y: u.x });
  return run ? { ...run, bottom: longest.prism.bottom, top: longest.prism.top } : null;
}

/**
 * Pieces whose sides lie on the same two lines running along `u`, two corners on each, with a gap between each piece
 * and the next; ends facing a gap square, outer ends square or cut at an angle.
 */
function runAlong(pieces: readonly Vec2[][], u: Vec2): Omit<PieceRun, "bottom" | "top"> | null {
  const along = (q: Vec2): number => q.x * u.x + q.y * u.y;
  const across = (q: Vec2): number => -q.x * u.y + q.y * u.x;
  const first = (pieces[0] as Vec2[]).map(across);
  const lo = Math.min(...first);
  const hi = Math.max(...first);
  // Each piece's corners on the low line and on the high line, in order along `u`.
  const spans: { low: Vec2[]; high: Vec2[]; from: number; to: number }[] = [];
  for (const corners of pieces) {
    const byAlong = (p: Vec2, q: Vec2): number => along(p) - along(q);
    const low = corners.filter((q) => Math.abs(across(q) - lo) <= PIECE_RUN_MM).sort(byAlong);
    const high = corners.filter((q) => Math.abs(across(q) - hi) <= PIECE_RUN_MM).sort(byAlong);
    if (low.length !== 2 || high.length !== 2) return null;
    spans.push({ low, high, from: Math.min(along(low[0] as Vec2), along(high[0] as Vec2)), to: Math.max(along(low[1] as Vec2), along(high[1] as Vec2)) });
  }
  spans.sort((p, q) => p.from - q.from);
  const square = (a: Vec2, b: Vec2): boolean => Math.abs(along(a) - along(b)) <= PIECE_RUN_MM;
  const head = spans[0] as (typeof spans)[number];
  const tail = spans[spans.length - 1] as (typeof spans)[number];
  for (const [i, s] of spans.entries()) {
    if (i > 0 && !square(s.low[0] as Vec2, s.high[0] as Vec2)) return null;
    if (i < spans.length - 1 && !square(s.low[1] as Vec2, s.high[1] as Vec2)) return null;
  }
  // An outer end cut at an angle ends the line at the middle of that end.
  const t0 = (along(head.low[0] as Vec2) + along(head.high[0] as Vec2)) / 2;
  const t1 = (along(tail.low[1] as Vec2) + along(tail.high[1] as Vec2)) / 2;
  const gaps: [number, number][] = [];
  for (let i = 1; i < spans.length; i++) {
    const g0 = (spans[i - 1] as (typeof spans)[number]).to;
    const g1 = (spans[i] as (typeof spans)[number]).from;
    if (g1 - g0 < PIECE_RUN_MM) return null;
    gaps.push([g0 - t0, g1 - t0]);
  }
  const mid = (lo + hi) / 2;
  const at = (t: number): Vec2 => ({ x: t * u.x - mid * u.y, y: t * u.y + mid * u.x });
  const angled = !square(head.low[0] as Vec2, head.high[0] as Vec2) || !square(tail.low[1] as Vec2, tail.high[1] as Vec2);
  return {
    start: at(t0),
    end: at(t1),
    thickness: hi - lo,
    gaps,
    ...(angled ? { angledFootprint: [head.low[0] as Vec2, tail.low[1] as Vec2, tail.high[1] as Vec2, head.high[0] as Vec2] } : {}),
  };
}

/** Layers of a wall count as side by side, and of one height, to this, mm. */
const LAYER_MM = 0.5;

export interface LayerStack extends VerticalPrism {
  /** Each layer's thickness, from one face to the other, mm. */
  readonly layers: readonly number[];
  /** The way the layers run (a unit vector in plan): the wall's length is along it. */
  readonly along: Vec2;
}

/**
 * A level rectangular beam drawn as an upright prism whose ends are cut at an angle in plan (a mitred corner piece):
 * its centreline from the middle of the start end edge to the middle of the far end edge, width between the two
 * parallel long sides, vertical depth, signed plan end-cut angles (`startCutDeg` / `endCutDeg`, 0 = square), and the
 * four plan corners for exact round-trip verification.
 */
export interface MitredBeamPrism {
  readonly start: Vec2;
  readonly end: Vec2;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly bottom: number;
  readonly top: number;
  readonly startCutDeg: number;
  readonly endCutDeg: number;
  readonly corners: readonly Vec2[];
}

/**
 * An upright prism read as a level rectangular beam with plan-mitred ends, or a specific refusal reason when the
 * upright prism's footprint cannot be represented as one straight beam of constant width (tapered, notched, cut
 * sharper than 30° to its length, ambiguous diamond, or a tall vertical post). Null when the geometry is not an upright
 * prism or is already a square-ended rectangle (handled by `straightSweep` / `lyingSweep`).
 */
export function mitredBeamPrism(
  geometry: ImportGeometry,
  placement?: ImportPlacement | null,
): MitredBeamPrism | { readonly reason: string } | null {
  const prism = verticalPrism(geometry);
  if (!prism) return null;
  const depthMm = prism.top - prism.bottom;
  if (!(depthMm >= 1)) return null;
  const corners = withoutPointsOnEdges(prism.outline);
  if (corners.length === 4 && rectangleAxis(corners) !== null) return null;
  if (corners.length !== 4) return { reason: "it isn't one straight piece with a constant section" };
  const [a, b, c, d] = corners as [Vec2, Vec2, Vec2, Vec2];
  const mid = (p: Vec2, q: Vec2): Vec2 => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  interface Candidate {
    readonly start: Vec2;
    readonly end: Vec2;
    readonly u: Vec2;
    readonly length: number;
    readonly maxSide: number;
    readonly widthMm: number;
    readonly startCutDeg: number;
    readonly endCutDeg: number;
    readonly sharp: boolean;
  }
  const readPair = (p0: Vec2, p1: Vec2, q0: Vec2, q1: Vec2): Candidate | null => {
    const ux = p1.x - p0.x;
    const uy = p1.y - p0.y;
    const lp = Math.hypot(ux, uy);
    const lq = Math.hypot(q1.x - q0.x, q1.y - q0.y);
    if (lp < 1 || lq < 1) return null;
    const u = { x: ux / lp, y: uy / lp };
    const n = { x: -u.y, y: u.x };
    const across = (r: Vec2): number => (r.x - p0.x) * n.x + (r.y - p0.y) * n.y;
    const d0 = across(q0);
    const d1 = across(q1);
    if (Math.abs(d0 - d1) > PARALLEL_MM || Math.abs(d0) < 1) return null;
    const widthMm = (Math.abs(d0) + Math.abs(d1)) / 2;
    const start = mid(q1, p0);
    const end = mid(p1, q0);
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    if (length < 1 || ((end.x - start.x) * u.x + (end.y - start.y) * u.y) / length < 0.999) return null;
    const [startLeft, startRight, endLeft, endRight] = d0 > 0 ? [q1, p0, q0, p1] : [p0, q1, p1, q0];
    const cutDeg = (left: Vec2, right: Vec2): number => {
      const ex = left.x - right.x;
      const ey = left.y - right.y;
      return (Math.atan2(-(ex * u.x + ey * u.y), ex * n.x + ey * n.y) * 180) / Math.PI;
    };
    const startCutDeg = cutDeg(startLeft, startRight);
    const endCutDeg = cutDeg(endLeft, endRight);
    const maxCutDeg = Math.max(Math.abs(startCutDeg), Math.abs(endCutDeg));
    // A long tapered beam has two parallel end edges, so reading across it yields a wide sliver (length << width).
    // Real mitred corner pieces (e.g. 392 × 500 with a 45° cut) still have length >= width/2 and at least one side >= width.
    if (length < widthMm / 2 || Math.max(lp, lq) < widthMm) return null;
    if (length < widthMm && maxCutDeg < 5) return null;
    const sharp = maxCutDeg > BEAM_END_CUT_MAX_DEG + 1e-6;
    return { start, end, u, length, maxSide: Math.max(lp, lq), widthMm, startCutDeg, endCutDeg, sharp };
  };
  const candidates = [readPair(a, b, c, d), readPair(b, c, d, a)].filter((x): x is Candidate => x !== null);
  if (candidates.length === 0) return { reason: "its footprint is tapered, not one straight piece of constant width" };
  const usable = candidates.filter((x) => !x.sharp);
  if (usable.length === 0) return { reason: "an end is cut sharper than 30 degrees to its length" };
  const axis = placement && Math.abs(placement.xAxis.z) < 0.01 ? placement.xAxis : null;
  const axisLen = axis ? Math.hypot(axis.x, axis.y) : 0;
  const ax = axis && axisLen > 0.5 ? { x: axis.x / axisLen, y: axis.y / axisLen } : null;
  let best: Candidate;
  if (usable.length === 1) {
    best = usable[0] as Candidate;
  } else {
    const [c0, c1] = usable as [Candidate, Candidate];
    if (Math.abs(c0.length - c1.length) > SAME_LENGTH_MM) {
      best = c0.length >= c1.length ? c0 : c1;
    } else if (ax) {
      const a0 = Math.abs(c0.u.x * ax.x + c0.u.y * ax.y) >= ALONG_COS;
      const a1 = Math.abs(c1.u.x * ax.x + c1.u.y * ax.y) >= ALONG_COS;
      if (a0 !== a1) best = a0 ? c0 : c1;
      else return { reason: "its plan footprint is a diamond and does not say which way the beam runs" };
    } else {
      return { reason: "its plan footprint is a diamond and does not say which way the beam runs" };
    }
  }
  // A tall vertical post whose cross-section happens to be a trapezoid stands upright, not horizontally.
  if (depthMm > best.maxSide * 2) return { reason: "it slopes" };
  let { start, end, startCutDeg, endCutDeg } = best;
  const flip = () => {
    [start, end] = [end, start];
    [startCutDeg, endCutDeg] = [endCutDeg, startCutDeg];
  };
  if (ax && Math.abs(best.u.x * ax.x + best.u.y * ax.y) >= ALONG_COS) {
    if (best.u.x * ax.x + best.u.y * ax.y < 0) flip();
  } else if (Math.abs(start.x - end.x) > SAME_LENGTH_MM ? start.x > end.x : start.y > end.y) {
    flip();
  }
  return { start, end, widthMm: best.widthMm, depthMm, bottom: prism.bottom, top: prism.top, startCutDeg, endCutDeg, corners };
}

/**
 * The solid as two or more upright four-corner pieces of one height laid side by side, each a strip between two
 * lines that run one way, so together they make one footprint: or null. Some exporters write a wall of several
 * material layers (a timber frame with a board on each face) as one solid per layer. Each layer's side must meet
 * the next one's along its whole length, so their ends are cut in the same places; `outline` is the footprint they
 * make together, with a corner where each layer's end meets the next (on a straight end, a point on an edge).
 */
export function layerStack(geometry: ImportGeometry): LayerStack | null {
  if (geometry.unread || geometry.extrusions.length < 2) return null;
  const pieces: { prism: VerticalPrism; corners: Vec2[] }[] = [];
  for (const e of geometry.extrusions) {
    const prism = prismOf(e);
    const corners = prism ? withoutPointsOnEdges(prism.outline) : null;
    if (!prism || !corners || corners.length !== 4) return null;
    pieces.push({ prism, corners });
  }
  const first = pieces[0] as (typeof pieces)[number];
  for (const { prism } of pieces) if (Math.abs(prism.bottom - first.prism.bottom) > LAYER_MM || Math.abs(prism.top - first.prism.top) > LAYER_MM) return null;
  // Try the first piece's two side directions as the way the layers run.
  for (const i of [0, 1]) {
    const a = first.corners[i] as Vec2;
    const b = first.corners[i + 1] as Vec2;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1) continue;
    const u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    const stack = stackAlong(pieces.map((p) => p.corners), u);
    if (stack) return { ...stack, bottom: first.prism.bottom, top: first.prism.top, along: u };
  }
  return null;
}

/** Four-corner pieces as strips running along `u`, side by side across it; their footprint and thicknesses, or null. */
function stackAlong(pieces: readonly Vec2[][], u: Vec2): { outline: Vec2[]; layers: number[] } | null {
  const across = (p: Vec2): number => -p.x * u.y + p.y * u.x;
  const along = (p: Vec2): number => p.x * u.x + p.y * u.y;
  const strips: { lo: number; hi: number; low: Vec2[]; high: Vec2[] }[] = [];
  for (const corners of pieces) {
    const sides = corners.map(across);
    const lo = Math.min(...sides);
    const hi = Math.max(...sides);
    const low = corners.filter((_, k) => Math.abs((sides[k] as number) - lo) <= LAYER_MM).sort((p, q) => along(p) - along(q));
    const high = corners.filter((_, k) => Math.abs((sides[k] as number) - hi) <= LAYER_MM).sort((p, q) => along(p) - along(q));
    if (hi - lo < LAYER_MM || low.length !== 2 || high.length !== 2) return null;
    strips.push({ lo, hi, low, high });
  }
  strips.sort((p, q) => p.lo - q.lo);
  const near = (p: Vec2, q: Vec2): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= LAYER_MM;
  for (let k = 1; k < strips.length; k++) {
    const below = strips[k - 1] as (typeof strips)[number];
    const above = strips[k] as (typeof strips)[number];
    if (!near(below.high[0] as Vec2, above.low[0] as Vec2) || !near(below.high[1] as Vec2, above.low[1] as Vec2)) return null;
  }
  const bottom = strips[0] as (typeof strips)[number];
  // Round the footprint: up one end through each layer's corner, down the other.
  const outline = [bottom.low[0] as Vec2, bottom.low[1] as Vec2, ...strips.map((s) => s.high[1] as Vec2), ...[...strips].reverse().map((s) => s.high[0] as Vec2)];
  return { outline: dedupe(outline), layers: strips.map((s) => s.hi - s.lo) };
}
