import { triangulateSimplePolygon } from "../drawing/polygon-clip";
import { selfIntersects } from "../spaces/space-geometry";
import type { Beam, BimElement, Column, SectionPoint, Vec2 } from "../types";

/**
 * A beam's or column's own cross-section outline (`sectionOutline`): one closed
 * outline with no holes, in millimetres, in the convention the precast catalogue
 * already draws its sections with.
 *
 * - A beam's outline is across its line: `x` to the left of the line, looking
 *   from its start to its end, and `y` up, with the top of the section at
 *   `y = 0`. A section drawn off its line keeps that offset in `x`.
 * - A column's outline is its plan, in its own turned axes (`placement.rotationDeg`),
 *   around its `position`. A section drawn off its point keeps that offset.
 *
 * The member's box (a beam's `widthMm` / `depthMm`, a column's `size`) stays the
 * outline's outer box, so anything that reads only the box (an older release, a
 * reader that can't use an outline yet) draws and measures that box. The outline
 * counts only while that box still matches it: a member resized since gets a
 * rectangle of its new size, and undo brings the outline back.
 */

/** Corners one outline may have. A rolled section with its fillets drawn as short lines has about 24. */
export const SECTION_OUTLINE_MAX_POINTS = 256;
/** The furthest any corner may be from the member's line or point, mm (a member's largest stated width or depth). */
export const SECTION_OUTLINE_MAX_MM = 20_000;
/** How far the outline's box may be from the member's stated box and still be its section, mm. */
export const SECTION_BOX_MATCH_MM = 1;
/** The smallest section area kept, mm² (a 1 mm × 1 mm square). */
const MIN_AREA_MM2 = 1;

/** Twice the signed area: positive when counterclockwise. */
function area2(points: readonly SectionPoint[]): number {
  let a2 = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    a2 += p.x * q.y - q.x * p.y;
  }
  return a2;
}

/** Why `points` can't be a section outline, or null when it can. */
export function sectionOutlineProblem(points: readonly SectionPoint[]): string | null {
  if (points.length < 3) return "a section outline needs at least 3 corners";
  if (points.length > SECTION_OUTLINE_MAX_POINTS) return `a section outline can have at most ${SECTION_OUTLINE_MAX_POINTS} corners`;
  if (points.some((p) => typeof p !== "object" || p === null || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return "a section outline's corners must be finite numbers";
  if (points.some((p) => Math.abs(p.x) > SECTION_OUTLINE_MAX_MM || Math.abs(p.y) > SECTION_OUTLINE_MAX_MM)) return `a section outline must stay within ${SECTION_OUTLINE_MAX_MM / 1000} m of its member`;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    if (Math.hypot(q.x - p.x, q.y - p.y) < 1e-6) return "a section outline repeats a corner";
  }
  if (selfIntersects(points)) return "a section outline crosses itself";
  if (Math.abs(area2(points)) / 2 < MIN_AREA_MM2) return "a section outline has no area";
  return null;
}

/** The outline's outer box, mm. `width` across `x`, `depth` across `y`. */
export function sectionOutlineBox(points: readonly SectionPoint[]): { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number; readonly width: number; readonly depth: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, maxX, minY, maxY, width: maxX - minX, depth: maxY - minY };
}

/** The same outline, counterclockwise. */
export function counterClockwise(points: readonly SectionPoint[]): readonly SectionPoint[] {
  return Object.freeze((area2(points) < 0 ? [...points].reverse() : [...points]).map((p) => Object.freeze({ x: p.x, y: p.y })));
}

/** Area, centroid height and centroidal second moment about a horizontal axis of a simple outline (shoelace sums). */
export function sectionProperties(points: readonly SectionPoint[]): { readonly areaMm2: number; readonly cyMm: number; readonly ixMm4: number } {
  let a2 = 0;
  let cy6 = 0;
  let ix12 = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    const c = p.x * q.y - q.x * p.y;
    a2 += c;
    cy6 += (p.y + q.y) * c;
    ix12 += (p.y * p.y + p.y * q.y + q.y * q.y) * c;
  }
  const area = a2 / 2;
  const cy = cy6 / (3 * a2);
  const ixOrigin = ix12 / 12;
  return { areaMm2: Math.abs(area), cyMm: cy, ixMm4: Math.abs(ixOrigin - area * cy * cy) };
}

/**
 * The outline a beam or column is drawn with, counterclockwise, or null when it
 * has none: none stored, one that isn't a valid outline, or one whose box no
 * longer matches the member's stated box (it was resized since).
 */
