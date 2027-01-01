import {
  activeClassRegistry,
  componentBoxSpanMm,
  componentPlanOutline,
  isLiveElement,
  kindBodyBox,
  levelOf,
  sightBodyOf,
  beamSectionPieces,
  rectangularBeamPrism,
  rolledBeamLoft,
  columnSectionPieces,
  classMissingBodyOf,
  classSolidsOf,
  clipPolygonToConvex,
  columnVerticalSpan,
  modelLevels,
  normalizeLevelName,
  elementViewCategory,
  fittingBody,
  measuredTapDepth,
  TAP_FITTING,
  insulationEnvelope,
  kindRowOf,
  slabTop,
  surfaceFaceRow,
  sampleWallProfileMm,
  wallBaseAtMm,
  wallBodyProfile,
  wallProfileHasCrossSlope,
  wallCutsOf,
  wallSpan,
  flexPoints,
  type LinkedStraightBody,
  flexRings,
  hostVoidsOf,
  planHostHoles,
  inspectPlanRings,
  ringPoint,
  ringBoxRadius,
  saddleChordErrorMm,
  runOuterSize,
  segmentWidthAxis,
  straightPiece,
  tradeSizeEnvelope,
  mountedGeometry,
  meshFileBodyOf,
  partIsSlab,
  placedMeshLine,
  type MeshLineReader,
  mountedPositions,
  mountPoint,
  lyingConvexPieces,
  partConvexPieces,
  partMesh,
  partHollowPrisms,
  partJoinedPrisms,
  PartModelError,
  partGeometryReady,
  partClashCells,
  partClashGeometry,
  partThroughRings,
  partLabelOf,
  partToWorld,
  placedIntakePrimitives,
  resolveGeometry,
  runLabel,
  sampleSweptDiskCenterline,
  validSweptDiskRadii,
  type SweptDiskPath,
  sizeHeight,
  sizeWidth,
  sweepWitnessPrisms,
  widthAxisFor,
  type BimElement,
  type Vec2,
  type ClassSolidPart,
  type ConvexCell,
  type ConvexLoft,
  type CutBlock,
  type HollowPrism,
  type JoinedPrisms,
  type CutRecess,
  type ModelState,
  type UnitSystem,
  type PartInstance,
  type PartTypeElement,
  type ResolvedPrimitive,
  type Ring,
  type RunFitting,
  type RunPoint,
  type RunSize,
  type SweepState,
  type Vec3,
  partTypeIsFabric,
} from "@permitzip/bim-kernel";
import { UniformGrid } from "./spatial/grid";
import { areaConvexPieces, isConvexRing } from "./geometry/area-pieces";
import { storedDuct, storedEquipment, storedMark } from "./stored-mechanical";
import { PAST_SEAM_MM, recessedWallAsItIs, recessedWallPieces } from "./geometry/recessed-wall";
import { profiledWallOutlines, profiledWallPieces } from "./geometry/wall-pieces";
import { aabbOfPoints, boxConvex, growAabb, hullConvex, lessCut, loftConvex, p3, penetration, planarHull, prismConvex, type Aabb, type Convex, type ConvexCorners, type P3 } from "./geometry/convex";

type Elements = ModelState["elements"];

/**
 * Our elements as bodies for the clash rules: an axis-aligned box for the
 * broad phase (cheap, built for every element) and convex pieces for the
 * narrow phase (built only for candidate pairs).
 *
 * Runs use their outside envelope: the sheet-metal size plus an external
 * wrap (`runOuterSize`), the face other work has to clear. A modeled part is
 * tested by its individual extrusions when possible. Other solids use
 * the convex pieces of the same mesh the screen and
 * sheets draw (`partConvexPieces`), so a pipe through an air handler's hollow
 * is clear. Its feature boxes are only the broad-phase box. Simple parts, and
 * modeled ones before the geometry engine has loaded, use their primitives.
 */

const ROUND_SIDES = 12;
/** Legacy duct and equipment with no elevation of their own sit this far above their level (as `drawing/solids.ts` draws them). */
const LEGACY_ELEVATION_MM = 9 * 304.8;
const DEFAULT_WALL_HEIGHT_MM = 10 * 304.8;
/** A run or part whose level is missing is read at project zero (validation reports the missing level). */
const ASSUMED_FLOOR_FALLBACK = 0;

export type BodyRole = "mep" | "equipment" | "architecture" | "structure" | "roof";

export interface ElementShape {
  readonly role: BodyRole;
  /** Set when the element's height is assumed (a level name with no level element): it is only compared with others on that level name. */
  readonly layer?: string;
  /** Plain-words basis when a class body provider substituted an assumed dimension (e.g. default depth). */
  readonly assumed?: string;
  readonly box: Aabb;
  /** Built lazily; may throw for a part whose geometry doesn't resolve (callers report it). */
  readonly pieces: () => readonly Convex[];
  /**
   * A part that stands for a slab, its whole shape one mesh file: where a vertical line runs through it, read from the
   * file's own triangles (holes and inside corners stay open, as the convex pieces can't keep them). Null from it: the
   * file isn't loaded, or the mesh gives no clear answer at that point. Unset for any other element.
   */
  readonly line?: () => MeshLineReader | null;
  /**
   * A wall with recesses, as it is left. `pieces` are up to 12.7 mm thicker than that where little wall is left, so that
   * no clash with it is missed; its real distance to something is read here. Null when it has too many recesses to follow, and `pieces`
   * take some of them as wall. Unset for any other element.
   */
  readonly asItIs?: () => readonly Convex[] | null;
}

const sub3 = (a: RunPoint, b: RunPoint): RunPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add3 = (a: RunPoint, b: RunPoint): RunPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale3 = (a: RunPoint, k: number): RunPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const len3 = (a: RunPoint): number => Math.hypot(a.x, a.y, a.z);
const cross3 = (a: RunPoint, b: RunPoint): RunPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

export function levelElevation(elements: Elements, levelId: string): number {
  const level = elements[levelId];
  return level?.kind === "level" ? level.elevationMm : ASSUMED_FLOOR_FALLBACK;
}

/**
 * The floor an element drawn on a level stands on, mm above project zero:
 * the level its placement is on (by id), as the kernel reads it (`levelOf`).
 * A record with no level of its own (an older one, a traced one) is on the
 * level its partition names. When neither is a level of the model the floor
 * is assumed at project zero and `layer` is that name, so the body is only
 * compared with others that assume the same.
 */
export function placedFloor(elements: Elements, el: { readonly placement?: { readonly levelId?: string }; readonly partition?: { readonly level: string } }, levelElevationByName: (name: string) => number | null): { readonly floorMm: number; readonly layer: string | null } {
  const placed = el.placement?.levelId ? elements[el.placement.levelId] : undefined;
  if (placed?.kind === "level") return { floorMm: placed.elevationMm, layer: null };
  const name = el.partition?.level ?? "";
  const named = levelElevationByName(name);
  return named === null ? { floorMm: ASSUMED_FLOOR_FALLBACK, layer: name } : { floorMm: named, layer: null };
}

/** A section's width and height axes, facing along `along`. */
function sectionAxes(along: RunPoint, across: RunPoint): { readonly w: RunPoint; readonly h: RunPoint } {
  const t = scale3(along, 1 / Math.max(len3(along), 1e-9));
  const w = widthAxisFor(t, across);
  let h = cross3(t, w);
  const hl = len3(h);
  h = scale3(h, 1 / Math.max(hl, 1e-9));
  if (h.z < 0 || (Math.abs(h.z) < 1e-9 && h.y < 0)) h = scale3(h, -1);
  return { w, h };
}

/** A ring of a run's cross-section at `center`, facing along `along`; `across` is the width axis of one that stands plumb. */
function ring(center: RunPoint, along: RunPoint, size: RunSize, across: RunPoint = { x: 1, y: 0, z: 0 }, sides = ROUND_SIDES): P3[] {
  const { w, h } = sectionAxes(along, across);
  const hw = sizeWidth(size) / 2;
  const hh = sizeHeight(size) / 2;
  if (size.shape === "rect") {
    return [
      add3(center, add3(scale3(w, -hw), scale3(h, -hh))),
      add3(center, add3(scale3(w, hw), scale3(h, -hh))),
      add3(center, add3(scale3(w, hw), scale3(h, hh))),
      add3(center, add3(scale3(w, -hw), scale3(h, hh))),
    ];
  }
  const out: P3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    out.push(add3(center, add3(scale3(w, Math.cos(a) * hw), scale3(h, Math.sin(a) * hh))));
  }
  return out;
}

/** Sides of `roundRunSolid`, and how far outside the true circle its corners stand, as a share of the radius. */
const FINE_SIDES = 64;
export const FINE_ROUND_EXCESS = 1 / Math.cos(Math.PI / FINE_SIDES) - 1;
/**
 * A straight round run as one solid whose flats touch the true circle from outside, so a gap read from it is never
 * too big and is short by at most `FINE_ROUND_EXCESS` of the radius. Null for a flexible run or one with flat sides.
 */
export function roundRunSolid(elements: Elements, el: Extract<BimElement, { kind: "run_segment" }>): Convex | null {
  const outer = clashSize(el.size, el.insulation);
  if (el.flex || (outer.shape !== "round" && outer.shape !== "pipe")) return null;
  const z = levelElevation(elements, el.levelId), across = sizeWidth(outer) * (1 + FINE_ROUND_EXCESS);
  const a = { ...el.start, z: el.start.z + z }, b = { ...el.end, z: el.end.z + z };
  const along = sub3(b, a), size: RunSize = { shape: "round", diameter: across };
  return len3(along) < 1e-6 ? null : loftConvex(ring(a, along, size, undefined, FINE_SIDES), ring(b, along, size, undefined, FINE_SIDES));
}

/** Only a whole straight run has square ends and a known axis for the cylinder test. */
function straightRunSolid(from: RunPoint, to: RunPoint, along: RunPoint, size: RunSize, across?: RunPoint): Convex {
  const solid = ringLoft(from, to, along, size, across);
  return size.shape === "round" ? { ...solid, cylinder: { from, to, radiusMm: size.diameter / 2 } } : solid;
}

/** A linked file's straight run as one solid, from the axis and outside size the host fitted to its faces. */
export function linkedStraightSolid(body: LinkedStraightBody): Convex | null {
  const at = ([x, y, z]: readonly [number, number, number]) => ({ x, y, z }), a = at(body.from), b = at(body.to), along = sub3(b, a), long = len3(along);
  if (long < 1e-6) return null;
  if (body.shape === "round") return straightRunSolid(a, b, along, { shape: "round", diameter: body.widthMm });
  if (!body.side) return null;
  const side = at(body.side), up = scale3(cross3(along, side), 1 / long);
  const corners = (p: RunPoint): P3[] => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i = 0, j = 0]) => add3(p, add3(scale3(side, (i * body.widthMm) / 2), scale3(up, (j * body.heightMm) / 2))));
  return loftConvex(corners(a), corners(b));
}

/** A round section's corners sit on its circle, so each flat side falls short of it by this share of the radius. */
const ROUND_FACET = 1 - Math.cos(Math.PI / ROUND_SIDES);
/** The polygon round a curved section that surely holds it has twice the sides, so it is tangent wherever the corners are. */
const OUTER_SIDES = 2 * ROUND_SIDES;
const OUTLINE_SAMPLES = 720;

