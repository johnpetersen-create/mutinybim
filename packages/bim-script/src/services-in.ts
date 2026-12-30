// SPDX-License-Identifier: Apache-2.0
import {
  areaConvexPieces, ceilingHeightAtPoint, ceilingPlanPieces, ceilingThicknessMm, clipConvexHalfPlane, clipPolygonToConvex, connectionPartName, elementsOfKind, fittingFamily, hostVoidsOf, isConvexRing, isLiveElement,
  planHostHoles, pointInPolygon, readableSlab, signedPolygonArea, serviceLinkName, sizeLabel, sizeHeight, sizeWidth, runOuterSize, slabTopElevationMm, systemKindLabel, uncoveredPolygonPieces, unitSystemOf,
  type BimElement, type Ceiling, type ModelState, type ServiceLink, type Slab, type Vec2,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, growAabb, visitClippedEdges, boxConvex, distance, elementShape, elementName, isTangentJoint, loftConvex, wallHeightsAt, type Aabb, type Convex, type P3 } from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import type { Point3Spec } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptBuildError, onCompleteWorking } from "./working";

type Elements = ModelState["elements"];

/** A stretch of a wall's face: along it from its start, and up from its base. */
export interface ServicesInRegion {
  readonly from: Measure;
  readonly to: Measure;
  readonly bottom: Measure;
  readonly top: Measure;
}

/** A rectangle in plan: two opposite corners, in either order. */
export interface ServicesInPlanRegion {
  readonly from: PlanPoint;
  readonly to: PlanPoint;
}

/** Which zone `checks.servicesIn` looks in, and how far past it a body still counts. */
export type ServicesInSpec =
  | {
      /** A wall: through its thickness, over `region` (default: the whole wall). */
      readonly wall: string;
      /** The face depths are measured from: `"left"` (default) or `"right"` of the wall's start-to-end line. */
      readonly face?: "left" | "right";
      readonly region?: ServicesInRegion;
      /** Also look this far past the wall's far face (default 0). */
      readonly behind?: Measure;
      readonly margin?: Measure;
    }
  | {
      /** A wall opening, saved or planned in the same script: the hole it cuts through its wall. */
      readonly opening: string;
      readonly face?: "left" | "right";
      readonly margin?: Measure;
    }
  | {
      /** A box in model coordinates; z is the elevation. */
      readonly box: { readonly min: Point3Spec; readonly max: Point3Spec };
      readonly margin?: Measure;
    }
  | {
      /** A floor slab: through its thickness, over `region` (default: all of it, less its openings). */
      readonly floor: string;
      /** The face depths are measured from: `"top"` (default, the floor above) or `"bottom"` (the ceiling side below). */
      readonly face?: "top" | "bottom";
      readonly region?: ServicesInPlanRegion;
      /** In place of a region: the opening in the slab this plan point is in (a shaft, a `building.floorOpening` cut), through the slab. */
      readonly openingAt?: PlanPoint;
      /** Also look this far past the slab's far face (default 0): the space under it read from the top, over it from the bottom. */
      readonly behind?: Measure;
      readonly margin?: Measure;
    }
  | {
      /** A ceiling: from its underside up through it and the space above it, over `region` (default: all of it, less its openings). Depths are from the underside. */
      readonly ceiling: string;
      readonly region?: ServicesInPlanRegion;
      /** How far above the ceiling's top to look. Default: up to the underside of the floor slab over it, else to the next level. */
      readonly above?: Measure;
      readonly margin?: Measure;
    };

/** The panel circuit or feeder an electrical item is on. Model data only: it never says the circuit is off. */
export interface ServiceCircuit {
  readonly linkId: string;
  /** How drawings name it ("LP-1-3,5"). */
  readonly circuit: string;
  readonly panel: string;
  readonly panelId: string;
  readonly positions: readonly number[];
}

export interface ServiceInZone {
  readonly id: string;
  /** The record kind: `run_segment`, `run_fitting`, `part`, or an add-on's kind. */
  readonly element: string;
  /** `pipe`, `duct`, `conduit` or `profile` (cable tray, busway) for runs; a part's category (`electrical_device`, `plumbing_fixture`). */
  readonly kind: string;
  readonly name: string;
  readonly system: string | null;
  readonly systemId: string | null;
  /** What it carries, in words: its system's kind ("Domestic cold water", "Supply air", "Power"). */
  readonly carries: string | null;
  readonly size: string | null;
  /** From the chosen face into the wall to the nearest part of its body in the zone; 0 when it reaches the face. Null for a box zone. */
  readonly depthFromFace: Measure | null;
  /** 0 when the body passes through the zone; else how far outside it is (within the margin). */
  readonly gap: Measure;
  readonly circuits: readonly ServiceCircuit[];
}