export function memberSectionOutline(el: BimElement): readonly SectionPoint[] | null {
  if (el.kind !== "beam" && el.kind !== "column") return null;
  const raw: unknown = (el as Beam | Column).sectionOutline;
  if (!Array.isArray(raw) || sectionOutlineProblem(raw as SectionPoint[])) return null;
  const box = sectionOutlineBox(raw as SectionPoint[]);
  const near = (a: number, b: number | undefined) => typeof b === "number" && Math.abs(a - b) <= SECTION_BOX_MATCH_MM;
  const fits = el.kind === "beam" ? near(box.width, el.widthMm) && near(box.depth, el.depthMm) : near(box.width, el.size?.x) && near(box.depth, el.size?.y);
  return fits ? counterClockwise(raw as SectionPoint[]) : null;
}

/** Cross-section area of a beam or column with its own outline, mm², or null when it has none. */
export function memberSectionAreaMm2(el: BimElement): number | null {
  const outline = memberSectionOutline(el);
  return outline ? sectionProperties(outline).areaMm2 : null;
}

export interface SectionMesh {
  readonly positionsMm: number[];
  readonly indices: number[];
}

/**
 * A cross-section (`profile`, counterclockwise, x across to the left of the
 * member, y up from its top) swept straight from `start` (top at `zStart`) to
 * `end` (top at `zEnd`), as a closed mesh. Each face has its own corners, so
 * 3D shading stays flat; the two end caps are the profile triangulated.
 */
export function extrudeSection(profile: readonly SectionPoint[], start: Vec2, end: Vec2, zStart: number, zEnd: number): SectionMesh | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3 || profile.length < 3) return null;
  const nx = -dy / len;
  const ny = dx / len;
  const at = (q: SectionPoint, base: Vec2, z: number): readonly [number, number, number] => [base.x + nx * q.x, base.y + ny * q.x, z + q.y];
  const positionsMm: number[] = [];
  const indices: number[] = [];
  const vertex = (p: readonly [number, number, number]): number => {
    positionsMm.push(p[0], p[1], p[2]);
    return positionsMm.length / 3 - 1;
  };
  const n = profile.length;
  for (let i = 0; i < n; i++) {
    const a = profile[i]!;
    const b = profile[(i + 1) % n]!;
    const s0 = vertex(at(a, start, zStart));
    const s1 = vertex(at(b, start, zStart));
    const e1 = vertex(at(b, end, zEnd));
    const e0 = vertex(at(a, end, zEnd));
    indices.push(s0, s1, e1, s0, e1, e0);
  }
  // Triangulation returns original coordinates. Keep close profile corners
  // distinct even when a cut flange barely projects beyond its stem.
  const key = (q: { readonly x: number; readonly y: number }) => `${q.x},${q.y}`;
  const slot = new Map(profile.map((q, i) => [key(q), i] as const));
  const tris = triangulateSimplePolygon(profile.map((q) => ({ x: q.x, y: q.y })));
  const startCap = profile.map((q) => vertex(at(q, start, zStart)));
  const endCap = profile.map((q) => vertex(at(q, end, zEnd)));
  for (const [a, b, c] of tris) {
    const ia = slot.get(key(a));
    const ib = slot.get(key(b));
    const ic = slot.get(key(c));
    if (ia === undefined || ib === undefined || ic === undefined) continue;
    // Counterclockwise in (across, up) faces along the member: the end cap as is, the start cap reversed.
    indices.push(endCap[ia]!, endCap[ib]!, endCap[ic]!, startCap[ia]!, startCap[ic]!, startCap[ib]!);
  }
  return { positionsMm, indices };
}

/** World mm of a beam's top at each end: its level floor, its placement offsets and its vertical justification. */
export function beamTopZ(el: Beam, floorMm: number, depthMm: number): { readonly start: number; readonly end: number } {
  const p = el.placement?.kind === "line" ? el.placement : null;
  const vAlign = p?.vertical ?? "top";
  const zShift = vAlign === "bottom" ? depthMm : vAlign === "center" ? depthMm / 2 : 0;
  return { start: floorMm + (p?.startOffsetMm ?? 0) + zShift, end: floorMm + (p?.endOffsetMm ?? 0) + zShift };
}