type Pt2 = { readonly x: number; readonly y: number };

/** A run section's real outline in its own plane, half axes `ha` and `hb`: a circle, or the kernel's flat oval. */
function outlineAt(shape: "round" | "oval", ha: number, hb: number): (phi: number) => Pt2 {
  if (shape === "round") return (phi) => ({ x: Math.cos(phi) * ha, y: Math.sin(phi) * hb });
  const flat: Ring = { center: { x: 0, y: 0, z: 0 }, a: { x: ha, y: 0, z: 0 }, b: { x: 0, y: hb, z: 0 }, shape: "oval" };
  return (phi) => ringPoint(flat, phi);
}

/** The furthest the outline stands outside a convex polygon. Read at many points, so it doesn't rest on the polygon being any particular curve's. */
function standsOutMm(outline: (phi: number) => Pt2, corners: readonly Pt2[]): number {
  let most = 0;
  for (let k = 0; k < OUTLINE_SAMPLES; k++) {
    const q = outline((2 * Math.PI * k) / OUTLINE_SAMPLES);
    let nearest = Infinity;
    for (const [i, p0] of corners.entries()) {
      const p1 = corners[(i + 1) % corners.length] ?? p0;
      const ex = p1.x - p0.x, ey = p1.y - p0.y;
      const t = Math.max(0, Math.min(1, ((q.x - p0.x) * ex + (q.y - p0.y) * ey) / Math.max(ex * ex + ey * ey, 1e-12)));
      nearest = Math.min(nearest, Math.hypot(q.x - p0.x - t * ex, q.y - p0.y - t * ey));
    }
    most = Math.max(most, nearest);
  }
  // Between two samples the outline can stand a hair further out than either.
  return most * 1.001 + 1e-6;
}

/** A convex polygon (anticlockwise) with every side moved out by `d`: it holds everything within `d` of the original. */
function grown(corners: readonly Pt2[], d: number): Pt2[] {
  const n = corners.length;
  const normal = (i: number): Pt2 => {
    const p0 = corners[i] ?? { x: 0, y: 0 }, p1 = corners[(i + 1) % n] ?? p0;
    const l = Math.max(Math.hypot(p1.x - p0.x, p1.y - p0.y), 1e-12);
    return { x: (p1.y - p0.y) / l, y: -(p1.x - p0.x) / l };
  };
  return corners.map((p, i) => {
    const n1 = normal((i + n - 1) % n), n2 = normal(i);
    const k = d / Math.max(1 + n1.x * n2.x + n1.y * n2.y, 1e-9);
    return { x: p.x + (n1.x + n2.x) * k, y: p.y + (n1.y + n2.y) * k };
  });
}

interface SectionFit {
  /** How far the real outline stands outside the sampled corners. */
  readonly facetMm: number;
  /** A polygon that holds the whole real outline, in the same plane. */
  readonly outer: readonly Pt2[];
}

const sectionFits = new Map<string, SectionFit>();

/**
 * How a curved section's sampled ring sits against its real outline. A gap
 * measured on the ring is the most the real gap can be; one measured on
 * `outer` is the least it can be.
 */
function sectionFit(shape: "round" | "oval", ha: number, hb: number, corners: readonly Pt2[], key: string): SectionFit {
  const known = sectionFits.get(key);
  if (known) return known;
  const outline = outlineAt(shape, ha, hb);
  const round = shape === "round" && ha === hb;
  // Corners half a step round from the ring's: grown out, its sides touch the curve at the ring's corners and mid-sides.
  const around = Array.from({ length: OUTER_SIDES }, (_, i) => outline(((2 * i + 1) * Math.PI) / OUTER_SIDES));
  const fit: SectionFit = {
    facetMm: round ? ha * ROUND_FACET : standsOutMm(outline, corners),
    outer: grown(around, round ? ha * (1 - Math.cos(Math.PI / OUTER_SIDES)) : standsOutMm(outline, around)),
  };
  if (sectionFits.size > 4096) sectionFits.clear();
  sectionFits.set(key, fit);
  return fit;
}

/** The fit of a run section to the ring `ring()` draws for it (an oval as an ellipse, which sits inside the flat oval). Null for a rectangle: it is exact. */
function straightFit(size: RunSize): SectionFit | null {
  if (size.shape === "rect") return null;
  const hw = sizeWidth(size) / 2, hh = sizeHeight(size) / 2;
  const corners = Array.from({ length: ROUND_SIDES }, (_, i) => {
    const a = (2 * Math.PI * i) / ROUND_SIDES;
    return { x: Math.cos(a) * hw, y: Math.sin(a) * hh };
  });
  return sectionFit(size.shape === "oval" ? "oval" : "round", hw, hh, corners, `s${size.shape}|${hw}|${hh}`);
}

/** The fit of a kernel section to the ring `tubePieces` samples from it, mapped back into its plane. Null for a rectangle, and for a saddle, which bends every point. */
function kernelRingFit(section: Ring): { readonly fit: SectionFit; readonly place: (q: Pt2) => P3 } | null {
  if (section.shape === "rect") return null;
  const ha = len3(section.a), hb = len3(section.b);
  if (!(ha > 0 && hb > 0)) return null;
  const shape = section.shape === "oval" ? "oval" : "round";
  const flat: Ring = { center: { x: 0, y: 0, z: 0 }, a: { x: ha, y: 0, z: 0 }, b: { x: 0, y: hb, z: 0 }, shape };
  const corners = Array.from({ length: ROUND_SIDES }, (_, i) => ringPoint(flat, (2 * Math.PI * i) / ROUND_SIDES));
  const fit = sectionFit(shape, ha, hb, corners, `k${shape}|${ha}|${hb}`);
  const place = (q: Pt2): P3 => {
    const p = add3(section.center, add3(scale3(section.a, q.x / ha), scale3(section.b, q.y / hb)));
    return p3(p.x, p.y, p.z);
  };
  return { fit, place };
}

/** A straight piece of run between two section centres. A curved one also says how far its real surface stands outside it, and what surely holds it. */
function ringLoft(a: RunPoint, b: RunPoint, along: RunPoint, size: RunSize, across: RunPoint = { x: 1, y: 0, z: 0 }): Convex {
  const solid = loftConvex(ring(a, along, size, across), ring(b, along, size, across));
  const fit = straightFit(size);
  if (!fit) return solid;
  const { w, h } = sectionAxes(along, across);
  const at = (c: RunPoint) => (q: Pt2): P3 => {
    const p = add3(c, add3(scale3(w, q.x), scale3(h, q.y)));
    return p3(p.x, p.y, p.z);
  };
  return { ...solid, facetMm: fit.facetMm, outer: loftConvex(fit.outer.map(at(a)), fit.outer.map(at(b))) };
}

/** Loft the same consecutive sections used in the kernel's flex and fitting
 * surfaces. Four corners represent a rectangle exactly. Curves use the
 * clash engine's usual sampling count. */
function tubePieces(rings: readonly Ring[], z: number): Convex[] {
  const pieces: Convex[] = [];
  let previous: { readonly corners: P3[]; readonly section: Ring } | undefined;
  const lift = (p: P3): P3 => p3(p.x, p.y, p.z + z);
  for (const section of rings) {
    const corners = section.shape === "rect";
    const current = Array.from({ length: corners ? 4 : ROUND_SIDES }, (_, i) => {
      const p = ringPoint(section, corners ? (2 * i + 1) * Math.PI / 4 : 2 * Math.PI * i / ROUND_SIDES);
      return p3(p.x, p.y, p.z + z);
    });
    if (previous) {
      const solid = loftConvex(previous.corners, current);
      const before = previous.section.shape === "rect" ? null : kernelRingFit(previous.section);
      const after = section.shape === "rect" ? null : kernelRingFit(section);
      const curved = previous.section.shape !== "rect" || section.shape !== "rect";
      if (!curved) pieces.push(solid);
      else {
        // A curved end that can't be fitted (a saddle) still falls short of its curve: say by how much, and hold no outer piece.
        const facetMm = Math.max(before?.fit.facetMm ?? 0, after?.fit.facetMm ?? 0, curvedRingFacetMm(previous.section), curvedRingFacetMm(section));
        const outerOf = (s: Ring, f: typeof before, c: P3[]): P3[] | null => s.shape === "rect" ? c : f && !s.saddle ? f.fit.outer.map((q) => lift(f.place(q))) : null;
        const o0 = outerOf(previous.section, before, previous.corners), o1 = outerOf(section, after, current);
        pieces.push({ ...solid, facetMm, ...(o0 && o1 && o0.length === o1.length ? { outer: loftConvex(o0, o1) } : {}) });
      }
    }
    previous = { corners: current, section };
  }
  return pieces;
}

/** Projection onto the host removes the planar error along its normal.
 * The saddle's own normal error is perpendicular to what remains. */
function curvedRingFacetMm(section: Ring): number {
  const planar = section.shape === "rect" ? 0 : Math.max(len3(section.a), len3(section.b)) * ROUND_FACET;
  return section.saddle ? Math.hypot(planar, saddleChordErrorMm(section, ROUND_SIDES)) : planar;
}

/** A section with flat sides: turning it about its travel changes what it hits. A round one reads the same either way. */
export function hasFlatSides(size: RunSize): boolean {
  return size.shape === "rect" || size.shape === "oval";
}

/**
 * The width axis a fitting's library body has at a port, from the body itself (`fittingBody`, what 3D and the sheets
 * draw): the level direction of its section nearest that port. Undefined for a fitting drawn without a library body,
 * which every view draws port to centre with its width along X.
 */
function fittingBodyWidthAt(elements: Elements, f: RunFitting, port: RunPoint): RunPoint | undefined {
  if (f.family === undefined) return undefined;
  let width: RunPoint | undefined;
  let nearest = Infinity;
  for (const tube of fittingBody(elements, f).tubes) {
    for (const section of tube.rings) {
      const away = len3(sub3(section.center, port));
      if (away >= nearest) continue;
      nearest = away;
      width = section.a;
    }
  }
  if (!width) return undefined;
  const level = { x: width.x, y: width.y, z: 0 };
  return len3(level) > 1e-6 ? level : undefined;
}

/** Same threshold as widthAxisFor: only these legs read the fallback axis. */
function plumbSection(delta: RunPoint): boolean {
  return Math.abs(delta.z) >= 0.999 * len3(delta);
}

/** A plumb rectangular section may turn about its axis. Enclose even its furthest corner at every turn. */
function halfExtent(size: RunSize, plumb = false): number {
  if (plumb && size.shape === "rect") return Math.hypot(size.width, size.height) / 2;
  return Math.max(sizeWidth(size), sizeHeight(size)) / 2;
}

function lineBox(a: RunPoint, b: RunPoint, half: number): Aabb {
  return {
    min: p3(Math.min(a.x, b.x) - half, Math.min(a.y, b.y) - half, Math.min(a.z, b.z) - half),
    max: p3(Math.max(a.x, b.x) + half, Math.max(a.y, b.y) + half, Math.max(a.z, b.z) + half),
  };
}

/** A placed part's primitives, already mounted in its local frame, as world convex pieces. */
export function partPieces(el: PartInstance, prims: readonly ResolvedPrimitive[], z: number): Convex[] {
  return placedPieces(el, prims, z, { prism: prismConvex, cylinder: ringLoft, loft: loftConvex });
}