export interface ServicesInResult {
  readonly zone: {
    /** `floor_opening` is an opening in a floor slab, read through the slab. */
    readonly kind: "wall" | "opening" | "box" | "floor" | "floor_opening" | "ceiling";
    readonly wallId: string | null;
    readonly openingId: string | null;
    readonly floorId: string | null;
    readonly ceilingId: string | null;
    readonly face: "left" | "right" | "top" | "bottom" | null;
    /** The zone's extent in model coordinates, before the margin. */
    readonly min: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
    readonly max: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
  };
  readonly margin: Measure;
  /** Nearest to the face first, then by id. */
  readonly items: readonly ServiceInZone[];
  /**
   * Services that could be in the zone but weren't checked: their shape or body couldn't be read. One whose
   * stored points put it well clear of the zone (more than 3 m past the margin) is left out.
   */
  readonly notChecked: readonly { readonly id: string; readonly element: string; readonly reason: string }[];
  readonly note: string;
}

const WALL_KEYS = knownOptionKeys<Extract<ServicesInSpec, { wall: string }>>({ wall: true, face: true, region: true, behind: true, margin: true });
const OPENING_KEYS = knownOptionKeys<Extract<ServicesInSpec, { opening: string }>>({ opening: true, face: true, margin: true });
const BOX_KEYS = knownOptionKeys<Extract<ServicesInSpec, { box: unknown }>>({ box: true, margin: true });
const FLOOR_KEYS = knownOptionKeys<Extract<ServicesInSpec, { floor: string }>>({ floor: true, face: true, region: true, openingAt: true, behind: true, margin: true });
const CEILING_KEYS = knownOptionKeys<Extract<ServicesInSpec, { ceiling: string }>>({ ceiling: true, region: true, above: true, margin: true });
const REGION_KEYS = knownOptionKeys<ServicesInRegion>({ from: true, to: true, bottom: true, top: true });
const PLAN_REGION_KEYS = knownOptionKeys<ServicesInPlanRegion>({ from: true, to: true });
const PLAN_POINT_KEYS = knownOptionKeys<PlanPoint>({ x: true, y: true });
const DEFAULT_MARGIN_MM = 25.4;
const NOTE = "Read from the model only. Confirm on site before cutting or coring. A circuit listed here may be live; this read never says one is off. Linked models are not read.";

function fail(message: string): never {
  throw new ScriptBuildError(`checks.servicesIn: ${message}`);
}

function lengthMm(m: Measure | undefined, what: string): number {
  if (m?.kind !== "length" || !Number.isFinite(m.value)) fail(`give ${what} as a length (units.ft, units.mm).`);
  return measureIn(m, "mm");
}

const ALL_KEYS = new Set([...WALL_KEYS, ...OPENING_KEYS, ...BOX_KEYS, ...FLOOR_KEYS, ...CEILING_KEYS]);
const ZONE_NAMES = ["wall", "opening", "box", "floor", "ceiling"] as const;
const BOUNDS_KEYS = knownOptionKeys<Extract<ServicesInSpec, { box: unknown }>["box"]>({ min: true, max: true });
const POINT_KEYS = knownOptionKeys<Point3Spec>({ x: true, y: true, z: true });

function validateZoneOptions(spec: ServicesInSpec): void {
  if (!spec || typeof spec !== "object") fail("give a wall, an opening, a floor, a ceiling or a box.");
  const named = ZONE_NAMES.filter((k) => k in spec);
  if (named.length !== 1) {
    assertKnownOptions(spec, ALL_KEYS, "checks.servicesIn");
    fail("give exactly one of wall, opening, floor, ceiling or box.");
  }
  const planRegion = (region: unknown) => {
    if (!region || typeof region !== "object") return;
    assertKnownOptions(region, PLAN_REGION_KEYS, "checks.servicesIn region");
    for (const corner of ["from", "to"] as const) {
      const p = (region as Record<string, unknown>)[corner];
      if (p && typeof p === "object") assertKnownOptions(p, PLAN_POINT_KEYS, `checks.servicesIn region.${corner}`);
    }
  };
  if ("floor" in spec) {
    assertKnownOptions(spec, FLOOR_KEYS, "checks.servicesIn");
    planRegion(spec.region);
    if (spec.openingAt && typeof spec.openingAt === "object") assertKnownOptions(spec.openingAt, PLAN_POINT_KEYS, "checks.servicesIn openingAt");
  } else if ("ceiling" in spec) {
    assertKnownOptions(spec, CEILING_KEYS, "checks.servicesIn");
    planRegion(spec.region);
  } else if ("box" in spec) {
    assertKnownOptions(spec, BOX_KEYS, "checks.servicesIn");
    if (spec.box) {
      assertKnownOptions(spec.box, BOUNDS_KEYS, "checks.servicesIn box");
      if (spec.box.min) assertKnownOptions(spec.box.min, POINT_KEYS, "checks.servicesIn box.min");
      if (spec.box.max) assertKnownOptions(spec.box.max, POINT_KEYS, "checks.servicesIn box.max");
    }
  } else if ("opening" in spec) {
    assertKnownOptions(spec, OPENING_KEYS, "checks.servicesIn");
  } else {
    assertKnownOptions(spec, WALL_KEYS, "checks.servicesIn");
    if (spec.region) assertKnownOptions(spec.region, REGION_KEYS, "checks.servicesIn region");
  }
}