/** A beam with its own outline as a closed mesh along its line, world mm, or null when it has none. */
export function beamSectionMesh(el: Beam, floorMm: number): SectionMesh | null {
  const outline = memberSectionOutline(el);
  if (!outline) return null;
  const box = sectionOutlineBox(outline);
  const z = beamTopZ(el, floorMm, box.depth);
  // The top of the section is the beam's top, whatever the outline's own y = 0.
  const fromTop = box.maxY === 0 ? outline : outline.map((q) => ({ x: q.x, y: q.y - box.maxY }));
  return extrudeSection(fromTop, el.start, el.end, z.start, z.end);
}

/** A column's plan outline in world mm, turned and placed, counterclockwise, or null when it has no outline of its own. */
export function columnSectionPlan(el: Column): readonly Vec2[] | null {
  const outline = memberSectionOutline(el);
  if (!outline) return null;
  const rad = el.placement?.kind === "point" && el.placement.rotationDeg ? (el.placement.rotationDeg * Math.PI) / 180 : 0;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return outline.map((q) => ({ x: el.position.x + q.x * cos - q.y * sin, y: el.position.y + q.x * sin + q.y * cos }));
}

/** An upright prism over a plan outline (counterclockwise, convex or not) from `z0` to `z1`, as a closed mesh. */
export function uprightSectionMesh(plan: readonly Vec2[], z0: number, z1: number): SectionMesh | null {
  if (plan.length < 3 || !(z1 > z0)) return null;
  const positionsMm: number[] = [];
  const indices: number[] = [];
  const vertex = (q: Vec2, z: number): number => {
    positionsMm.push(q.x, q.y, z);
    return positionsMm.length / 3 - 1;
  };
  const n = plan.length;
  for (let i = 0; i < n; i++) {
    const a = plan[i]!;
    const b = plan[(i + 1) % n]!;
    const a0 = vertex(a, z0);
    const b0 = vertex(b, z0);
    const b1 = vertex(b, z1);
    const a1 = vertex(a, z1);
    indices.push(a0, b0, b1, a0, b1, a1);
  }
  const key = (q: Vec2) => `${q.x},${q.y}`;
  const slot = new Map(plan.map((q, i) => [key(q), i] as const));
  const bottom = plan.map((q) => vertex(q, z0));
  const top = plan.map((q) => vertex(q, z1));
  for (const [a, b, c] of triangulateSimplePolygon(plan.map((q) => ({ x: q.x, y: q.y })))) {
    const ia = slot.get(key(a));
    const ib = slot.get(key(b));
    const ic = slot.get(key(c));
    if (ia === undefined || ib === undefined || ic === undefined) continue;
    indices.push(top[ia]!, top[ib]!, top[ic]!, bottom[ia]!, bottom[ic]!, bottom[ib]!);
  }
  return { positionsMm, indices };
}

/** One convex piece of a member's own section: a triangle of its outline at each end, world mm. */
export interface SectionPiece {
  readonly r0: readonly { readonly x: number; readonly y: number; readonly z: number }[];
  readonly r1: readonly { readonly x: number; readonly y: number; readonly z: number }[];
}

/**
 * A beam with its own outline as convex pieces (the outline's triangles swept along its line), world mm, for tests
 * that need convex bodies (clash). Null when it has none.
 */
export function beamSectionPieces(el: Beam, floorMm: number): readonly SectionPiece[] | null {
  const outline = memberSectionOutline(el);
  const dx = el.end.x - el.start.x;
  const dy = el.end.y - el.start.y;
  const len = Math.hypot(dx, dy);
  if (!outline || len < 1e-3) return null;
  const box = sectionOutlineBox(outline);
  const z = beamTopZ(el, floorMm, box.depth);
  const nx = -dy / len;
  const ny = dx / len;
  const at = (q: Vec2, base: Vec2, top: number) => ({ x: base.x + nx * q.x, y: base.y + ny * q.x, z: top + q.y - box.maxY });
  return triangulateSimplePolygon(outline.map((q) => ({ x: q.x, y: q.y }))).map((tri) => ({ r0: tri.map((q) => at(q, el.start, z.start)), r1: tri.map((q) => at(q, el.end, z.end)) }));
}

/** A column with its own outline as convex pieces (its plan's triangles from `z0` to `z1`), world mm. Null when it has none. */
export function columnSectionPieces(el: Column, z0: number, z1: number): readonly SectionPiece[] | null {
  const plan = columnSectionPlan(el);
  if (!plan || !(z1 > z0)) return null;
  return triangulateSimplePolygon(plan).map((tri) => ({ r0: tri.map((q) => ({ x: q.x, y: q.y, z: z0 })), r1: tri.map((q) => ({ x: q.x, y: q.y, z: z1 })) }));
}