/** A placed part's primitives in world coordinates, each built by `make`: as clash pieces, or only their corners when a box is all that is needed. */
function placedPieces<T>(el: PartInstance, prims: readonly ResolvedPrimitive[], z: number, make: {
  prism(outline: readonly Vec2[], z0: number, z1: number): T;
  cylinder(a: RunPoint, b: RunPoint, along: RunPoint, size: RunSize): T;
  loft(a: readonly P3[], b: readonly P3[]): T;
}): T[] {
  const world = (x: number, y: number) => partToWorld(el, { x, y });
  const pieces: T[] = [];
  for (const prim of prims) {
    if (prim.kind === "box") {
      const [cx, cy, cz] = prim.center;
      const [sx, sy, sz] = prim.size;
      if (!(sx > 0 && sy > 0 && sz > 0)) continue;
      const outline = [world(cx - sx / 2, cy - sy / 2), world(cx + sx / 2, cy - sy / 2), world(cx + sx / 2, cy + sy / 2), world(cx - sx / 2, cy + sy / 2)];
      pieces.push(make.prism(outline, z + cz - sz / 2, z + cz + sz / 2));
    } else if (prim.kind === "cylinder") {
      const [cx, cy, cz] = prim.center;
      const h = prim.height / 2;
      if (!(prim.radius > 0 && h > 0)) continue;
      const axis = prim.axis === "z" ? { x: 0, y: 0, z: 1 } : prim.axis === "x" ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      const at = (lx: number, ly: number, lz: number): RunPoint => {
        const q = world(lx, ly);
        return { x: q.x, y: q.y, z: z + lz };
      };
      const c0 = at(cx - axis.x * h, cy - axis.y * h, cz - axis.z * h);
      const c1 = at(cx + axis.x * h, cy + axis.y * h, cz + axis.z * h);
      const along = sub3(c1, c0);
      const round: RunSize = { shape: "round", diameter: prim.radius * 2 };
      pieces.push(make.cylinder(c0, c1, along, round));
    } else if (prim.kind === "lying_extrusion") {
      // Stood on its side: a notched cross-section (an L, a Z) is split into convex pieces too, never more than its box.
      const at = (q: readonly [number, number, number]): P3 => {
        const w = world(q[0], q[1]);
        return p3(w.x, w.y, z + q[2]);
      };
      for (const [r0, r1] of lyingConvexPieces(prim)) pieces.push(make.loft(r0.map(at), r1.map(at)));
    } else {
      if (prim.profile.length < 3 || !(prim.height > 0)) continue;
      const outline = prim.profile.map((q) => world(q.x, q.y));
      // A notched outline (an L) is split into convex pieces, as a slab's is: its hull would fill the notch.
      const plan = isConvexRing(outline) ? [convexHull2(outline)] : areaConvexPieces(outline);
      for (const ring of plan) pieces.push(make.prism(ring, z + prim.z, z + prim.z + prim.height));
    }
  }
  return pieces;
}

/** A modeled part's solid as placed convex pieces, before connector accessories; null when this process can't build it, so its feature boxes stand in. */
function modeledPartPieces(type: PartTypeElement, el: PartInstance, z: number): Convex[] | null {
  if (!partGeometryReady()) return null;
  const out: Convex[] = [];
  let solid: ReturnType<typeof partConvexPieces>;
  try {
    // Medium detail: the body sheets draw, without fine-only grooves and louvres (which only take material away).
    solid = partConvexPieces(type.definition, el.values, "medium");
  } catch (err) {
    // not skipped: the part's feature boxes are checked instead, and each finding says so. An imported body this process hasn't loaded (a script never has one) must not stop the check of every other part.
    if (err instanceof PartModelError) return null;
    throw err;
  }
  for (const piece of solid.pieces) {
    const mounted = mountedPositions(piece.positions, el.mount);
    const pts: P3[] = [];
    for (let i = 0; i + 2 < mounted.length; i += 3) {
      const w = partToWorld(el, { x: mounted[i] ?? 0, y: mounted[i + 1] ?? 0 });
      pts.push(p3(w.x, w.y, z + (mounted[i + 2] ?? 0)));
    }
    out.push(hullConvex(pts, piece.indices));
  }
  return out;
}

/**
 * Before the geometry engine loads, a part whose whole shape is one loaded mesh file, as one convex piece: the plan
 * hull of the file's own points over their height, as a linked body is read. Never past the part's box, and closer
 * than its feature boxes for a turned or triangular body. Null for any other part, or a file not loaded.
 */
function meshFileOutlinePiece(type: PartTypeElement, el: PartInstance, z: number): Convex | null {
  if (!meshFileBodyOf(type.definition)) return null;
  let positions: ArrayLike<number>;
  try {
    positions = partMesh(type.definition, el.values, "medium").positions;
  } catch {
    // not skipped: the part is then read by its feature boxes, as before this piece existed
    return null;
  }
  const mounted = mountedPositions(positions, el.mount);
  const plan: { x: number; y: number }[] = [];
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i + 2 < mounted.length; i += 3) {
    plan.push(partToWorld(el, { x: mounted[i] ?? 0, y: mounted[i + 1] ?? 0 }));
    const h = z + (mounted[i + 2] ?? 0);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  const ring = convexHull2(plan);
  return ring.length >= 3 && hi > lo ? prismConvex(ring, lo, hi) : null;
}

/** A type + size's cells with their face and edge directions, in the part's own frame. The kernel keeps one list per type + size. */
const cellHulls = new WeakMap<readonly CutBlock[], readonly { readonly whole: Convex; readonly cells: readonly Convex[] }[]>();

function hullsOf(blocks: readonly CutBlock[]) {
  let hulls = cellHulls.get(blocks);
  if (!hulls) {
    const solid = ({ points, faces }: ConvexCell) => hullConvex(points.map(([x, y, z]) => p3(x, y, z)), faces.flatMap(([first = 0, ...rest]) => rest.slice(1).flatMap((id, i) => [first, rest[i] ?? first, id])));
    hulls = blocks.filter(({ cells }) => cells.length > 0).map(({ whole, cells }) => {
      const uncut = solid(whole);
      return { whole: uncut, cells: cells.map((cell) => (cell === whole ? uncut : solid(cell))) };
    });
    cellHulls.set(blocks, hulls);
  }
  return hulls;
}

/** A part with holes, notches, bends or turned shapes as its exact convex cells, placed. */
function placedCells(blocks: readonly CutBlock[], part: PartInstance, baseMm: number): Convex[] {
  const at = prismPlacement(part, baseMm);
  // A placement turns and moves, so directions only turn. Turned about the origin, they keep their precision far out on a site.
  const turned = prismPlacement({ ...part, position: { x: 0, y: 0 } }, 0);
  const place = (hull: Convex, uncut?: Convex): Convex => ({
    points: hull.points.map(({ x, y, z }) => at([x, y, z])),
    normals: hull.normals.map(({ x, y, z }) => turned([x, y, z])),
    edges: hull.edges.map(({ x, y, z }) => turned([x, y, z])),
    topology: hull.topology,
    uncut,
  });
  return hullsOf(blocks).flatMap(({ whole, cells }) => {
    const uncut = place(whole);
    return cells.map((cell) => place(cell, uncut));
  });
}

/** Mark only a fallback actually used by the narrow phase, for reporting. */
type PartApproximation = "mesh" | "mesh outline" | "features" | "loft envelopes";
const approximations = new WeakMap<readonly Convex[], PartApproximation>();
/** The fallback used for these pieces, independent of how a finding describes it. */
export function partShapeBasis(pieces: readonly Convex[]): PartApproximation | undefined {
  return approximations.get(pieces);
}
export function usesMeshHulls(pieces: readonly Convex[]): boolean {
  return partShapeBasis(pieces) === "mesh";
}
/** Pieces only roughly the part's shape: the mesh file's plan hull before the geometry engine loads, or feature boxes. */
export function coarsePieces(pieces: readonly Convex[]): boolean {
  const source = approximations.get(pieces);
  return source === "mesh outline" || source === "features";
}
export function partApproximation(pieces: readonly Convex[]): string | undefined {
  const source = partShapeBasis(pieces);
  return source === "mesh" ? "mesh hulls" : source === "features" ? "feature boxes" : source === "mesh outline" ? "the mesh file's plan hull" : source;
}

/**
 * Whether a part was measured on an outline round it, holes filled, and not on its own shape: boxes round its features,
 * envelopes round its lofts, or, before the geometry engine loads, the plan hull of its mesh file.
 */
export function measuredOnOutline(pieces: readonly Convex[]): boolean {
  const source = partShapeBasis(pieces);
  return source === "features" || source === "loft envelopes" || source === "mesh outline";
}

/**
 * A clash finding as far as the measured shapes bear it out. Without the solid
 * engine, a part whose shape can't be split exactly is measured on boxes round
 * its features, holes filled. An overlap with those is a place to look: it
 * says so, and is a warning at most.
 */
export function measuredFinding<S extends "error" | "warning" | "info">(severity: S, message: string, bodies: readonly (readonly Convex[])[], nominal?: string): { readonly severity: S | "warning"; readonly message: string } {
  const basis = [...new Set(bodies.map(partApproximation).filter(Boolean).sort()), nominal].filter(Boolean).join(", ");
  if (bodies.some(measuredOnOutline)) return { severity: severity === "error" ? "warning" : severity, message: `Measured on an outline box (${basis}): ${message}` };
  return { severity, message: basis ? `Approximate (${basis}): ${message}` : message };
}

/** Narrow phase metadata shares the lifetime of the spatial index's cached pieces.
 * Only a proved through extrusion (no attached solids) can occupy a host opening. */
const hollowBodies = new WeakMap<readonly Convex[], readonly (readonly P3[])[]>();
export function boreEntries(pieces: readonly Convex[]): readonly (readonly P3[])[] {
  return hollowBodies.get(pieces) ?? [];
}
export function isHollowBody(pieces: readonly Convex[]): boolean {
  return hollowBodies.has(pieces);
}

/** `isHollowBody` of a placed part, read from its profiles: asking builds no solid, which takes milliseconds per type. */
export function isHollowPart(elements: ModelState["elements"], part: PartInstance): boolean {
  const type = elements[part.typeId];
  if (type?.kind !== "part_type" || !partHollowPrisms(type.definition, part.values)) return false;
  const resolved = partPrimitives(type, part);
  return !("error" in resolved) && resolved.extras.length === 0;
}

function prismPlacement(part: PartInstance, baseMm: number) {
  const place = (point: Vec3) => {
    const [x, y, z] = mountPoint(part.mount, point);
    const world = partToWorld(part, { x, y });
    return p3(world.x, world.y, z + baseMm);
  };
  return place;
}

function placePrisms(prisms: readonly (readonly [readonly Vec3[], readonly Vec3[]])[], part: PartInstance, baseMm: number): Convex[] {
  const place = prismPlacement(part, baseMm);
  return prisms.map(([start, end]) => loftConvex(start.map(place), end.map(place)));
}

/** What each size of part is made of, in its own frame, kept as long as the kernel keeps the prisms it is made from. */
const materialPieces = new WeakMap<readonly JoinedPrisms[], readonly ConvexCorners[]>();
function lessCuts(joined: readonly JoinedPrisms[]): readonly ConvexCorners[] {
  const known = materialPieces.get(joined);
  if (known) return known;
  const local = ([start, end]: HollowPrism) => loftConvex(start.map((q) => p3(...q)), end.map((q) => p3(...q)));
  const out = joined.flatMap(({ material, cuts }) => {
    const taken = cuts.map(local);
    return material.flatMap((prism) => taken.reduce<ConvexCorners | null>((left, cut) => left && lessCut(left, cut), local(prism)) ?? []);
  });
  materialPieces.set(joined, out);
  return out;
}