interface Zone {
  readonly kind: ServicesInResult["zone"]["kind"];
  readonly wallId: string | null;
  readonly openingId: string | null;
  readonly floorId: string | null;
  readonly ceilingId: string | null;
  readonly face: ServicesInResult["zone"]["face"];
  /** The zone as convex pieces: one for a wall or a box, one per convex piece of a floor's or a ceiling's plan. */
  readonly pieces: readonly Convex[];
  readonly box: Aabb;
  /** Distance behind the face, for a point (not for a box zone). */
  readonly depth: ((p: P3) => number) | null;
}

function saved(elements: Elements, id: unknown): BimElement | undefined {
  if (typeof id !== "string" || !Object.hasOwn(elements, id)) return undefined;
  const el = elements[id];
  return el && isLiveElement(el) ? el : undefined;
}

function levelLookup(elements: Elements): (name: string) => number | null {
  const byName = new Map<string, number>();
  for (const level of elementsOfKind(elements, "level")) if (!byName.has(level.name)) byName.set(level.name, level.elevationMm);
  return (name) => byName.get(name) ?? null;
}

/**
 * A box through a wall: `along` from its start, `up` above its base, and across from the chosen face
 * (left of the start-to-end line is +). `behind` reaches past the far face.
 */
function wallZone(elements: Elements, levels: (name: string) => number | null, wall: Extract<BimElement, { kind: "wall" }>, face: "left" | "right",
  along: readonly [number, number] | null, up: readonly [number, number] | null, behindMm: number, openingId: string | null,
  profile: readonly Vec2[] | null = null): Zone {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 1)) fail(`wall ${wall.id} has no length.`);
  const shape = elementShape(elements, wall, levels);
  if (!shape) fail(`wall ${wall.id} has no body to read.`);
  const u = { x: dx / length, y: dy / length };
  const left = { x: -u.y, y: u.x };
  const side = face === "left" ? 1 : -1;
  const half = wall.thickness / 2;
  const [a0, a1] = along ?? [0, length];
  if (!(a1 > a0)) fail("region.to must be past region.from.");
  // A sloped or stepped wall's base and top change along it: take the lowest base and the highest top
  // over the span, sampled at each profile point within it, so no part of the wall is left out of the zone.
  const stations = [a0, a1, ...Array.from({ length: 31 }, (_, i) => a0 + ((a1 - a0) * (i + 1)) / 32), ...(wall.bodyProfile ?? []).map((q) => q.atMm).filter((at) => at > a0 && at < a1)];
  const spans = stations.map((at) => wallHeightsAt(wall, shape, at));
  const baseLo = Math.min(...spans.map((h) => h.baseMm)), baseHi = Math.max(...spans.map((h) => h.baseMm));
  const topHi = Math.max(...spans.map((h) => h.topMm));
  const [z0, z1] = up ? [baseLo + up[0], baseHi + up[1]] : [baseLo, topHi];
  if (!(z1 > z0)) fail("region.top must be above region.bottom.");
  // Across, in left-normal coordinates: the face at side·half, the far face at -side·half, plus `behind`.
  const faceAt = side * half;
  const farAt = -side * (half + behindMm);
  const [c0, c1] = faceAt < farAt ? [faceAt, farAt] : [farAt, faceAt];
  const corner = (s: number, c: number, z: number): P3 => ({
    x: wall.start.x + u.x * s + left.x * c, y: wall.start.y + u.y * s + left.y * c, z,
  });
  const ring = (z: number): P3[] => [corner(a0, c0, z), corner(a1, c0, z), corner(a1, c1, z), corner(a0, c1, z)];
  // An opening's own outline (a round bore), carried through the wall from face to face; its bounds otherwise.
  const base = wallHeightsAt(wall, shape, (a0 + a1) / 2).baseMm;
  const [r0, r1] = profile && profile.length >= 3 && Math.abs(signedPolygonArea(profile)) > 1e-9 && isConvexRing(profile)
    ? [profile.map((q) => corner(q.x, c0, base + q.y)), profile.map((q) => corner(q.x, c1, base + q.y))]
    : [ring(z0), ring(z1)];
  const across = (p: P3) => (p.x - wall.start.x) * left.x + (p.y - wall.start.y) * left.y;
  return {
    kind: openingId ? "opening" : "wall", wallId: wall.id, openingId, floorId: null, ceilingId: null, face,
    pieces: [loftConvex(r0, r1)],
    box: aabbOfPoints([...r0, ...r1]),
    depth: (p) => Math.max(0, side * (faceAt - across(p))),
  };
}

/** Plan points of a region's rectangle, counter-clockwise. */
function regionRing(region: ServicesInPlanRegion | undefined): Vec2[] | null {
  if (region === undefined) return null;
  if (!region || typeof region !== "object") fail("give region as { from, to }, two opposite plan corners.");
  const ax = lengthMm(region.from?.x, "region.from.x"), ay = lengthMm(region.from?.y, "region.from.y");
  const bx = lengthMm(region.to?.x, "region.to.x"), by = lengthMm(region.to?.y, "region.to.y");
  const [x0, x1] = ax < bx ? [ax, bx] : [bx, ax], [y0, y1] = ay < by ? [ay, by] : [by, ay];
  if (!(x1 - x0 > 1 && y1 - y0 > 1)) fail("region needs two opposite corners apart on both x and y.");
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

/** The convex plan pieces of an area, cut down to a region. Pieces with no area left are dropped. */
function clippedPieces(pieces: readonly (readonly Vec2[])[], region: Vec2[] | null): Vec2[][] {
  const out: Vec2[][] = [];
  for (const piece of pieces) {
    const ring = region ? clipPolygonToConvex(piece, region) : [...piece];
    if (ring.length >= 3 && Math.abs(signedPolygonArea(ring)) > 1) out.push(ring);
  }
  return out;
}

interface Plate {
  readonly ring: readonly Vec2[];
  readonly upper: (p: Vec2) => number;
}

/** Each convex plan piece has its own upper bound. Both faces may slope. */
function plateZone(head: Pick<Zone, "kind" | "wallId" | "openingId" | "floorId" | "ceilingId" | "face" | "depth">,
  plates: readonly Plate[], lower: (p: Vec2) => number): Zone {
  if (plates.length === 0) fail("the zone has no plan area: the region misses it, or it is all openings.");
  const pieces: Convex[] = [];
  const all: P3[] = [];
  for (const { ring, upper } of plates) {
    const ccw = signedPolygonArea(ring) > 0 ? ring : [...ring].reverse();
    const r0 = ccw.map((q) => ({ x: q.x, y: q.y, z: lower(q) }));
    const r1 = ccw.map((q) => ({ x: q.x, y: q.y, z: upper(q) }));
    if (r0.some((p, i) => !((r1[i] as P3).z > p.z))) fail("the zone has no height: its top is not above its bottom.");
    const piece = loftConvex(r0, r1, { preserveDirections: true });
    pieces.push(piece);
    for (const p of piece.points) all.push(p);
  }
  return { ...head, pieces, box: aabbOfPoints(all) };
}

function floorZone(model: ModelState, spec: Extract<ServicesInSpec, { floor: string }>): Zone {
  const { elements } = model;
  const stored = saved(elements, spec.floor);
  if (stored?.kind !== "slab") fail(`no floor slab ${String(spec.floor)} in the model. Pass the id building.floor returned.`);
  const slab = readableSlab(stored as Slab, "drawing");
  if (!slab || slab.outline.length < 3) fail(`floor ${stored.id} has no outline to read.`);
  const face = spec.face ?? "top";
  if (face !== "top" && face !== "bottom") fail('a floor\'s face is "top" or "bottom".');
  if (!(slab.thickness > 0)) fail(`floor ${slab.id} has no thickness.`);
  const top = (p: Vec2) => slabTopElevationMm(model, slab, p);
  const bottom = (p: Vec2) => top(p) - slab.thickness;
  const holes = planHostHoles(elements, slab);
  const head = (kind: "floor" | "floor_opening") => ({
    kind, wallId: null, openingId: null, floorId: slab.id, ceilingId: null, face,
    depth: (p: P3) => Math.max(0, face === "top" ? top(p) - p.z : p.z - bottom(p)),
  });
  const behind = spec.behind === undefined ? 0 : lengthMm(spec.behind, "behind");
  if (behind < 0) fail("behind can't be negative.");
  const lower = face === "top" ? (p: Vec2) => bottom(p) - behind : bottom;
  const upper = face === "top" ? top : (p: Vec2) => top(p) + behind;
  const plates = (rings: Vec2[][]) => rings.map((ring) => ({ ring, upper }));
  if (spec.openingAt !== undefined) {
    if (spec.region !== undefined) fail("give openingAt or region, not both.");
    const at = { x: lengthMm(spec.openingAt?.x, "openingAt.x"), y: lengthMm(spec.openingAt?.y, "openingAt.y") };
    const hits = holes.filter((hole) => hole.length >= 3 && pointInPolygon(at, hole));
    if (hits.length === 0) fail(`no opening in floor ${slab.id} at that point. It has ${holes.length} opening${holes.length === 1 ? "" : "s"}; building.planArea(ctx, id).holes lists their corners.`);
    if (hits.length > 1) fail(`more than one opening in floor ${slab.id} at that point. Give a point inside only one.`);
    return plateZone(head("floor_opening"), plates(clippedPieces(areaConvexPieces(hits[0] as Vec2[]), null)), lower);
  }
  return plateZone(head("floor"), plates(clippedPieces(areaConvexPieces(slab.outline, holes), regionRing(spec.region))), lower);
}

/** Partition by actual slab coverage, keeping the nearest overhead underside at each point.
 * The next storey limits only the remaining uncovered pieces, including holes in slabs. */
function ceilingPlates(model: ModelState, id: string, rings: Vec2[][], top: (p: Vec2) => number): Plate[] {
  let parts: { ring: Vec2[]; upper?: Plate["upper"] }[] = rings.map((ring) => ({ ring }));
  for (const stored of elementsOfKind(model.elements, "slab")) {
    if (!isLiveElement(stored)) continue;
    const slab = readableSlab(stored, "drawing");
    if (!slab || slab.outline.length < 3 || !(slab.thickness > 0)) continue;
    const under = (p: Vec2) => slabTopElevationMm(model, slab, p) - slab.thickness;
    if (!slab.outline.some((p) => under(p) > top(p))) continue;
    const footprint = areaConvexPieces(slab.outline, planHostHoles(model.elements, slab))
      .map((ring) => signedPolygonArea(ring) > 0 ? ring : [...ring].reverse());
    parts = parts.flatMap((part) => {
      const covered: Vec2[][] = [];
      for (const piece of footprint) {
        let ring = clipPolygonToConvex(part.ring, piece);
        if (!ring.some((p) => under(p) > top(p))) continue;
        ring = clipConvexHalfPlane(ring, (p) => under(p) - top(p));
        const previous = part.upper;
        if (previous) ring = clipConvexHalfPlane(ring, (p) => previous(p) - under(p));
        if (ring.length >= 3 && Math.abs(signedPolygonArea(ring)) > 1) covered.push(ring);
      }
      if (!covered.length) return [part];
      const rest = uncoveredPolygonPieces(part.ring, covered);
      if (!rest) fail(`cannot determine which parts of ceiling ${id} are below floor ${slab.id}. Give an explicit above distance.`);
      return [...covered.map((ring) => ({ ring, upper: under })), ...clippedPieces(rest, null).map((ring) => ({ ...part, ring }))];
    });
  }
  return parts.map(({ ring, upper }) => {
    if (upper) return { ring, upper };
    const next = nextLevelAbove(model.elements, ring.reduce((z, p) => Math.max(z, top(p)), -Infinity));
    if (next === null) fail(`there is no floor or level above ceiling ${id}. Say how far above it to look with above.`);
    return { ring, upper: () => next };
  });
}

/** The next storey level above a height, or null. */
function nextLevelAbove(elements: Elements, overMm: number): number | null {
  const next = elementsOfKind(elements, "level").filter((l) => isLiveElement(l) && l.buildingStory !== false && Number.isFinite(l.elevationMm) && l.elevationMm > overMm)
    .reduce((m, l) => Math.min(m, l.elevationMm), Infinity);
  return Number.isFinite(next) ? next : null;
}

function ceilingZone(model: ModelState, spec: Extract<ServicesInSpec, { ceiling: string }>): Zone {
  const { elements } = model;
  const stored = saved(elements, spec.ceiling);
  if (stored?.kind !== "ceiling") fail(`no ceiling ${String(spec.ceiling)} in the model. Pass the id building.ceiling returned.`);
  const ceiling = stored as Ceiling;
  const level = saved(elements, ceiling.levelId);
  if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) fail(`ceiling ${ceiling.id} is on no level the read can find.`);
  const base = level.elevationMm;
  const underside = (p: Vec2) => base + ceilingHeightAtPoint(ceiling, p);
  const rings = clippedPieces(ceilingPlanPieces(ceiling).map((piece) => piece.ring), regionRing(spec.region));
  const thickness = ceilingThicknessMm(ceiling);
  const top = (p: Vec2) => underside(p) + thickness;
  let plates: Plate[];
  if (spec.above !== undefined) {
    const above = lengthMm(spec.above, "above");
    if (above < 0) fail("above can't be negative.");
    plates = rings.map((ring) => ({ ring, upper: (p: Vec2) => top(p) + above }));
  } else {
    plates = ceilingPlates(model, ceiling.id, rings, top);
  }
  return plateZone({
    kind: "ceiling", wallId: null, openingId: null, floorId: null, ceilingId: ceiling.id, face: "bottom",
    depth: (p) => Math.max(0, p.z - underside(p)),
  }, plates, underside);
}