/**
 * A placed part's material with its hollows open and its ends mitred: never less than its solid (`lessCut`), so what
 * clears it clears the part. Null when it can't be read that closely, which proves nothing.
 */
export function partMaterialPieces(elements: ModelState["elements"], part: PartInstance): readonly ConvexCorners[] | null {
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return null;
  const resolved = partPrimitives(type, part);
  if ("error" in resolved) return null;
  const z = levelElevation(elements, part.levelId) + part.offsetMm;
  if (!type.definition.model) return partPieces(part, [...resolved.prims, ...resolved.extras], z);
  const joined = partJoinedPrisms(type.definition, part.values);
  const place = prismPlacement(part, z);
  return joined && [
    ...lessCuts(joined).map(({ points, topology }) => ({ points: points.map(({ x, y, z: up }) => place([x, y, up])), topology })),
    ...partPieces(part, resolved.extras, z),
  ];
}

/** Place the exact witness prisms in the model's coordinate frame. */
export function sweepWitnessPieces(state: SweepState, part: PartInstance, baseMm: number): Convex[] {
  return placePrisms(sweepWitnessPrisms(state), part, baseMm);
}

/** Convex hull of plan points (counter-clockwise). */
export function convexHull2(points: ReadonlyArray<{ readonly x: number; readonly y: number }>): Array<{ x: number; y: number }> {
  return planarHull(points.map(({ x, y }) => ({ x, y })));
}