function zoneOf(model: ModelState, levels: (name: string) => number | null, spec: ServicesInSpec): Zone {
  const { elements } = model;
  if ("floor" in spec) return floorZone(model, spec);
  if ("ceiling" in spec) return ceilingZone(model, spec);
  if ("box" in spec) {
    const point = (p: Point3Spec | undefined, what: string): P3 => ({
      x: lengthMm(p?.x, `box.${what}.x`), y: lengthMm(p?.y, `box.${what}.y`), z: lengthMm(p?.z, `box.${what}.z`),
    });
    const lo = point(spec.box?.min, "min"), hi = point(spec.box?.max, "max");
    if (!(hi.x > lo.x && hi.y > lo.y && hi.z > lo.z)) fail("box.max must be past box.min on x, y and z.");
    const box = { min: lo, max: hi };
    return { kind: "box", wallId: null, openingId: null, floorId: null, ceilingId: null, face: null, pieces: [boxConvex(box)], box, depth: null };
  }
  const face = spec.face ?? "left";
  if (face !== "left" && face !== "right") fail('face is "left" or "right" of the wall\'s start-to-end line.');
  if ("opening" in spec) {
    const opening = saved(elements, spec.opening);
    if (!opening) fail(`no opening ${String(spec.opening)} in the model. Pass the id building.wallOpening returned.`);
    const hostId = "hostId" in opening ? opening.hostId : undefined;
    const wall = typeof hostId === "string" ? saved(elements, hostId) : undefined;
    if (wall?.kind === "slab") fail(`${opening.id} is in floor ${wall.id}. Read it with { floor: "${wall.id}", openingAt } at a point inside it.`);
    if (wall?.kind !== "wall") fail(`${opening.id} is not in a wall. Wall openings are read with { opening }, floor openings with { floor, openingAt }.`);
    const voids = hostVoidsOf(elements, wall.id).find((v) => v.elementId === opening.id);
    if (!voids || voids.profile.length < 3) fail(`${opening.id} cuts nothing in wall ${wall.id}.`);
    const xs = voids.profile.map((p: Vec2) => p.x), ys = voids.profile.map((p: Vec2) => p.y);
    return wallZone(elements, levels, wall as Extract<BimElement, { kind: "wall" }>, face,
      [Math.min(...xs), Math.max(...xs)], [Math.min(...ys), Math.max(...ys)], 0, opening.id, voids.profile);
  }
  const wall = saved(elements, spec.wall);
  if (wall?.kind !== "wall") fail(`no wall ${String(spec.wall)} in the model.`);
  let along: [number, number] | null = null, up: [number, number] | null = null;
  if (spec.region !== undefined) {
    if (!spec.region || typeof spec.region !== "object") fail("give region as { from, to, bottom, top }.");
    along = [lengthMm(spec.region.from, "region.from"), lengthMm(spec.region.to, "region.to")];
    up = [lengthMm(spec.region.bottom, "region.bottom"), lengthMm(spec.region.top, "region.top")];
  }
  const behind = spec.behind === undefined ? 0 : lengthMm(spec.behind, "behind");
  if (behind < 0) fail("behind can't be negative.");
  return wallZone(elements, levels, wall as Extract<BimElement, { kind: "wall" }>, face, along, up, behind, null);
}