/** A part's mounted feature primitives, or the reason they don't resolve. */
export function partPrimitives(type: PartTypeElement, part: PartInstance, onUnread?: (err: unknown) => void): { prims: ResolvedPrimitive[]; extras: ResolvedPrimitive[] } | { error: string } {
  try {
    const prims = mountedGeometry(resolveGeometry(type.definition, part.values, onUnread), part.mount);
    // Connector accessories follow their mounted connector. Resolve them once,
    // including instance overrides, for the spatial index and every narrow phase.
    const extras = part.intakes || type.definition.connectors.some(c => c.intake) ? placedIntakePrimitives(type, part) : [];
    return { prims, extras };
  } catch (err) {
    // not skipped: the reason goes to the caller, which reports it
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

function primsBox(el: PartInstance, prims: readonly ResolvedPrimitive[], z: number): Aabb | null {
  const rings = placedPieces(el, prims, z, {
    prism: (outline, z0, z1) => [z0, z1].flatMap((h) => outline.map((p) => p3(p.x, p.y, h))),
    cylinder: (a, b, along, size) => [...ring(a, along, size), ...ring(b, along, size)],
    loft: (a, b) => [...a, ...b],
  });
  return rings.length ? aabbOfPoints(rings.flat()) : null;
}

function tiltedZAt(z: number, tilt: { readonly at: { readonly x: number; readonly y: number }; readonly rise: { readonly x: number; readonly y: number } } | undefined, q: { readonly x: number; readonly y: number }): number {
  return tilt ? z + tilt.rise.x * (q.x - tilt.at.x) + tilt.rise.y * (q.y - tilt.at.y) : z;
}

/** Match the drawing's whole-set radius check, then use the same clipping
 * as straight round tracks on each sampled span of a hosted sweep. */
function diskPieces(paths: readonly SweptDiskPath[], out: Convex[], wall?: WallBody): void {
  if (paths.some(p => !validSweptDiskRadii(p.radiusMm, p.innerRadiusMm))) return;
  const samples = paths.map(path => sampleSweptDiskCenterline(path, 2));
  if (samples.some(pts => pts.length < 2)) return;
  for (const [index, path] of paths.entries()) {
    const pts = samples[index];
    if (!pts) return;
    const size: RunSize = { shape: "round", diameter: path.radiusMm * 2 };
    // Test the full section of each track independently, as for a straight run.
    const within = wall !== undefined && pts.every((p, i) => {
      const previous = pts[i - 1];
      return !previous || runWithinWall(previous, p, size, wall);
    });
    if (within && wall.recesses.length === 0) continue;
    let a: RunPoint | undefined;
    for (const b of pts) {
      if (a) {
        // The centreline sampler already removes coincident stations.
        if (wall) runOutsideWall(a, b, size, wall, out, within);
        else {
          const along = sub3(b, a);
          out.push(ringLoft(a, b, along, size));
        }
      }
      a = b;
    }
  }
}

/**
 * A member's section swept as convex pieces (the kernel's `sweptSectionPieces`: a precast tee's mesh carries them, a
 * member with its own outline gives them), each as its convex body. The one way a member is tested by its section.
 */
function sectionPieceConvexes(pieces: readonly ConvexLoft[]): Convex[] {
  return pieces.filter((piece) => piece.r0.length >= 3 && piece.r0.length === piece.r1.length).map((piece) => loftConvex(piece.r0.map((q) => p3(q.x, q.y, q.z)), piece.r1.map((q) => p3(q.x, q.y, q.z))));
}

export function classSolidConvexes(parts: readonly ClassSolidPart[]): Convex[] {
  const out: Convex[] = [];
  for (const part of parts) {
    const s = part.shape;
    if (s.form === "prism" && s.outline.length >= 3) {
      out.push(prismConvex(s.outline, s.z0, s.z1));
    } else if (s.form === "run") {
      // A straight run of one cross-section (a track, a shaft): its section swept from `a` to `b`, as a run segment is.
      const along = sub3(s.b, s.a);
      if (len3(along) >= 1e-6) out.push(ringLoft(s.a, s.b, along, s.size));
    } else if (s.form === "prisms") {
      for (const b of s.blocks) {
        if (b.outline.length < 3) continue;
        if (b.tilt0 || b.tilt1) {
          const r0 = b.outline.map((q) => p3(q.x, q.y, tiltedZAt(b.z0, b.tilt0, q)));
          const r1 = b.outline.map((q) => p3(q.x, q.y, tiltedZAt(b.z1, b.tilt1, q)));
          out.push(loftConvex(r0, r1));
        } else {
          out.push(prismConvex(b.outline, b.z0, b.z1));
        }
      }
    } else if (s.form === "swept_disk") {
      diskPieces(s.paths, out);
    } else if (s.form === "mesh" && s.convex) {
      // A mesh is tested by the convex pieces its add-on gives (a double tee's flange and each stem), never by its hull,
      // which would fill the troughs between the stems. A mesh with none gives no piece here: the record keeps its own box.
      out.push(...sectionPieceConvexes(s.convex));
    }
  }
  return out;
}

/** How far a door's or window's piece may stand proud of its wall and still be the wall's (a frame, trim, a sill), mm. */
const PROUD_OF_WALL_MM = 50;

/** A wall as the lint draws it: along `u` from `start`, `half` its thickness to each side, from `baseZ` to `topZ`. */
interface WallBody {
  readonly start: { readonly x: number; readonly y: number };
  readonly u: { readonly x: number; readonly y: number };
  readonly length: number;
  readonly half: number;
  /** The elevation of the level it stands on. */
  readonly floor: number;
  readonly baseZ: number;
  readonly topZ: number;
  /** The level name its height was assumed from, when no level gives it. */
  readonly layer: { readonly layer: string } | Record<string, never>;
  /** Where the wall isn't solid: the recesses the kernel cuts into it. */
  readonly recesses: readonly CutRecess[];
}

function wallBody(elements: Elements, el: Extract<BimElement, { kind: "wall" }>, levelElevationByName: (name: string) => number | null): WallBody | null {
  const dx = el.end.x - el.start.x;
  const dy = el.end.y - el.start.y;
  const l = Math.hypot(dx, dy);
  if (l < 1e-6) return null;
  const named = levelElevationByName(el.partition?.level ?? "");
  const hasPlacementLevel = el.placement?.kind === "line" && Boolean(el.placement.levelId) && elements[el.placement.levelId]?.kind === "level";
  const floor = hasPlacementLevel && el.placement?.kind === "line" ? levelElevation(elements, el.placement.levelId) : (named ?? 0);
  const baseZ = floor + wallBaseAtMm(el, l / 2);
  const height = el.height > 0 ? el.height : DEFAULT_WALL_HEIGHT_MM;
  return { start: el.start, u: { x: dx / l, y: dy / l }, length: l, half: el.thickness / 2, floor, baseZ, topZ: baseZ + height, layer: !hasPlacementLevel && named === null ? { layer: el.partition?.level ?? "" } : {}, recesses: el.cuts ? wallCutsOf(elements, el).recesses : [] };
}

/**
 * A wall's base and top at a station along it, as elevations. `body` is its
 * indexed body, whose box runs from the wall's lowest base to its highest
 * top: a wall under a sloped roof, or with a stepped top, is lower elsewhere.
 */
export function wallHeightsAt(wall: Extract<BimElement, { kind: "wall" }>, body: { readonly box: Aabb }, stationMm: number): { readonly baseMm: number; readonly topMm: number } {
  const { min, max } = body.box;
  const floor = min.z - wallSpan(wall).base;
  const { baseMm, topMm } = sampleWallProfileMm(wall, stationMm, max.z - min.z);
  return { baseMm: floor + baseMm, topMm: floor + topMm };
}

/** True when the point is in the wall, give or take `PROUD_OF_WALL_MM`. */
function pointWithinWall(x: number, y: number, z: number, w: WallBody): boolean {
  const t = PROUD_OF_WALL_MM;
  const rx = x - w.start.x;
  const ry = y - w.start.y;
  const along = rx * w.u.x + ry * w.u.y;
  const across = ry * w.u.x - rx * w.u.y;
  return along >= -t && along <= w.length + t && Math.abs(across) <= w.half + t && z >= w.baseZ - t && z <= w.topZ + t;
}

function runWithinWall(a: RunPoint, b: RunPoint, size: RunSize, w: WallBody): boolean {
  const along = sub3(b, a);
  if (len3(along) < 1e-6) return true;
  return [a, b].every(p => ring(p, along, size).every(q => pointWithinWall(q.x, q.y, q.z, w)));
}

/** True when a class body part stays in the wall: every corner of its outline, at its bottom and its top, or of a run's section at both its ends. Other forms are kept. */
function partWithinWall(part: ClassSolidPart, w: WallBody): boolean {
  const s = part.shape;
  if (s.form === "prism") return s.outline.every((q) => pointWithinWall(q.x, q.y, s.z0, w) && pointWithinWall(q.x, q.y, s.z1, w));
  if (s.form === "prisms") return s.blocks.every((b) => b.outline.every((q) => pointWithinWall(q.x, q.y, tiltedZAt(b.z0, b.tilt0, q), w) && pointWithinWall(q.x, q.y, tiltedZAt(b.z1, b.tilt1, q), w)));
  if (s.form === "run") return runWithinWall(s.a, s.b, s.size, w);
  return false;
}

const AXES = [0, 1, 2] as const;

/**
 * A run's pieces outside the host wall box `[0, w.length] x [-w.half, w.half] x [w.baseZ, w.topZ]`: its
 * centreline is clipped to the box and its section swept along what is left on either side (none, one
 * or two pieces). A track that starts in the wall and runs into the room keeps only its length in the
 * room, so a duct in the wall is the wall's clash alone, as `prismOutsideWall` does for prisms.
 * What is in one of the wall's recesses is kept too. `within`: only that (`partWithinWall`).
 */
function runOutsideWall(a: RunPoint, b: RunPoint, size: RunSize, w: WallBody, out: Convex[], within = false): void {
  const along = sub3(b, a);
  const length = len3(along);
  if (length < 1e-6) return;
  const toLocal = (q: RunPoint): [number, number, number] => {
    const rx = q.x - w.start.x;
    const ry = q.y - w.start.y;
    return [rx * w.u.x + ry * w.u.y, ry * w.u.x - rx * w.u.y, q.z];
  };
  const p = toLocal(a);
  const q = toLocal(b);
  const [t0, t1] = insideBox(p, q, [0, -w.half, w.baseZ], [w.length, w.half, w.topZ]);
  const at = (t: number): RunPoint => ({ x: a.x + along.x * t, y: a.y + along.y * t, z: a.z + along.z * t });
  const piece = (from: number, to: number) => {
    if ((to - from) * length > 1e-3) out.push(ringLoft(at(from), at(to), along, size));
  };
  if (t0 >= t1) {
    if (!within) piece(0, 1);
    return;
  }
  if (!within) {
    piece(0, t0);
    piece(t1, 1);
  }
  // A recess counts from where the section, not just the centreline, can reach into it.
  const reach = halfExtent(size, true);
  for (const r of w.recesses) {
    const box = recessBox(r, w);
    const [r0, r1] = insideBox(p, q, shifted(box.lo, -reach), shifted(box.hi, reach));
    piece(Math.max(t0, r0), Math.min(t1, r1));
  }
}

type Local = readonly [number, number, number];
const shifted = ([x, y, z]: Local, by: number): Local => [x + by, y + by, z + by];

/** Liang-Barsky: the part of p..q inside a box is [t0, t1], empty when t0 >= t1. */
function insideBox(p: Local, q: Local, lo: Local, hi: Local): readonly [number, number] {
  let t0 = 0;
  let t1 = 1;
  for (const i of AXES) {
    const p0 = p[i];
    const d = q[i] - p0;
    if (Math.abs(d) < 1e-12) {
      if (p0 < lo[i] || p0 > hi[i]) {
        return [1, 0];
      }
      continue;
    }
    const ta = (lo[i] - p0) / d;
    const tb = (hi[i] - p0) / d;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
  }
  return [t0, t1];
}

/** A recess as a box in the wall's own axes: along it, across it (positive to its left) and up. */
function recessBox(r: CutRecess, w: WallBody): { readonly lo: Local; readonly hi: Local } {
  const back = r.side * (w.half - r.depthMm);
  const z = w.floor + r.footMm;
  return { lo: [r.a, r.side === 1 ? back : -w.half, z + r.lo], hi: [r.b, r.side === 1 ? w.half : back, z + r.hi] };
}

interface WallLocalPoint {
  readonly u: number;
  readonly v: number;
}

/** Thrown, not skipped: a body left out here would hide its clashes. */
const missingCorner = (): Error => new Error("An outline cut at a wall face is missing a corner.");

/** Sutherland-Hodgman clip of a 2D polygon against the half-plane `signedDist(p) >= 0`. */
function clipHalfPlane(poly: readonly WallLocalPoint[], signedDist: (p: WallLocalPoint) => number): WallLocalPoint[] {
  if (poly.length < 3) return [];
  let prev = poly[poly.length - 1];
  if (!prev) throw missingCorner();
  const out: WallLocalPoint[] = [];
  let prevD = signedDist(prev);
  for (const cur of poly) {
    const curD = signedDist(cur);
    const prevIn = prevD >= -1e-6;
    const curIn = curD >= -1e-6;
    if (prevIn !== curIn) {
      const denom = prevD - curD;
      const t = Math.abs(denom) > 1e-12 ? prevD / denom : 0;
      out.push({ u: prev.u + (cur.u - prev.u) * t, v: prev.v + (cur.v - prev.v) * t });
    }
    if (curIn) out.push(cur);
    prev = cur;
    prevD = curD;
  }
  return out;
}

function localArea2(poly: readonly WallLocalPoint[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (a === undefined || b === undefined) throw missingCorner();
    sum += a.u * b.v - b.u * a.v;
  }
  return Math.abs(sum) / 2;
}

function localToWorld(poly: readonly WallLocalPoint[], w: WallBody): Array<{ x: number; y: number }> {
  return poly.map((q) => ({
    x: w.start.x + q.u * w.u.x - q.v * w.u.y,
    y: w.start.y + q.u * w.u.y + q.v * w.u.x,
  }));
}

/**
 * Splits a prism against the host wall box `[0, w.length] x [-w.half, w.half] x [w.baseZ, w.topZ]`
 * so only the portion strictly outside the host wall becomes the opening's clash body.
 * Prevents double-reporting a duct inside the wall against both the wall and a protruding track.
 * What is in one of the wall's recesses is kept too. `within`: only that (`partWithinWall`).
 */
function prismOutsideWall(outline: readonly { readonly x: number; readonly y: number }[], z0: number, z1: number, w: WallBody, out: Convex[], within = false): void {
  if (outline.length < 3 || z1 - z0 <= 1e-3) return;
  const local: WallLocalPoint[] = outline.map((q) => {
    const rx = q.x - w.start.x;
    const ry = q.y - w.start.y;
    return { u: rx * w.u.x + ry * w.u.y, v: ry * w.u.x - rx * w.u.y };
  });
  const push = (poly: readonly WallLocalPoint[], lo: number, hi: number) => {
    if (poly.length >= 3 && hi - lo > 1e-3 && localArea2(poly) > 1) {
      out.push(prismConvex(localToWorld(poly, w), lo, hi));
    }
  };
  for (const r of w.recesses) {
    const { lo, hi } = recessBox(r, w);
    const across = clipHalfPlane(clipHalfPlane(local, (q) => q.v - lo[1]), (q) => hi[1] - q.v);
    const from = (past: number) => clipHalfPlane(clipHalfPlane(across, (q) => q.u - lo[0] + past), (q) => hi[0] - q.u + past);
    if (localArea2(from(0)) <= 1 || Math.min(z1, hi[2]) - Math.max(z0, lo[2]) <= 1e-3) continue;
    // Run on past its edges, or a pipe through it where two recesses meet would measure half on each side.
    push(from(PAST_SEAM_MM), Math.max(z0, lo[2] - PAST_SEAM_MM), Math.min(z1, hi[2] + PAST_SEAM_MM));
  }
  if (within) return;
  push(clipHalfPlane(local, (q) => q.v - w.half), z0, z1);
  push(clipHalfPlane(local, (q) => -w.half - q.v), z0, z1);
  const mid = clipHalfPlane(
    clipHalfPlane(local, (q) => q.v + w.half),
    (q) => w.half - q.v,
  );
  if (mid.length >= 3 && localArea2(mid) > 1) {
    if (z1 > w.topZ + 1e-3) push(mid, Math.max(z0, w.topZ), z1);
    if (z0 < w.baseZ - 1e-3) push(mid, z0, Math.min(z1, w.baseZ));
    const za = Math.max(z0, w.baseZ);
    const zb = Math.min(z1, w.topZ);
    if (zb > za + 1e-3) {
      push(clipHalfPlane(mid, (q) => -q.u), za, zb);
      push(clipHalfPlane(mid, (q) => q.u - w.length), za, zb);
    }
  }
}

/** Whether a tilted block, which is kept whole, comes into one of the wall's recesses between its lowest and highest point. */
function reachesRecess(outline: readonly { readonly x: number; readonly y: number }[], z0: number, z1: number, w: WallBody): boolean {
  const found: Convex[] = [];
  prismOutsideWall(outline, z0, z1, w, found, true);
  return found.length > 0;
}

function classSolidConvexesOutsideWall(parts: readonly ClassSolidPart[], w: WallBody): Convex[] {
  const out: Convex[] = [];
  for (const part of parts) {
    const within = partWithinWall(part, w);
    if (within && w.recesses.length === 0) continue;
    const s = part.shape;
    if (s.form === "prism" && s.outline.length >= 3) {
      prismOutsideWall(s.outline, s.z0, s.z1, w, out, within);
    } else if (s.form === "run") {
      runOutsideWall(s.a, s.b, s.size, w, out, within);
    } else if (s.form === "swept_disk") {
      diskPieces(s.paths, out, w);
    } else if (s.form === "prisms") {
      for (const b of s.blocks) {
        if (b.outline.length < 3) continue;
        if (b.tilt0 || b.tilt1) {
          if (within && !reachesRecess(b.outline, Math.min(...b.outline.map((q) => tiltedZAt(b.z0, b.tilt0, q))), Math.max(...b.outline.map((q) => tiltedZAt(b.z1, b.tilt1, q))), w)) continue;
          const r0 = b.outline.map((q) => p3(q.x, q.y, tiltedZAt(b.z0, b.tilt0, q)));
          const r1 = b.outline.map((q) => p3(q.x, q.y, tiltedZAt(b.z1, b.tilt1, q)));
          out.push(loftConvex(r0, r1));
        } else {
          prismOutsideWall(b.outline, b.z0, b.z1, w, out, within);
        }
      }
    }
  }
  return out;
}

/**
 * A placed part's role in coordination. A part that is building structure (a
 * frame column, a base or cap plate, a brace rod, a purlin drawn as part
 * types) is an obstacle, as a native column or beam is: services and equipment
 * are tested against it, and standing in a wall or bolting to the next frame
 * piece is not a services clash. It starts a clash of its own only where it
 * runs out through a roof or an exterior wall (`framingThroughShell`).
 *
 * It is structure exactly when the kernel draws it under the structure
 * category (`elementViewCategory`: its own class, set with
 * `set_element_class`, or its type's stored category, is a class of the
 * structure discipline). One rule for the view category, the class a schedule
 * lists it under and this role; nothing here is a clash-only flag. Every
 * other part keeps the role of its type's category.
 */
export function partBodyRole(elements: Elements, part: PartInstance, type: PartTypeElement): BodyRole {
  if (elementViewCategory(elements, part) === "structure") return "structure";
  // Building fabric, as a native slab is: a slab or a member brought in from IFC as its exact shape (written back as
  // what it was) is checked against, and starts no clash of its own where it rests on a wall or meets the next piece.
  if (partTypeIsFabric(type)) return "architecture";
  const category = type.definition.category;
  return category === "mechanical_equipment" || category === "electrical_equipment" || category === "plumbing_fixture" ? "equipment" : "mep";
}

/** Use the active pack's standard OD for a physical contact check. Neither
 * a nominal trade width nor an upper bound establishes a bearing surface. */
export function clashSize(size: RunSize, insulation: Parameters<typeof runOuterSize>[1]): RunSize {
  const envelope = tradeSizeEnvelope(size);
  if (envelope?.basis === "standard") return { shape: "round", diameter: envelope.diameterMm };
  return runOuterSize(size, insulation);
}

/**
 * The box an opening's void cuts through its host wall: the wall's thickness
 * over the opening's extent along it, from its sill to its head. A plain
 * opening (a sleeve, a beam pocket) has no solid of its own, yet cutting,
 * moving or filling it changes what passes the wall there, so an edit to it
 * must recheck what stands in this box. Null for a hosted void in no wall.
 */
export function openingVoidBox(elements: Elements, el: BimElement, levelElevationByName: (name: string) => number | null): Aabb | null {
  if (el.kind !== "opening") return null;
  const host = elements[el.hostId];
  if (!host || host.kind !== "wall") return null;
  const w = wallBody(elements, host, levelElevationByName);
  const v = w && hostVoidsOf(elements, host.id).find((h) => h.elementId === el.id);
  if (!w || !v || v.profile.length < 3) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of v.profile) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  const n = { x: -w.u.y * w.half, y: w.u.x * w.half };
  const points: P3[] = [];
  for (const x of [x0, x1]) {
    const base = w.floor + wallBaseAtMm(host, x);
    const at = { x: w.start.x + w.u.x * x, y: w.start.y + w.u.y * x };
    for (const side of [-1, 1]) for (const z of [base + y0, base + y1]) points.push(p3(at.x + side * n.x, at.y + side * n.y, z));
  }
  return aabbOfPoints(points);
}

/** One convex patch of a roof in plan, on which its underside and top are each one plane. */
export interface RoofRegion {
  readonly plan: readonly Vec2[];
  /** The underside and the top over each corner of `plan`, in the same order. */
  readonly underside: readonly P3[];
  readonly top: readonly P3[];
}

/**
 * A roof's real faces, patch by patch: its slopes, with its cutouts and hosted openings left out, or with `part`
 * `"openings"` only what those openings cut away. Null for anything that is not a roof.
 */
export function roofRegions(elements: Elements, el: BimElement, part: "material" | "openings" = "material"): readonly RoofRegion[] | null {
  const row = surfaceFaceRow(el.kind);
  if (row?.role !== "roof") return null;
  const outer = row.footprint(el, elements);
  const facets = row.planarFacets?.(el, elements, part === "openings");
  if (!outer || !facets?.length) return null;
  const holes = planHostHoles(elements, el);
  const footprint = part === "material" ? areaConvexPieces(outer, holes) : holes.flatMap((hole) => areaConvexPieces(hole));
  // Split only at changes of roof plane. A gable ridge can be higher than
  // every perimeter corner. Clipping also preserves cutouts and concavities.
  const plans = facets.length === 1 && facets[0] === outer ? footprint :
    facets.flatMap(facet => areaConvexPieces(facet).flatMap(plane =>
      footprint.map(piece => convexHull2(clipPolygonToConvex(piece, plane)))));
  const regions: RoofRegion[] = [];
  for (const plan of plans) {
    if (plan.length < 3) continue;
    const underside: P3[] = [];
    const top: P3[] = [];
    for (const q of plan) {
      const face = row.faceAt(el, elements, q);
      if (!face) return null;
      underside.push(p3(q.x, q.y, face.underside));
      top.push(p3(q.x, q.y, face.top));
    }
    regions.push({ plan, underside, top });
  }
  return regions;
}

/** Build the material between the roof's underside and top at each planar facet. */
function roofShape(elements: Elements, el: BimElement): ElementShape | null {
  const pieces = roofRegions(elements, el)?.map(({ underside, top }) => loftConvex(underside, top));
  return pieces?.length ? { role: "roof", box: aabbOfPoints(pieces.flatMap(p => p.points)), pieces: () => pieces } : null;
}

/** A roof's openings as solids that follow its slopes, drawn or hosted. Empty when nothing cuts it. */
export function roofOpeningPieces(elements: Elements, el: BimElement): readonly Convex[] {
  return roofRegions(elements, el, "openings")?.map(({ underside, top }) => loftConvex(underside, top)) ?? [];
}

/** A modelled bend whose port legs have no length. Its body comes from the swept rings. */
export function isSweptElbow(el: RunFitting): boolean {
  return el.fittingType === "elbow" && !!el.family && el.ports.every(port => len3(sub3(el.position, port.position)) < 1);
}

/** A tee or wye may store every branch port at its center. Zero-length
 * legs miss the whole fitting, including hubs wider than the host. */
function isCenteredBranch(el: RunFitting): boolean {
  return (el.fittingType === "tee" || el.fittingType === "wye") &&
    el.ports.every(port => len3(sub3(el.position, port.position)) < 1);
}

/** The closing plate of a measured cap is separate from its run end. */
function isCenteredCap(el: RunFitting): boolean {
  return el.fittingType === "cap" && el.ports.every(port => len3(sub3(el.position, port.position)) < 1);
}

/** A hosted accessory can have a real body without an open port. A round
 * collar's saddle also extends past its connection point. Check both on
 * their authored rings and trim any adjoining leg at that same body. */
export function usesFittingRings(el: RunFitting): boolean {
  // Like the viewer, keep the full adjoining run when there is no authored
  // family. A system default alone does not give a legacy tee a visible hub.
  return isSweptElbow(el) || isCenteredCap(el) || measuredTapDepth(el) !== null ||
    (el.family !== undefined && (el.ports.length === 0 || (!!el.host && isCenteredBranch(el)) ||
      (el.fittingType === TAP_FITTING && el.ports[0]?.size.shape === "round")));
}

/**
 * Back-to-back swept bends meet at one tangent point. The straight between
 * their axes has no body of its own. Overlapping takeoffs and malformed
 * segments stay unread, so an empty shape alone never proves clearance.
 */
export function isTangentJoint(elements: Elements, el: BimElement): boolean {
  if (el.kind !== "run_segment" || el.flex || !el.links.start || !el.links.end) return false;
  const a = elements[el.links.start.elementId], b = elements[el.links.end.elementId];
  if (a?.kind !== "run_fitting" || b?.kind !== "run_fitting" || !isSweptElbow(a) || !isSweptElbow(b)) return false;
  const piece = straightPiece(elements, el);
  return piece.cutStart > 0 && piece.cutEnd > 0 && Math.abs(piece.lengthMm) <= 1e-6;
}

/** The element as a body, or null when it has no body the lint tests (annotations, documents, systems). */
export function elementShape(elements: Elements, el: BimElement, levelElevationByName: (name: string) => number | null, onUnread?: (err: unknown) => void): ElementShape | null {
  const duct = storedDuct(el);
  if (duct) {
    const named = levelElevationByName(duct.partition?.level ?? "");
    const layer = named === null ? { layer: duct.partition?.level ?? "" } : {};
    const z = (named ?? 0) + LEGACY_ELEVATION_MM;
    const a = { x: duct.start.x, y: duct.start.y, z };
    const b = { x: duct.end.x, y: duct.end.y, z };
    const size: RunSize = duct.profile.shape === "rect" ? { shape: "rect", width: duct.profile.width, height: duct.profile.height } : { shape: "round", diameter: duct.profile.diameter };
    const along = sub3(b, a);
    if (len3(along) < 1e-6) return null;
    return { role: "mep", ...layer, box: lineBox(a, b, halfExtent(size)), pieces: () => [ringLoft(a, b, along, size)] };
  }
  const unit = storedEquipment(el);
  if (unit) {
    const named = levelElevationByName(unit.partition?.level ?? "");
    const layer = named === null ? { layer: unit.partition?.level ?? "" } : {};
    const floor = named ?? 0;
    const top = floor + LEGACY_ELEVATION_MM + 2 * 304.8;
    const box: Aabb = { min: p3(unit.position.x - unit.size.x / 2, unit.position.y - unit.size.y / 2, top - 3 * 304.8), max: p3(unit.position.x + unit.size.x / 2, unit.position.y + unit.size.y / 2, top) };
    return { role: "equipment", ...layer, box, pieces: () => [boxConvex(box)] };
  }
  switch (el.kind) {
    case "run_segment": {
      const z = levelElevation(elements, el.levelId);
      const outer = clashSize(el.size, el.insulation);
      if (el.flex) {
        // The bend may leave the end-to-end box. Only sample the swept faces
        // once the broad phase finds a candidate, using the same frames as 3D.
        const pathBox = aabbOfPoints(flexPoints(el).map(p => p3(p.x, p.y, p.z + z)));
        return {
          role: "mep",
          box: growAabb(pathBox, halfExtent(outer)),
          pieces: () => tubePieces(flexRings({ ...el, size: outer }), z),
        };
      }
      const a = { x: el.start.x, y: el.start.y, z: el.start.z + z };
      const b = { x: el.end.x, y: el.end.y, z: el.end.z + z };
      const along = sub3(b, a);
      if (len3(along) < 1e-6) return null;
      return {
        role: "mep",
        box: lineBox(a, b, halfExtent(outer, plumbSection(along))),
        pieces: () => {
          // A riser with flat sides is tested the way it is drawn (the kernel's width axis), not always square to plan.
          const across = outer.shape === "rect" || outer.shape === "oval" ? segmentWidthAxis(elements, el) : undefined;
          // Keep the full box for the broad phase. Only trim ends whose fitting
          // is checked separately using the same kernel geometry.
          const start = el.links.start && elements[el.links.start.elementId];
          const end = el.links.end && elements[el.links.end.elementId];
          const trimStart = start?.kind === "run_fitting" && usesFittingRings(start);
          const trimEnd = end?.kind === "run_fitting" && usesFittingRings(end);
          const piece = trimStart || trimEnd ? straightPiece(elements, el) : null;
          if (piece && (trimStart ? piece.cutStart : 0) + (trimEnd ? piece.cutEnd : 0) >= len3(along) - 1e-6) return [];
          const from = trimStart && piece ? p3(piece.start.x, piece.start.y, piece.start.z + z) : a;
          const to = trimEnd && piece ? p3(piece.end.x, piece.end.y, piece.end.z + z) : b;
          return [straightRunSolid(from, to, along, outer, across)];
        },
      };
    }
    case "run_fitting": {
      const z = levelElevation(elements, el.levelId);
      const center = { x: el.position.x, y: el.position.y, z: el.position.z + z };
      const ports = el.ports.map((port) => ({ at: { x: port.position.x, y: port.position.y, z: port.position.z + z }, own: port.position, size: clashSize(port.size, el.insulation) }));
      // A bend's port legs can have zero length. A measured tap collar extends
      // out from the trunk face, while its port leg points back into the trunk.
      // A cap can project past its only port even when the port sits at the
      // center. Its kernel body closes the run without shortening the pipe.
      if (usesFittingRings(el)) {
        const tubes = el.insulation?.kind === "wrap" ? insulationEnvelope({ elements }, el) : fittingBody(elements, el).tubes;
        if (tubes.some(t => t.rings.length > 1)) {
          const bounds: P3[] = [];
          for (const tube of tubes) {
            for (const r of tube.rings) {
              const span = ringBoxRadius(r);
              const at = p3(r.center.x, r.center.y, r.center.z + z);
              bounds.push(sub3(at, span), add3(at, span));
            }
          }
          return {
            role: "mep",
            box: aabbOfPoints(bounds),
            pieces: () => tubes.flatMap(tube => tubePieces(tube.rings, z)),
          };
        }
      }
      // A fitting with neither body rings nor measurable legs is unreadable.
      // Returning an empty shape would also omit it from servicesIn.notChecked.
      if (ports.length === 0 || isCenteredBranch(el) || isCenteredCap(el)) return null;
      let box: Aabb | null = null;
      for (const port of ports) {
        const leg = sub3(center, port.at);
        const pb = lineBox(port.at, center, halfExtent(port.size, plumbSection(leg)));
        box = box ? { min: p3(Math.min(box.min.x, pb.min.x), Math.min(box.min.y, pb.min.y), Math.min(box.min.z, pb.min.z)), max: p3(Math.max(box.max.x, pb.max.x), Math.max(box.max.y, pb.max.y), Math.max(box.max.z, pb.max.z)) } : pb;
      }
      return {
        role: "mep",
        box: box as Aabb,
        pieces: () =>
          ports.flatMap((port) => {
            const along = sub3(center, port.at);
            if (len3(along) < 1) return [];
            // A leg that stands plumb is turned as the fitting's own body is there, as a riser is.
            const across = hasFlatSides(port.size) && plumbSection(along) ? fittingBodyWidthAt(elements, el, port.own) : undefined;
            return [ringLoft(port.at, center, along, port.size, across)];
          }),
      };
    }
    case "part": {
      // Not placed yet: no body, so no clash, surface or clearance check (coordination's planned-not-checked says so).
      if (el.planned !== undefined) return null;
      const type = elements[el.typeId];
      if (type?.kind !== "part_type") return null;
      const z = levelElevation(elements, el.levelId) + el.offsetMm;
      const resolved = partPrimitives(type, el, onUnread);
      if ("error" in resolved) {
        onUnread?.(resolved.error);
        return null;
      }
      const { prims, extras } = resolved;
      prims.push(...extras);
      const box = primsBox(el, prims, z);
      if (!box) return null;
      const role = partBodyRole(elements, el, type);
      const line = meshFileBodyOf(type.definition) && partIsSlab(elements, el) ? () => placedMeshLine(type.definition, el, z) : undefined;
      return { role, box, ...(line ? { line } : {}), pieces: () => {
        if (type.definition.model) {
          const geometry = partClashGeometry(type.definition, el.values);
          const cells = geometry?.kind === "prisms" ? null : partClashCells(type.definition, el.values);
          if (cells) return [...placedCells(cells, el, z), ...partPieces(el, extras, z)];
          if (geometry) {
            const prisms = geometry.pieces;
            const pieces = placePrisms(prisms, el, z);
            if (geometry.kind === "loft envelopes") {
              approximations.set(pieces, geometry.kind);
              pieces.push(...partPieces(el, extras, z));
              return pieces;
            }
            const bores = partThroughRings(prisms);
            if (bores.length && extras.length === 0) hollowBodies.set(pieces, bores.map(([entry]) => entry.map(prismPlacement(el, z))));
            else pieces.push(...partPieces(el, extras, z));
            return pieces;
          }
          // The engine's own reading of the solid; before it loads, a mesh file's outline; else the feature boxes.
          const mesh = modeledPartPieces(type, el, z);
          const outline = mesh ? null : meshFileOutlinePiece(type, el, z);
          const approximate = mesh ?? (outline ? [outline] : partPieces(el, prims, z));
          if ((mesh || outline) && extras.length) approximate.push(...partPieces(el, extras, z));
          approximations.set(approximate, mesh ? "mesh" : outline ? "mesh outline" : "features");
          return approximate;
        }
        return partPieces(el, prims, z);
      } };
    }
    case "wall": {
      const w = wallBody(elements, el, levelElevationByName);
      if (!w) return null;
      const nx = -w.u.y * w.half;
      const ny = w.u.x * w.half;
      const outline = [
        { x: el.start.x + nx, y: el.start.y + ny },
        { x: el.end.x + nx, y: el.end.y + ny },
        { x: el.end.x - nx, y: el.end.y - ny },
        { x: el.start.x - nx, y: el.start.y - ny },
      ];
      const along = (s: number, offset: number) => ({ x: el.start.x + w.u.x * s - w.u.y * offset, y: el.start.y + w.u.y * s + w.u.x * offset });
      const recessed = (outlines: Parameters<typeof recessedWallPieces>[0]): Pick<ElementShape, "pieces" | "asItIs"> => ({
        pieces: () => recessedWallPieces(outlines, w.half, w.recesses, w.floor, along),
        asItIs: () => recessedWallAsItIs(outlines, w.half, w.recesses, w.floor, along),
      });
      // A top or base that slopes or steps along the wall is its real shape: a part over the low end is clear of it.
      const profile = wallBodyProfile(el.height > 0 ? el : { ...el, height: DEFAULT_WALL_HEIGHT_MM });
      const first = profile?.[0];
      if (profile && first && (wallProfileHasCrossSlope(profile) || profile.some((q) => q.baseMm !== first.baseMm || q.topMm !== first.topMm))) {
        const { base, top } = wallSpan(el.height > 0 ? el : { ...el, height: DEFAULT_WALL_HEIGHT_MM });
        const plan = (s: number, side: -1 | 1) => ({ x: el.start.x + w.u.x * s + side * nx, y: el.start.y + w.u.y * s + side * ny });
        return {
          role: "architecture", ...w.layer,
          box: aabbOfPoints(outline.flatMap((q) => [p3(q.x, q.y, w.floor + base), p3(q.x, q.y, w.floor + top)])),
          ...(w.recesses.length > 0 ? recessed(profiledWallOutlines(profile, w.length)) : { pieces: () => profiledWallPieces(profile, w.length, w.floor, plan) }),
        };
      }
      const piece = prismConvex(outline, w.baseZ, w.topZ);
      const whole = [{ s: 0, z: w.baseZ - w.floor }, { s: w.length, z: w.baseZ - w.floor }, { s: w.length, z: w.topZ - w.floor }, { s: 0, z: w.topZ - w.floor }];
      return {
        role: "architecture", ...w.layer, box: aabbOfPoints(piece.points),
        ...(w.recesses.length > 0 ? recessed([whole]) : { pieces: () => [piece] }),
      };
    }
    case "opening": {
      // The host wall is tested with its recesses cut but door and window holes filled in. A door or window adds what its class body
      // puts out of the wall: an overhead door's tracks and counterbalance, a hood. Frames, leaves and sills that
      // stay in the wall are already the wall's clash, so they are left out and nothing is reported twice. What
      // stands in a recess isn't in the wall, so it stays.
      const host = elements[el.hostId];
      if (!host || host.kind !== "wall") return null;
      const w = wallBody(elements, host, levelElevationByName);
      if (!w) return null;
      const classParts = classSolidsOf(el, { elements, floorMm: w.floor }, activeClassRegistry());
      if (!classParts || classParts.length === 0) return null;
      const pieces = classSolidConvexesOutsideWall(classParts, w);
      if (pieces.length === 0) return null;
      return { role: "architecture", ...w.layer, box: aabbOfPoints(pieces.flatMap((c) => c.points)), pieces: () => pieces };
    }
    case "component": {
      // A class may supply structural material below its datum. Never use the
      // generic display box when the class withholds a body from checks.
      const { floorMm, layer } = placedFloor(elements, el, levelElevationByName);
      const parts = classSolidsOf(el, { elements, floorMm }, activeClassRegistry(), "check");
      if (!parts?.length) return null;
      const structural = parts.filter(p => p.shape.category === "structure");
      const pieces = classSolidConvexes(structural);
      if (!pieces.length) return null;
      const assumed = structural.find((p) => p.assumed)?.assumed;
      return { role: "structure", ...(layer === null ? {} : { layer }), ...(assumed ? { assumed } : {}), box: aabbOfPoints(pieces.flatMap(p => p.points)), pieces: () => pieces };
    }
    case "column": {
      const named = levelElevationByName(el.partition?.level ?? "");
      const floor = named ?? 0;
      const span = columnVerticalSpan(elements, el, floor, DEFAULT_WALL_HEIGHT_MM);
      // A column with its own section (an imported I or H) clashes as that outline, not its box.
      const own = columnSectionPieces(el, span.baseZMm, span.topZMm);
      if (own && own.length > 0) {
        const pieces = sectionPieceConvexes(own);
        return { role: "structure", ...(named === null ? { layer: el.partition?.level ?? "" } : {}), box: aabbOfPoints(pieces.flatMap((c) => c.points)), pieces: () => pieces };
      }
      const rad = el.placement?.kind === "point" && el.placement.rotationDeg ? (el.placement.rotationDeg * Math.PI) / 180 : 0;
      // Every turn counts: a long column turned by a hair still reaches past its square outline, and 3D draws it turned.
      if (rad !== 0) {
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const hx = el.size.x / 2;
        const hy = el.size.y / 2;
        const rot = (dx: number, dy: number) => ({ x: el.position.x + dx * cos - dy * sin, y: el.position.y + dx * sin + dy * cos });
        const piece = prismConvex([rot(-hx, -hy), rot(hx, -hy), rot(hx, hy), rot(-hx, hy)], span.baseZMm, span.topZMm);
        return { role: "structure", ...(named === null ? { layer: el.partition?.level ?? "" } : {}), box: aabbOfPoints(piece.points), pieces: () => [piece] };
      }
      const box: Aabb = { min: p3(el.position.x - el.size.x / 2, el.position.y - el.size.y / 2, span.baseZMm), max: p3(el.position.x + el.size.x / 2, el.position.y + el.size.y / 2, span.topZMm) };
      return { role: "structure", ...(named === null ? { layer: el.partition?.level ?? "" } : {}), box, pieces: () => [boxConvex(box)] };
    }
    case "beam": {
      const dx = el.end.x - el.start.x;
      const dy = el.end.y - el.start.y;
      const l = Math.hypot(dx, dy);
      if (l < 1e-3) return null;
      const p = el.placement?.kind === "line" ? el.placement : null;
      const baseLvl = p ? elements[p.levelId] : undefined;
      const named = baseLvl?.kind === "level" ? baseLvl.elevationMm : levelElevationByName(el.partition?.level ?? "");
      const floor = named ?? 0;
      // A beam with its own section (an imported I, L or angle) clashes as that outline, whatever its class draws.
      const own = beamSectionPieces(el, floor);
      if (own && own.length > 0) {
        const pieces = sectionPieceConvexes(own);
        return { role: "structure", ...(named === null ? { layer: el.partition?.level ?? "" } : {}), box: aabbOfPoints(pieces.flatMap((c) => c.points)), pieces: () => pieces };
      }
      const classParts = classSolidsOf(el, { elements, floorMm: floor }, activeClassRegistry(), "check");
      // A class can explicitly withhold an unverified body from clash checks.
      // Missing providers and null still defer to the ordinary beam geometry.
      if (classParts?.length === 0) return null;
      if (classParts && classParts.length > 0) {
        const pieces = classSolidConvexes(classParts);
        if (pieces.length > 0) {
          return { role: "structure", ...(named === null ? { layer: el.partition?.level ?? "" } : {}), box: aabbOfPoints(pieces.flatMap((c) => c.points)), pieces: () => pieces };
        }
      }
      const rolled = rolledBeamLoft(el, { elements, floorMm: floor });
      if (rolled) {
        const piece = loftConvex(rolled.r0, rolled.r1);
        return { role: "structure", ...(named === null ? { layer: el.partition?.level ?? "" } : {}), box: aabbOfPoints(piece.points), pieces: () => [piece] };
      }
      const prism = rectangularBeamPrism(el, { elements, floorMm: floor });
      if (!prism) return null;
      const piece = prism.tilt0 || prism.tilt1
        ? loftConvex(
            prism.outline.map((q) => p3(q.x, q.y, tiltedZAt(prism.z0, prism.tilt0, q))),
            prism.outline.map((q) => p3(q.x, q.y, tiltedZAt(prism.z1, prism.tilt1, q))),
          )
        : prismConvex(prism.outline, prism.z0, prism.z1);
      return { role: "structure", ...(named === null ? { layer: el.partition?.level ?? "" } : {}), box: aabbOfPoints(piece.points), pieces: () => [piece] };
    }
    case "slab": {
      const rings = inspectPlanRings(el);
      if (!rings) return null;
      const { outline, holes } = rings;
      const { floorMm, layer } = placedFloor(elements, el, levelElevationByName);
      // A sloped floor (a ramp) is the kernel's one plane, its thickness plumb: each piece lofts from its underside to its top.
      const plane = slabTop(outline === el.outline ? el : { ...el, outline });
      const top = floorMm + plane.topMm;
      const tilt = plane.tilt;
      const topAt = (q: Vec2): number => (tilt ? top + tilt.rise.x * (q.x - tilt.at.x) + tilt.rise.y * (q.y - tilt.at.y) : top);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, zLo = Infinity, zHi = -Infinity;
      for (const q of outline) {
        if (q.x < x0) x0 = q.x;
        if (q.y < y0) y0 = q.y;
        if (q.x > x1) x1 = q.x;
        if (q.y > y1) y1 = q.y;
        const z = topAt(q);
        if (z < zLo) zLo = z;
        if (z > zHi) zHi = z;
      }
      const piece = (ring: readonly Vec2[]): Convex =>
        tilt ? loftConvex(ring.map((q) => p3(q.x, q.y, topAt(q) - el.thickness)), ring.map((q) => p3(q.x, q.y, topAt(q)))) : prismConvex(ring, top - el.thickness, top);
      return {
        role: "structure",
        ...(layer === null ? {} : { layer }),
        box: { min: p3(x0, y0, zLo - el.thickness), max: p3(x1, y1, zHi) },
        // A footprint with no cut-out and no opening is its own hull: one piece. Any other is split, never hulled (a hull fills the cut-out and the opening).
        pieces: () => (holes.length === 0 && isConvexRing(outline) ? [piece(convexHull2(outline))] : areaConvexPieces(outline, holes).map(piece)),
      };
    }
    default:
      if (typeof el.kind !== "string" || !el.kind.includes(".")) return null;
      return roofShape(elements, el) ?? addOnKindShape(elements, el, levelElevationByName, onUnread);
  }
}

/**
 * An add-on kind's body (`kind row solid`) when it is a mesh that carries its convex pieces (a swept cornice: each
 * convex part of its section along each leg). Those pieces are what the clash check tests, never the mesh's hull,
 * which would fill the ring a cornice runs round. A kind whose body gives no pieces stays out of the check, as before.
 */
function addOnKindShape(elements: Elements, el: BimElement, levelElevationByName: (name: string) => number | null, onUnread?: (err: unknown) => void): ElementShape | null {
  const face = kindRowOf(el.kind)?.solid;
  if (!face) return null;
  const at = placedFloor(elements, el as Parameters<typeof placedFloor>[1], levelElevationByName);
  let shape: ReturnType<typeof face>;
  try {
    shape = face(el, { elements, floorMm: at.floorMm, whole: true });
  } catch (err) {
    // not skipped: the caller hears why, and the lint index reports it
    onUnread?.(err);
    return null;
  }
  if (shape?.form !== "mesh" || !shape.convex?.length) return null;
  const pieces: Convex[] = [];
  for (const piece of shape.convex) {
    if (piece.r0.length >= 3 && piece.r0.length === piece.r1.length) pieces.push(loftConvex(piece.r0.map((q) => p3(q.x, q.y, q.z)), piece.r1.map((q) => p3(q.x, q.y, q.z))));
  }
  if (pieces.length === 0) return null;
  return { role: shape.role, ...(at.layer !== null ? { layer: at.layer } : {}), box: aabbOfPoints(pieces.flatMap((c) => c.points)), pieces: () => pieces };
}

/** What people call an element, short. */
export function elementName(elements: Elements, el: BimElement, units?: UnitSystem): string {
  const marked = storedMark(el);
  if (marked) return marked.mark || marked.typeName;
  switch (el.kind) {
    case "part":
      return partLabelOf(elements, el);
    case "run_segment":
    case "run_fitting": {
      const system = elements[el.systemId];
      const sys = system?.kind === "mep_system" ? `${system.name} ` : "";
      return `${sys}${runLabel(elements, el, units)}`.trim();
    }
    case "wall":
      return `wall ${el.wallType}`.trim();
    case "opening":
      return `${el.openingType} ${el.mark}`.trim();
    case "slab":
      return "slab";
    case "column":
      return `${el.material} column`;
    case "view":
      return el.name;
    case "sheet":
      return `${el.number} ${el.title}`.trim();
    case "level":
      return el.name;
    case "mep_system":
      return el.name;
    default:
      return el.id;
  }
}

export function isPart(el: BimElement | undefined): el is PartInstance {
  return el?.kind === "part";
}

const levelElevationMaps = new WeakMap<Elements, ReadonlyMap<string, number>>();

function levelLookupFor(elements: Elements): (name: string) => number | null {
  let map = levelElevationMaps.get(elements);
  if (!map) {
    const built = new Map<string, number>();
    for (const l of modelLevels({ elements })) {
      built.set(l.name, l.elevationMm);
      built.set(`~${normalizeLevelName(l.name)}`, l.elevationMm);
    }
    levelElevationMaps.set(elements, built);
    map = built;
  }
  const m = map;
  return (name: string) => m.get(name) ?? m.get(`~${normalizeLevelName(name)}`) ?? null;
}

/** Plain-words reason why a structural component has no clash body because a required dimension is unstated; null otherwise. */
export function componentMissingClassBody(elements: Elements, el: BimElement): string | null {
  if (el.kind !== "component") return null;
  return classMissingBodyOf(el, elements, activeClassRegistry());
}

/** How far two bodies must share space to count as meeting, mm: a stair only rests on its floor. */
const MEETS_MM = 1;

interface ObstacleBody {
  readonly box: Aabb;
  readonly pieces: () => readonly Convex[];
}

/** A stair or a cabinet as it is drawn, or null when the model doesn't say enough to bound it. */
function drawnObstacle(model: ModelState, el: BimElement): ObstacleBody | null {
  const floor = levelOf(model.elements, el)?.elevationMm;
  if (el.kind === "component") {
    const outline = componentPlanOutline(el);
    if (outline.length < 3) return null;
    const span = floor === undefined ? null : componentBoxSpanMm(el, floor);
    const box = aabbOfPoints(outline.map(({ x, y }) => p3(x, y, 0)));
    return {
      box: { min: { ...box.min, z: span?.bottomMm ?? -Infinity }, max: { ...box.max, z: span?.topMm ?? Infinity } },
      pieces: () => span ? [prismConvex(outline, span.bottomMm, span.topMm)] : [],
    };
  }
  const box = kindBodyBox(model.elements, el, floor ?? 0);
  return box && {
    box,
    // Step by step, so what passes under a stair is not in it.
    pieces: () => {
      const body = sightBodyOf(model, el.id);
      if (!body || body.triangles.length > 0) return [boxConvex(box)];
      return body.prisms.map(({ outline, bottomAt, topAt }) => loftConvex(outline.map((q) => p3(q.x, q.y, bottomAt(q))), outline.map((q) => p3(q.x, q.y, topAt(q)))));
    },
  };
}

/** What a stair or a cabinet can run into: the element's clash solid, or its drawn body when it is a stair or a cabinet itself. */
function obstacleSubject(model: ModelState, el: BimElement): ObstacleBody | null {
  return elementShape(model.elements, el, levelLookupFor(model.elements), () => undefined)
    ?? (withoutClashSolid(model.elements, el) ? drawnObstacle(model, el) : null);
}

/** Where an element's body is, to tell whether an edit moved or reshaped it. */
function obstacleBodyKey(model: ModelState, el: BimElement): string {
  const body = obstacleSubject(model, el);
  if (!body) return "";
  try {
    return JSON.stringify([body.box, body.pieces().map((piece) => piece.points)]);
  } catch {
    return JSON.stringify(body.box); // not skipped: the clash rule reports a body it can't read
  }
}

/** A record may be unchanged while its body follows a level or type edit. */
export function obstacleBodyChanged(baseline: ModelState, candidate: ModelState, id: string): boolean {
  const before = baseline.elements[id], after = candidate.elements[id];
  return isLiveElement(after) && (!isLiveElement(before) || obstacleBodyKey(baseline, before) !== obstacleBodyKey(candidate, after));
}

/**
 * A scoped report must also name uncheckable obstacles in the path of a checked body.
 * Use drawn bodies solely to narrow the warning, never as a collision or clearance.
 * Keep separate query boxes for scattered edits and construct the index only on demand.
 */
export function clashObstaclesNear(model: ModelState, ids: ReadonlySet<string>, radiusMm: number): (el: BimElement) => boolean {
  let grid: UniformGrid | undefined;
  const subjects: { readonly id: string; readonly body: ObstacleBody; pieces?: readonly Convex[] }[] = [];
  const least = MEETS_MM - radiusMm;
  const piecesOf = (subject: (typeof subjects)[number]): readonly Convex[] => {
    if (subject.pieces) return subject.pieces;
    try {
      subject.pieces = subject.body.pieces();
    } catch {
      subject.pieces = [boxConvex(subject.body.box)]; // not skipped: its whole box stands for it
    }
    return subject.pieces;
  };
  return (el) => {
    if (!grid) {
      grid = new UniformGrid();
      for (const id of ids) {
        const subject = model.elements[id];
        const body = isLiveElement(subject) ? obstacleSubject(model, subject) : null;
        if (body) grid.insert(subjects.push({ id, body }) - 1, growAabb(body.box, radiusMm));
      }
    }
    if (!subjects.some(({ id }) => id !== el.id)) return false;
    // An add-on may display its stair without providing any check solid. Unknown
    // display bounds cannot rule it out, so retain the warning in that case.
    const obstacle = drawnObstacle(model, el);
    if (!obstacle) return true;
    const near = grid.query(obstacle.box).flatMap((slot) => subjects[slot] ?? []).filter(({ id }) => id !== el.id);
    if (near.length === 0) return false;
    const own = obstacle.pieces();
    return own.length === 0 || near.some((subject) => piecesOf(subject).some((a) => own.some((b) => penetration(a, b, "intersection", least) > least)));
  };
}

/**
 * "stair" or "cabinet" for one the clash check has no solid for; null for one it can measure, and for anything else.
 * A cabinet whose class only lacks a dimension is left to `componentMissingClassBody`, which says what to set.
 */
export function withoutClashSolid(elements: Elements, el: BimElement): "stair" | "cabinet" | null {
  const noun = el.kind === "architecture.stair" ? "stair" : el.kind === "component" && el.category === "casework" ? "cabinet" : null;
  if (noun === null || componentMissingClassBody(elements, el) !== null) return null;
  return elementShape(elements, el, levelLookupFor(elements)) === null ? noun : null;
}

/** Plain-words assumed-dimension basis when a structural component's clash body used a default dimension; null otherwise. */
export function componentAssumedBody(elements: Elements, el: BimElement): string | null {
  if (el.kind !== "component") return null;
  return elementShape(elements, el, levelLookupFor(elements))?.assumed ?? null;
}