function circuitIndex(elements: Elements): ReadonlyMap<string, readonly ServiceCircuit[]> {
  const out = new Map<string, ServiceCircuit[]>();
  for (const link of elementsOfKind(elements, "service_link") as readonly ServiceLink[]) {
    if (link.trade !== "electrical") continue;
    const source = saved(elements, link.source.elementId);
    const panel = source?.kind === "part" ? connectionPartName(elements, source) : link.source.elementId;
    const row: ServiceCircuit = {
      linkId: link.id, circuit: serviceLinkName(elements, link), panel, panelId: link.source.elementId,
      positions: [...link.source.positions].sort((a, b) => a - b),
    };
    const ids = new Set([...link.members.map((m) => m.elementId), ...(link.realizedBy ?? [])]);
    for (const id of ids) {
      const list = out.get(id) ?? [];
      list.push(row);
      out.set(id, list);
    }
  }
  return out;
}

function describe(model: ModelState, el: BimElement): Pick<ServiceInZone, "kind" | "system" | "systemId" | "carries" | "size"> {
  const { elements } = model;
  if (el.kind === "run_segment" || el.kind === "run_fitting") {
    const system = saved(elements, el.systemId);
    const sys = system?.kind === "mep_system" ? system : null;
    const size = el.kind === "run_segment" ? el.size : el.ports[0]?.size;
    return { kind: el.domain, system: sys?.name ?? null, systemId: sys?.id ?? null, carries: sys ? systemKindLabel(sys) : null, size: size ? sizeLabel(size, unitSystemOf(model)) : null };
  }
  return { kind: partCategory(elements, el) ?? el.kind, system: null, systemId: null, carries: null, size: null };
}

/** A part's type category, or null for anything else. */
function partCategory(elements: Elements, el: BimElement): string | null {
  if (el.kind !== "part") return null;
  const type = saved(elements, el.typeId);
  return type?.kind === "part_type" ? String(type.definition.category) : null;
}

/** Runs, fittings and service parts. A generic part (a sleeve, a facade panel) is not a service. */
function isService(elements: Elements, el: BimElement): boolean {
  if (el.kind === "run_segment" || el.kind === "run_fitting") return true;
  // A missing type cannot establish that a placed part is a non-service. Report that gap.
  return el.kind === "part" && partCategory(elements, el) !== "generic";
}

/** Include both the service edges clipped to the search volume and the zone edges inside a wider service. */
function depthInZone(depthOf: (p: P3) => number, zone: Convex, piece: Convex, grow: number): number {
  let best = Infinity;
  const consider = (p: P3) => { best = Math.min(best, depthOf(p)); };
  visitClippedEdges(piece, zone, grow, consider);
  visitClippedEdges(zone, piece, 0, consider);
  return best;
}

const mmOut = (v: number): Measure => measure("length", Math.round(v * 10) / 10, "mm");

/**
 * How far past its stored points an unreadable service may still reach, mm: a run's section or a fitting's
 * body round its points, or a part's body round its insertion point.
 */
const ROUGH_REACH_MM = { run: 1000, part: 3000 } as const;

type ShapeRead =
  | { readonly kind: "shape"; readonly shape: NonNullable<ReturnType<typeof elementShape>> }
  /** Known to have nothing to cut: a part not placed yet, a run of no length. */
  | { readonly kind: "skip" }
  /** A service whose body, and so whose bounds, can't be read. */
  | { readonly kind: "unread"; readonly reason: string };

function readShape(elements: Elements, el: BimElement, levels: (name: string) => number | null): ShapeRead {
  if (el.kind === "part") {
    if (el.planned !== undefined) return { kind: "skip" };
    if (!partCategory(elements, el)) return { kind: "unread", reason: "its part type is missing, so it has no body to read" };
  }
  let unread: unknown = undefined;
  let shape: ReturnType<typeof elementShape>;
  try {
    // A system default cannot tell us how far the specified hub extends.
    if (el.kind === "run_fitting" && el.host && (el.fittingType === "tee" || el.fittingType === "wye") &&
        el.family !== undefined && !fittingFamily(el.family)) {
      return { kind: "unread", reason: "its fitting family is unavailable, so its hub cannot be checked" };
    }
    shape = elementShape(elements, el, levels, (err) => { unread ??= err ?? new Error("its body couldn't be read"); });
  } catch (err) {
    return { kind: "unread", reason: `its shape couldn't be read${err instanceof Error && err.message ? `: ${err.message}` : ""}` };
  }
  if (unread !== undefined) return { kind: "unread", reason: `its shape couldn't be read${unread instanceof Error && unread.message ? `: ${unread.message}` : ""}` };
  if (shape) return { kind: "shape", shape };
  if (el.kind === "run_segment" && Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y, el.end.z - el.start.z) < 1e-6) return { kind: "skip" };
  return { kind: "unread", reason: "it has no body to read" };
}

/** Where an element's own stored points put it, without its body: null when even those can't be read. */
function roughBox(elements: Elements, el: BimElement): Aabb | null {
  const level = (id: string) => {
    const l = elements[id];
    return l?.kind === "level" && Number.isFinite(l.elevationMm) ? l.elevationMm : null;
  };
  const pts: P3[] = [];
  if (el.kind === "run_segment") {
    const z = level(el.levelId);
    if (z === null) return null;
    // A flex bend may leave its end-to-end box. A large duct can reach beyond the fallback margin too.
    if (el.flex) return null;
    pts.push({ x: el.start.x, y: el.start.y, z: el.start.z + z }, { x: el.end.x, y: el.end.y, z: el.end.z + z });
  } else if (el.kind === "run_fitting") {
    const z = level(el.levelId);
    if (z === null) return null;
    pts.push({ x: el.position.x, y: el.position.y, z: el.position.z + z });
  } else if (el.kind === "part") {
    const z = level(el.levelId);
    if (z === null) return null;
    pts.push({ x: el.position.x, y: el.position.y, z: z + (el.offsetMm ?? 0) });
  }
  if (pts.length === 0 || pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))) return null;
  const box = aabbOfPoints(pts);
  if (el.kind !== "run_segment") return box;
  try {
    const outer = runOuterSize(el.size, el.insulation);
    const reach = Math.hypot(sizeWidth(outer), sizeHeight(outer)) / 2;
    return Number.isFinite(reach) ? growAabb(box, reach) : null;
  } catch {
    return null; // Invalid dimensions cannot show that the unreadable run is clear.
  }
}

/** The services in a zone of the model as it is now, the script's own edits included. */
export function servicesIn(ctx: ScriptContext, spec: ServicesInSpec): ServicesInResult {
  validateZoneOptions(spec);
  return onCompleteWorking(ctx, "checks.servicesIn", (model: ModelState) => {
    const { elements } = model;
    const levels = levelLookup(elements);
    const zone = zoneOf(model, levels, spec);
    const marginMm = spec.margin === undefined ? DEFAULT_MARGIN_MM : lengthMm(spec.margin, "margin");
    if (marginMm < 0) fail("margin can't be negative.");
    const searchBox = growAabb(zone.box, marginMm);
    const circuits = circuitIndex(elements);
    const items: ServiceInZone[] = [];
    const notChecked: { id: string; element: string; reason: string }[] = [];
    for (const id of Object.keys(elements).sort()) {
      const el = elements[id];
      if (!el || !isLiveElement(el) || el.id === zone.wallId || el.id === zone.openingId || el.id === zone.floorId || el.id === zone.ceilingId || !isService(elements, el)) continue;
      const read = readShape(elements, el, levels);
      if (read.kind === "skip") continue;
      if (read.kind === "unread") {
        // A service whose body can't be read: unless where it is stored puts it well clear of the zone,
        // say it wasn't checked rather than drop it from both lists.
        const rough = roughBox(elements, el);
        if (!rough || aabbOverlap(rough, growAabb(searchBox, el.kind === "part" ? ROUGH_REACH_MM.part : ROUGH_REACH_MM.run))) notChecked.push({ id, element: el.kind, reason: read.reason });
        continue;
      }
      const shape = read.shape;
      if (shape.role !== "mep" && shape.role !== "equipment") continue;
      if (!aabbOverlap(shape.box, searchBox)) continue;
      let pieces: readonly Convex[];
      try {
        pieces = shape.pieces();
        if (el.kind === "run_segment" && !pieces.length) {
          if (!isTangentJoint(elements, el)) notChecked.push({ id, element: el.kind, reason: "no measurable straight remains between the fittings" });
          continue;
        }
      } catch (e) {
        notChecked.push({ id, element: el.kind, reason: `its body couldn't be built${e instanceof Error && e.message ? `: ${e.message}` : ""}` });
        continue;
      }
      let gap = Infinity;
      let depth = Infinity;
      for (const piece of pieces) {
        for (const zp of zone.pieces) {
          const d = distance(zp, piece);
          if (d > marginMm) continue;
          gap = Math.min(gap, d);
          if (zone.depth) depth = Math.min(depth, depthInZone(zone.depth, zp, piece, marginMm));
        }
      }
      if (!Number.isFinite(gap)) continue;
      items.push({
        id, element: el.kind, name: elementName(elements, el), ...describe(model, el),
        depthFromFace: zone.depth && Number.isFinite(depth) ? mmOut(depth) : null,
        gap: mmOut(gap), circuits: circuits.get(id) ?? [],
      });
    }
    items.sort((a, b) => (a.depthFromFace?.value ?? 0) - (b.depthFromFace?.value ?? 0) || a.gap.value - b.gap.value || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const xyz = (p: P3) => ({ x: mmOut(p.x), y: mmOut(p.y), z: mmOut(p.z) });
    return {
      zone: { kind: zone.kind, wallId: zone.wallId, openingId: zone.openingId, floorId: zone.floorId, ceilingId: zone.ceilingId, face: zone.face, min: xyz(zone.box.min), max: xyz(zone.box.max) },
      margin: mmOut(marginMm), items, notChecked, note: NOTE,
    };
  });
}
