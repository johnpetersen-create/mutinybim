import { measure, type Measure } from "@permitzip/bim-units";
import { DEFAULT_UNIT_SYSTEM, lengthText, type UnitSystem } from "../display-units";
import { tiltedZ } from "../geometry";
import { hostVoidRow, type HostVoid } from "../hosting/contract";
import { areaRingsProblem, simpleRingSignedAreaMm2 } from "../placement/area-holes";
import { areaOf } from "../placement/geometric-math";
import { slabTop } from "../placement/slab-top";
import { hostedIds } from "../qto/hosted";
import { isLiveElement } from "../store";
import { slabCutKinds } from "../surfaces/floor-junction-clearance";
import type { BimElement, Level, Slab, Vec2 } from "../types";
import { floorAreaBudget, floorAreaBudgetProblem, type FloorAreaBudget, type FloorAreaBudgetInput } from "./area-budget";
import { visitDiagonalCoverage, type CoverageRing } from "./floor-coverage-diagonal";
import { axisRectangle, rectangleArea, type FloorRoomCoverageAreas, type FloorRoomCoverageRegion, type RoomRectangle } from "./rectangle-coverage";
import { roomBody } from "./room-body";
import { boxOf, type Box } from "./space-geometry";
export type { FloorRoomCoverageRegion, FloorRoomCoverageAreas } from "./rectangle-coverage";
export type { FloorAreaBudget, FloorAreaBudgetInput, FloorAreaBudgetRoom } from "./area-budget";
export { floorAreaBudgetProblem } from "./area-budget";

const MAX_ROOMS = 64;
const MAX_VERTICES = 512;
const MAX_REGIONS_PER_KIND = 64;
const MAX_DIAGONAL_REGIONS_PER_KIND = 24;
/** A room floor this close to the slab top, in mm, stands on it. Stored heights are whole or half millimetres. */
const CONTACT_TOLERANCE_MM = 1;
const point = (x: number, y: number) => ({ x: measure("length", x, "mm"), y: measure("length", y, "mm") });
const cellArea = (mm2: number, surfaceFactor: number | undefined) => ({
  area: rectangleArea(mm2),
  ...(surfaceFactor === undefined ? {} : { surfaceArea: rectangleArea(mm2 * surfaceFactor) }),
});

/**
 * `plan`: a room counts when it is on the slab's level and overlaps it in plan.
 * `horizontal_contact`: a room counts when its modeled floor stands on the
 * slab's top plane (flat or planar sloped), on any level; one above, below or
 * on a different slope is excluded with its gap.
 */
export type FloorRoomCoverageMode = "plan" | "horizontal_contact";

export interface FloorRoomCoverageExclusion {
  readonly roomId: string;
  readonly code: "missing" | "unsupported" | "open" | "other_level" | "outside" | "vertical_separation";
  readonly reason: string;
  /** `vertical_separation` only: the room's floor less the slab top (worst-case signed gap when slopes differ). Positive: above the slab. */
  readonly verticalGap?: Measure;
}

export type FloorRoomCoverage =
  | { readonly status: "not_checked"; readonly slabId: string; readonly reason: string; readonly excluded: readonly FloorRoomCoverageExclusion[] }
  | {
      readonly status: "checked";
      readonly scope: "supplied_rooms_only";
      readonly mode: FloorRoomCoverageMode;
      readonly slabId: string;
      readonly levelId: string;
      /** `horizontal_contact` on a flat slab only: the slab's flat top above project zero, where room floors were compared. */
      readonly contactElevation?: Measure;
      readonly checkedRoomIds: readonly string[];
      readonly excluded: readonly FloorRoomCoverageExclusion[];
      /** Net horizontal plan area: the slab outline less its openings. */
      readonly floorArea: Measure;
      readonly coveredArea: Measure;
      readonly unclaimed: FloorRoomCoverageAreas;
      readonly overlap: FloorRoomCoverageAreas;
      /** The same areas on the slab's one sloped face. Present only for a sloped slab. Not a room surface or a 3D contact area. */
      readonly slabSurface?: {
        readonly floorArea: Measure;
        readonly coveredArea: Measure;
        readonly unclaimedArea: Measure;
        readonly overlapArea: Measure;
      };
      /** Present when a budget was supplied: the net plan floor area against each room's target and a reserve. */
      readonly budget?: FloorAreaBudget;
    };

type Records = Readonly<Record<string, BimElement>>;

/** A closed ring of finite corners with no zero-length edge. A repeated closing corner is dropped. */
function straightRing(outline: readonly Vec2[]): readonly Vec2[] | undefined {
  const first = outline[0], last = outline[outline.length - 1];
  if (!first || !last) return;
  const ring = outline.length > 1 && first.x === last.x && first.y === last.y ? outline.slice(0, -1) : outline;
  if (ring.length < 3) return;
  return ring.every((p, i) => {
    const next = ring[(i + 1) % ring.length];
    return next !== undefined && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.x !== next.x || p.y !== next.y);
  }) ? ring : undefined;
}

const isOrthogonal = ({ points }: CoverageRing): boolean => points.every((p, i) => {
  const q = points[(i + 1) % points.length];
  return q !== undefined && (p.x === q.x || p.y === q.y);
});

/** Check rings near one corner so large eastings do not spoil small areas. */
function nearOrigin(ring: readonly Vec2[], origin: Vec2 | undefined = ring[0]): Vec2[] {
  const o = origin ?? { x: 0, y: 0 };
  return ring.map((p) => ({ x: p.x - o.x, y: p.y - o.y }));
}

const readableSlope = (slope: { readonly rise: number; readonly directionDeg: number } | undefined) =>
  slope === undefined || (typeof slope === "object" && slope !== null && Number.isFinite(slope.rise) && Number.isFinite(slope.directionDeg));

const intersects = (a: Box, b: Box) => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

interface ElevationPlane {
  /** Elevation above project zero at `at`, mm. */
  readonly zMm: number;
  readonly at: Vec2;
  /** Rise per unit run in plan x and y, mm/mm. */
  readonly rise: Vec2;
}

const planeZ = (plane: ElevationPlane, p: Vec2): number =>
  tiltedZ(plane.zMm, plane.rise.x === 0 && plane.rise.y === 0 ? undefined : { at: plane.at, rise: plane.rise }, p);

const planeGapMm = (room: ElevationPlane, slab: ElevationPlane, p: Vec2): number => planeZ(room, p) - planeZ(slab, p);

function areaPlane(levelMm: number, baseOffsetMm: number, outline: readonly Vec2[], slope?: { readonly directionDeg: number; readonly rise: number }): ElevationPlane | undefined {
  const zMm = levelMm + baseOffsetMm;
  const first = outline[0] ?? { x: 0, y: 0 };
  if (!Number.isFinite(zMm)) return undefined;
  if (!slope || slope.rise === 0) return { zMm, at: first, rise: { x: 0, y: 0 } };
  const rad = (slope.directionDeg * Math.PI) / 180;
  const rise = { x: Math.cos(rad) * slope.rise, y: Math.sin(rad) * slope.rise };
  if (!Number.isFinite(rise.x) || !Number.isFinite(rise.y)) return undefined;
  let low = first;
  let lowDot = Infinity;
  for (const q of outline) {
    const d = q.x * rise.x + q.y * rise.y;
    if (d < lowDot) {
      lowDot = d;
      low = q;
    }
  }
  const plane: ElevationPlane = { zMm, at: low, rise };
  return outline.every((p) => Number.isFinite(planeZ(plane, p))) ? plane : undefined;
}

function verticalSeparationReason(minGapMm: number, maxGapMm: number, units: UnitSystem): string {
  if (maxGapMm - minGapMm <= 1e-6) {
    const gapMm = (minGapMm + maxGapMm) / 2;
    return `The room's floor is ${lengthText(Math.abs(gapMm), units)} ${gapMm > 0 ? "above" : "below"} the slab top, so it does not stand on this slab.`;
  }
  if (minGapMm >= -1e-6) {
    return `The room's floor has a different slope from the slab top (up to ${lengthText(maxGapMm, units)} above the slab top across the overlap), so it does not stand on this slab.`;
  }
  if (maxGapMm <= 1e-6) {
    return `The room's floor has a different slope from the slab top (up to ${lengthText(Math.abs(minGapMm), units)} below the slab top across the overlap), so it does not stand on this slab.`;
  }
  return `The room's floor has a different slope from the slab top (from ${lengthText(Math.abs(minGapMm), units)} below to ${lengthText(maxGapMm, units)} above the slab top across the overlap), so it does not stand on this slab.`;
}

interface StripEdge { readonly minX: number; readonly maxX: number; readonly y: number; readonly cutId?: number; readonly roomId?: string }

function stripEdges({ points, cutId, roomId }: CoverageRing): StripEdge[] {
  return points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length];
    return q && p.y === q.y && p.x !== q.x ? [{
      minX: Math.min(p.x, q.x), maxX: Math.max(p.x, q.x), y: p.y,
      ...(cutId === undefined ? {} : { cutId }),
      ...(roomId === undefined ? {} : { roomId }),
    }] : [];
  });
}

interface Tally {
  readonly checked: Set<string>;
  readonly unclaimed: FloorRoomCoverageRegion[];
  readonly overlap: FloorRoomCoverageRegion[];
  /** Each room's own area on the solid slab. */
  readonly roomMm2: Map<string, number>;
  coveredMm2: number;
  unclaimedMm2: number;
  overlapMm2: number;
  unclaimedCount: number;
  overlapCount: number;
}
const tally = (): Tally => ({ checked: new Set(), unclaimed: [], overlap: [], roomMm2: new Map(), coveredMm2: 0, unclaimedMm2: 0, overlapMm2: 0, unclaimedCount: 0, overlapCount: 0 });

/** Counts one solid slab cell. `sample` runs only when the cell still fits in its list. */
function addCell(t: Tally, mm2: number, active: ReadonlySet<string>, limit: number, sample: () => FloorRoomCoverageRegion) {
  if (active.size === 0) {
    t.unclaimedCount++;
    t.unclaimedMm2 += mm2;
    if (t.unclaimed.length < limit) t.unclaimed.push(sample());
    return;
  }
  for (const id of active) {
    t.checked.add(id);
    t.roomMm2.set(id, (t.roomMm2.get(id) ?? 0) + mm2);
  }
  t.coveredMm2 += mm2;
  if (active.size < 2) return;
  t.overlapCount++;
  t.overlapMm2 += mm2;
  if (t.overlap.length < limit) t.overlap.push(sample());
}

/**
 * Strip sweep over axis-aligned rings. Inside one x band the horizontal edges
 * give every y crossing, including exits and re-entries at notches. The slab
 * outline toggles `inSlab`, each opening or hosted cut toggles its own `cutId`
 * (so overlapping or edge-crossing cuts remove material once), and each room
 * toggles its own flag with its own holes.
 */
function visitOrthogonalCoverage(floor: Box, rings: readonly CoverageRing[], cell: (mm2: number, active: ReadonlySet<string>, box: Box) => void): boolean {
  const edges = rings.flatMap(stripEdges);
  const xs = [...new Set([floor.minX, floor.maxX, ...edges.flatMap((e) => [e.minX, e.maxX])])]
    .filter((x) => floor.minX <= x && x <= floor.maxX).sort((a, b) => a - b);
  for (const [i, x1] of xs.entries()) {
    const x0 = xs[i - 1];
    if (x0 === undefined) continue;
    const events = edges.filter((e) => e.minX <= x0 && x1 <= e.maxX).sort((a, b) => a.y - b.y);
    const active = new Set<string>();
    const activeCuts = new Set<number>();
    let inSlab = false, at = 0;
    for (let lowest = events[at]; lowest; lowest = events[at]) {
      const y0 = lowest.y;
      for (let event = events[at]; event?.y === y0; event = events[++at]) {
        if (event.roomId !== undefined) {
          if (!active.delete(event.roomId)) active.add(event.roomId);
        } else if (event.cutId !== undefined) {
          if (!activeCuts.delete(event.cutId)) activeCuts.add(event.cutId);
        } else {
          inSlab = !inSlab;
        }
      }
      const y1 = events[at]?.y;
      if (y1 === undefined || !inSlab || activeCuts.size > 0) continue;
      const mm2 = (x1 - x0) * (y1 - y0);
      if (!(mm2 > 0) || !Number.isFinite(mm2)) return false;
      cell(mm2, active, { minX: x0, maxX: x1, minY: y0, maxY: y1 });
    }
    if (inSlab || activeCuts.size > 0 || active.size > 0) return false;
  }
  return true;
}

function orthogonalCells(floor: Box, rings: readonly CoverageRing[], surfaceFactor: number | undefined): Tally | undefined {
  const t = tally();
  return visitOrthogonalCoverage(floor, rings, (mm2, active, box) =>
    addCell(t, mm2, active, MAX_REGIONS_PER_KIND, () =>
      ({ min: point(box.minX, box.minY), max: point(box.maxX, box.maxY), ...cellArea(mm2, surfaceFactor), roomIds: [...active].sort() })))
    ? t : undefined;
}

function diagonalCells(rings: readonly CoverageRing[], surfaceFactor: number | undefined): Tally | "complex" | "unreadable" {
  const t = tally();
  const problem = visitDiagonalCoverage(rings, (mm2, active, region) => addCell(t, mm2, active, MAX_DIAGONAL_REGIONS_PER_KIND, () => {
    const { box, outline } = region();
    return {
      min: point(box.minX, box.minY), max: point(box.maxX, box.maxY), ...cellArea(mm2, surfaceFactor), roomIds: [...active].sort(),
      outline: outline.map(({ x, y }) => point(x, y)),
    };
  }));
  return problem ?? t;
}

function overlapGapRange(
  floor: Box,
  slabRings: readonly CoverageRing[],
  roomId: string,
  room: RoomRings,
  roomPlane: ElevationPlane,
  slabPlane: ElevationPlane,
): { readonly hasOverlap: boolean; readonly minGapMm: number; readonly maxGapMm: number } | "complex" | "unreadable" {
  const pairRings: CoverageRing[] = [...slabRings, { points: room.outline, roomId }, ...room.holes.map((points) => ({ points, roomId }))];
  let hasOverlap = false;
  let minGapMm = Infinity;
  let maxGapMm = -Infinity;
  const record = (p: Vec2) => {
    const gap = planeGapMm(roomPlane, slabPlane, p);
    if (gap < minGapMm) minGapMm = gap;
    if (gap > maxGapMm) maxGapMm = gap;
  };
  if (pairRings.every(isOrthogonal)) {
    const ok = visitOrthogonalCoverage(floor, pairRings, (_mm2, active, box) => {
      if (!active.has(roomId)) return;
      hasOverlap = true;
      record({ x: box.minX, y: box.minY });
      record({ x: box.maxX, y: box.minY });
      record({ x: box.maxX, y: box.maxY });
      record({ x: box.minX, y: box.maxY });
    });
    if (!ok) return "unreadable";
  } else {
    const problem = visitDiagonalCoverage(pairRings, (_mm2, active, region) => {
      if (!active.has(roomId)) return;
      hasOverlap = true;
      for (const corner of region().outline) record(corner);
    });
    if (problem) return problem;
  }
  return { hasOverlap, minGapMm, maxGapMm };
}

function readHostedSlabCuts(
  records: Records,
  slab: Slab,
  origin: Vec2,
  usedCorners: number,
): { readonly cuts: readonly (readonly Vec2[])[]; readonly corners: number } | { readonly reason: string } {
  const cutKinds = slabCutKinds();
  if (cutKinds.length === 0) return { cuts: [], corners: usedCorners };
  const cuts: (readonly Vec2[])[] = [];
  let corners = usedCorners;
  for (const id of [...hostedIds(records, slab.id)].sort()) {
    const child = Object.hasOwn(records, id) ? records[id] : undefined;
    if (!child) return { reason: "A hosted element on this slab is missing from the read, so its hosted cut cannot be checked." };
    if (!isLiveElement(child) || !cutKinds.includes(child.kind)) continue;
    const row = hostVoidRow(child.kind);
    if (!row) return { reason: "The slab has a hosted cut whose geometry could not be read." };
    let cut: HostVoid | null;
    try {
      cut = row.voidOf(child, slab, records);
    } catch {
      return { reason: "The slab has a hosted cut whose geometry could not be read." };
    }
    if (cut === null) continue;
    if (!cut || typeof cut !== "object" || cut.hostId !== slab.id || (cut.role !== "open" && cut.role !== "fill")) {
      return { reason: "The slab has a hosted cut whose geometry could not be read." };
    }
    if (cut.depthMm !== undefined) {
      if (typeof cut.depthMm !== "number" || !Number.isFinite(cut.depthMm) || cut.depthMm <= 0) {
        return { reason: "The slab has a hosted cut whose depth could not be read." };
      }
      if (!Number.isFinite(slab.thickness) || slab.thickness <= 0 || cut.depthMm < slab.thickness - 1e-6) {
        return { reason: "The slab has a partial-depth hosted cut whose geometry this read does not measure." };
      }
    }
    if (!Array.isArray(cut.profile)) return { reason: "The slab has a hosted cut whose outline could not be read." };
    corners += cut.profile.length;
    if (corners > MAX_VERTICES) return { reason: `Read no more than ${MAX_VERTICES} slab, opening and room corners together.` };
    const ring = straightRing(cut.profile);
    if (!ring || simpleRingSignedAreaMm2(nearOrigin(ring, origin)) === null) {
      return { reason: "Every hosted cut on the slab needs a simple outline with straight edges." };
    }
    cuts.push(ring);
  }
  return { cuts, corners };
}

interface RoomRings { readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[] }

/** A room's plan rings, or why they cannot be read. Its own holes stay with it and never cut the slab or another room. */
function roomRings(room: Extract<BimElement, { kind: "room" | "space" }>): RoomRings | string {
  const bounds = room.kind === "space" ? room.bounds : undefined;
  const placement = room.kind === "room" && room.placement?.kind === "area" ? room.placement : undefined;
  if ((room.kind === "room" && room.placement && !placement) || !readableSlope(placement?.slope)) return "The room's placement is not a readable plan area.";
  const raw = room.kind === "room" ? placement?.outline ?? room.outline : bounds?.kind === "outline" || bounds?.kind === "bounded" ? bounds.outline : undefined;
  const outline = raw && straightRing(raw);
  if (!outline) return "This read needs the room's own simple outline with straight edges.";
  const holes: (readonly Vec2[])[] = [];
  for (const hole of placement?.holes ?? []) {
    const ring = straightRing(hole);
    if (!ring) return "Each room opening needs a simple outline with straight edges.";
    holes.push(ring);
  }
  const problem = areaRingsProblem(nearOrigin(outline), holes.map((ring) => nearOrigin(ring, outline[0])));
  return problem ? `The room outline could not be checked: ${problem}.` : { outline, holes };
}

/**
 * Plan evidence for one straight-edged slab and explicitly named rooms.
 * The slab can be notched, have openings or readable hosted cuts (taken out of
 * its area), have diagonal edges or slope in one plane. A room is read from
 * its own outline, less its own holes. The lookup can be a model slice; never
 * search for other rooms. A missing or unreadable room makes the answer
 * unknown, not zero. Areas are union areas within the slab, not per-pair sums,
 * and do not imply a clash. Pass the records so hosted cuts on the slab can be
 * measured (or refused if their geometry is unreadable). With a budget, the
 * net plan area is also set against each room's target and a reserve; on a
 * sloped slab the budget uses plan areas.
 */
export function floorRoomCoverage(records: Records | ((id: string) => BimElement | undefined), slabId: string, roomIds: readonly string[], levels: readonly Level[],
  mode: FloorRoomCoverageMode = "plan", units: UnitSystem = DEFAULT_UNIT_SYSTEM, budget?: FloorAreaBudgetInput): FloorRoomCoverage {
  const excluded: FloorRoomCoverageExclusion[] = [];
  const notChecked = (reason: string): FloorRoomCoverage => ({ status: "not_checked", slabId, reason, excluded });
  const find = typeof records === "function" ? records : (id: string) => Object.hasOwn(records, id) ? records[id] : undefined;
  const slab = find(slabId);
  if (!slab) return notChecked("The slab is not in this read. Add its ID to the script's reads.");
  if (slab.kind !== "slab") return notChecked("Choose one slab to check.");
  if (typeof records === "function") {
    // A lookup can answer for a named room, but cannot enumerate a slab's hosted elements.
    if (slabCutKinds().length) return notChecked("Pass the model records to check for hosted cuts on this slab.");
  }
  if (slab.placement && slab.placement.kind !== "area") return notChecked("The slab's placement is not a plan area.");
  const placement = slab.placement?.kind === "area" ? slab.placement : undefined;
  const lookup = coverageLevels(levels);
  const levelId = placement?.levelId ?? lookup.levelIdsByName.get(slab.partition?.level ?? "");
  if (!levelId || !lookup.levelIds.has(levelId)) return notChecked("This slab does not have a known level.");
  if (!readableSlope(placement?.slope)) return notChecked("This slab does not have a readable slope.");
  if (mode !== "plan" && mode !== "horizontal_contact") return notChecked('Choose mode "plan" or "horizontal_contact".');
  const budgetProblem = budget === undefined ? undefined : floorAreaBudgetProblem(budget);
  if (budgetProblem) return notChecked(budgetProblem);
  if (roomIds.length === 0 || roomIds.length > MAX_ROOMS) return notChecked(`Supply 1 to ${MAX_ROOMS} explicitly named rooms or spaces.`);
  const tooManyCorners = () => notChecked(`Read no more than ${MAX_VERTICES} slab, opening and room corners together.`);
  const rawOutline = placement?.outline ?? slab.outline;
  const rawHoles = placement?.holes ?? [];
  let corners = rawOutline.length + rawHoles.reduce((n, ring) => n + ring.length, 0);
  if (corners > MAX_VERTICES) return tooManyCorners();
  const outline = straightRing(rawOutline);
  if (!outline) return notChecked("The slab needs a simple outline with straight edges.");
  const holes: (readonly Vec2[])[] = [];
  for (const raw of rawHoles) {
    const hole = straightRing(raw);
    if (!hole) return notChecked("Every slab opening needs a simple outline with straight edges.");
    holes.push(hole);
  }
  const localOutline = nearOrigin(outline);
  const localHoles = holes.map((ring) => nearOrigin(ring, outline[0]));
  const slabProblem = areaRingsProblem(localOutline, localHoles);
  if (slabProblem) return notChecked(`The slab plan could not be checked: ${slabProblem}.`);

  const sloped = (placement?.slope?.rise ?? 0) !== 0;
  let slabPlane: ElevationPlane | undefined;
  let contactMm: number | undefined;
  if (mode === "horizontal_contact") {
    // Drawing readers can fall back to the level. A fallback cannot prove contact.
    if (placement && (!Number.isFinite(placement.offsetMm) ||
      !["top", "center", "bottom"].includes(placement.vertical) ||
      (placement.vertical !== "top" && (!Number.isFinite(slab.thickness) || slab.thickness <= 0)))) {
      return notChecked("The slab's top offset is not a readable height.");
    }
    const top = slabTop({ ...slab, outline });
    const slabZMm = (lookup.elevations.get(levelId) ?? NaN) + top.topMm;
    const plane: ElevationPlane = { zMm: slabZMm, at: top.at, rise: top.tilt?.rise ?? { x: 0, y: 0 } };
    if (!Number.isFinite(plane.zMm) || !Number.isFinite(plane.rise.x) || !Number.isFinite(plane.rise.y) ||
      !outline.every((p) => Number.isFinite(planeZ(plane, p)))) {
      return notChecked("The slab's level or top offset is not a readable height.");
    }
    slabPlane = plane;
    if (!sloped) contactMm = plane.zMm;
  }

  const floorBox = boxOf(outline);
  const slabSpan = Math.max(floorBox.maxX - floorBox.minX, floorBox.maxY - floorBox.minY, 1);
  let hostedCuts: readonly (readonly Vec2[])[] = [];
  if (typeof records !== "function") {
    const readCuts = readHostedSlabCuts(records, slab, outline[0] ?? { x: 0, y: 0 }, corners);
    if ("reason" in readCuts) return notChecked(readCuts.reason);
    hostedCuts = readCuts.cuts;
    corners = readCuts.corners;
  }
  const activeHostedCuts = hostedCuts.filter((cut) => intersects(floorBox, boxOf(cut)));
  const slabRings: CoverageRing[] = [
    { points: outline },
    ...holes.map((points, i) => ({ points, cutId: i })),
    ...activeHostedCuts.map((points, i) => ({ points, cutId: holes.length + i })),
  ];

  let planAreaMm2: number;
  let surfaceAreaMm2: number;
  if (activeHostedCuts.length === 0) {
    ({ planAreaMm2, surfaceAreaMm2 } = areaOf({ outline: localOutline, holes: localHoles, slope: placement?.slope }));
  } else {
    let netMm2 = 0;
    if (slabRings.every(isOrthogonal)) {
      if (!visitOrthogonalCoverage(floorBox, slabRings, (mm2) => { netMm2 += mm2; })) {
        return notChecked("The slab area with hosted cuts could not be measured from these stored coordinates.");
      }
    } else {
      const problem = visitDiagonalCoverage(slabRings, (mm2) => { netMm2 += mm2; });
      if (problem === "complex") return notChecked("The supplied outlines and hosted cuts cross too many times to check together.");
      if (problem === "unreadable") return notChecked("The diagonal plan with hosted cuts could not be measured from these stored coordinates.");
    }
    planAreaMm2 = netMm2;
    const rise = placement?.slope?.rise ?? 0;
    surfaceAreaMm2 = planAreaMm2 * Math.sqrt(1 + rise * rise);
  }
  if (!(planAreaMm2 > 0) || !Number.isFinite(planAreaMm2)) return notChecked("The slab does not have a readable positive net plan area.");
  if (sloped && !Number.isFinite(surfaceAreaMm2)) return notChecked("The slab does not have a readable sloped surface area.");
  // One plane: every plan cell grows by the same ratio on the sloped face.
  const surfaceFactor = sloped ? surfaceAreaMm2 / planAreaMm2 : undefined;
  const rings: CoverageRing[] = [...slabRings];

  const candidates: string[] = [];
  for (const id of [...new Set(roomIds)].sort()) {
    const skip = (code: FloorRoomCoverageExclusion["code"], reason: string) => { excluded.push({ roomId: id, code, reason }); };
    const room = find(id);
    if (!room) { skip("missing", "This room is not in the read. Add its ID to the script's reads."); continue; }
    if (room.kind !== "room" && room.kind !== "space") { skip("unsupported", "This record is not a room or space."); continue; }
    const bounds = room.kind === "space" ? room.bounds : undefined;
    const roomPlacement = room.kind === "room" && room.placement?.kind === "area" ? room.placement : undefined;
    const actual = room.kind === "room" ? roomPlacement?.levelId ?? lookup.levelIdsByName.get(room.partition?.level ?? "") : room.levelId;
    if (!actual || !lookup.levelIds.has(actual) || (bounds?.kind === "bounded" && bounds.levelId !== actual)) {
      skip("unsupported", "This room's level is missing or ambiguous. Read the model's levels and check the room's level.");
      continue;
    }
    const roomSloped = (roomPlacement?.slope?.rise ?? 0) !== 0;
    let roomLevelMm = NaN;
    let roomFloorOffsetMm = 0;
    if (slabPlane === undefined) {
      if (actual !== levelId) { skip("other_level", "This room is on another level."); continue; }
    } else {
      // A space's floor is its level. A room's floor is its area placement's offset above its level (and optional slope).
      if (room.kind === "room" && room.placement && (!roomPlacement || !Number.isFinite(roomPlacement.offsetMm) || !readableSlope(roomPlacement.slope))) {
        skip("unsupported", "This room's floor placement could not be read.");
        continue;
      }
      roomLevelMm = lookup.elevations.get(actual) ?? NaN;
      roomFloorOffsetMm = room.kind === "room" ? roomBody(room).floorOffsetMm : 0;
      const floorMm = roomLevelMm + roomFloorOffsetMm;
      if (!Number.isFinite(floorMm)) { skip("unsupported", "This room's floor height could not be read."); continue; }
      if (!sloped && !roomSloped) {
        const gapMm = floorMm - slabPlane.zMm;
        if (Math.abs(gapMm) > CONTACT_TOLERANCE_MM) {
          excluded.push({ roomId: id, code: "vertical_separation", verticalGap: measure("length", gapMm, "mm"),
            reason: verticalSeparationReason(gapMm, gapMm, units) });
          continue;
        }
      }
    }
    if (bounds?.kind === "bounded" && bounds.open) { skip("open", "The room is no longer closed. Its last outline is not current."); continue; }
    // Count stored corners before checking the rings, so the corner budget bounds that check too.
    corners += (room.kind === "room" ? roomPlacement?.outline ?? room.outline : bounds?.kind === "outline" || bounds?.kind === "bounded" ? bounds.outline : [])?.length ?? 0;
    corners += (roomPlacement?.holes ?? []).reduce((n, ring) => n + ring.length, 0);
    if (corners > MAX_VERTICES) return tooManyCorners();
    const read = roomRings(room);
    if (typeof read === "string") { skip("unsupported", read); continue; }
    const roomIntersectsSlab = intersects(floorBox, boxOf(read.outline));
    if (slabPlane !== undefined && (sloped || roomSloped)) {
      const roomPlane = areaPlane(roomLevelMm, roomFloorOffsetMm, read.outline, roomPlacement?.slope);
      if (!roomPlane) { skip("unsupported", "This room's floor height could not be read."); continue; }
      const gradDiff = Math.hypot(roomPlane.rise.x - slabPlane.rise.x, roomPlane.rise.y - slabPlane.rise.y);
      const originDist = Math.hypot(roomPlane.at.x - slabPlane.at.x, roomPlane.at.y - slabPlane.at.y);
      if (gradDiff * Math.max(slabSpan, originDist, 1) <= 1e-6) {
        // Same slope: the gap between the two planes is constant everywhere.
        const gapMm = planeGapMm(roomPlane, slabPlane, slabPlane.at);
        if (!Number.isFinite(gapMm)) { skip("unsupported", "This room's floor height could not be read."); continue; }
        if (Math.abs(gapMm) > CONTACT_TOLERANCE_MM) {
          excluded.push({ roomId: id, code: "vertical_separation", verticalGap: measure("length", gapMm, "mm"),
            reason: verticalSeparationReason(gapMm, gapMm, units) });
          continue;
        }
      } else if (roomIntersectsSlab) {
        const gap = overlapGapRange(floorBox, slabRings, id, read, roomPlane, slabPlane);
        if (gap === "complex") return notChecked("The supplied outlines cross too many times to check together. Read fewer rooms.");
        if (gap === "unreadable") return notChecked("The diagonal plan could not be measured from these stored coordinates.");
        if (!gap.hasOverlap) {
          candidates.push(id);
          continue;
        }
        if (!Number.isFinite(gap.minGapMm) || !Number.isFinite(gap.maxGapMm)) {
          skip("unsupported", "This room's floor height could not be read.");
          continue;
        }
        if (Math.max(Math.abs(gap.minGapMm), Math.abs(gap.maxGapMm)) > CONTACT_TOLERANCE_MM) {
          const gapMm = Math.abs(gap.maxGapMm) >= Math.abs(gap.minGapMm) ? gap.maxGapMm : gap.minGapMm;
          excluded.push({
            roomId: id,
            code: "vertical_separation",
            verticalGap: measure("length", gapMm, "mm"),
            reason: verticalSeparationReason(gap.minGapMm, gap.maxGapMm, units),
          });
          continue;
        }
      }
    }
    candidates.push(id);
    if (roomIntersectsSlab) {
      for (const points of [read.outline, ...read.holes]) rings.push({ points, roomId: id });
    }
  }
  if (excluded.some(({ code }) => code !== "other_level" && code !== "vertical_separation")) {
    return notChecked("Some supplied room outlines could not be checked. Coverage is unknown.");
  }
  let cells: Tally | undefined;
  if (rings.every(isOrthogonal)) {
    cells = orthogonalCells(floorBox, rings, surfaceFactor);
  } else {
    const diagonal = diagonalCells(rings, surfaceFactor);
    if (diagonal === "complex") return notChecked("The supplied outlines cross too many times to check together. Read fewer rooms.");
    if (diagonal === "unreadable") return notChecked("The diagonal plan could not be measured from these stored coordinates.");
    cells = diagonal;
  }
  // Both sums come from the stored edges. Allow only accumulated floating point roundoff.
  const roundoff = planAreaMm2 * Number.EPSILON * MAX_VERTICES * MAX_VERTICES;
  if (!cells || !Number.isFinite(cells.coveredMm2 + cells.unclaimedMm2) || Math.abs(cells.coveredMm2 + cells.unclaimedMm2 - planAreaMm2) > roundoff) {
    return notChecked("The slab area could not be reconciled with its plan regions. Check the stored slab outline and openings.");
  }
  const result = cells;
  for (const id of candidates) {
    if (!result.checked.has(id)) excluded.push({ roomId: id, code: "outside", reason: "No positive area of this room lies on the solid slab." });
  }
  excluded.sort((a, b) => a.roomId < b.roomId ? -1 : a.roomId > b.roomId ? 1 : 0);
  return {
    status: "checked", scope: "supplied_rooms_only", mode, slabId, levelId,
    ...(contactMm === undefined ? {} : { contactElevation: measure("length", contactMm, "mm") }),
    checkedRoomIds: candidates.filter((id) => result.checked.has(id)), excluded,
    floorArea: rectangleArea(planAreaMm2), coveredArea: rectangleArea(result.coveredMm2),
    unclaimed: { area: rectangleArea(result.unclaimedMm2), regionCount: result.unclaimedCount, regions: result.unclaimed },
    overlap: { area: rectangleArea(result.overlapMm2), regionCount: result.overlapCount, regions: result.overlap },
    ...(surfaceFactor === undefined ? {} : { slabSurface: {
      floorArea: rectangleArea(surfaceAreaMm2),
      coveredArea: rectangleArea(result.coveredMm2 * surfaceFactor),
      unclaimedArea: rectangleArea(result.unclaimedMm2 * surfaceFactor),
      overlapArea: rectangleArea(result.overlapMm2 * surfaceFactor),
    } }),
    ...(budget === undefined ? {} : { budget: floorAreaBudget(budget, planAreaMm2, result.roomMm2) }),
  };
}

/** Legacy rooms name a level. Only a unique exact native level name stands for the ID. */
export function coverageLevels(levels: readonly Level[]) {
  const levelIdsByName = new Map<string, string | undefined>();
  const levelIds = new Set<string>();
  const elevations = new Map<string, number>();
  for (const level of levels) {
    levelIds.add(level.id);
    elevations.set(level.id, level.elevationMm);
    levelIdsByName.set(level.name, levelIdsByName.has(level.name) ? undefined : level.id);
  }
  return { levelIds, levelIdsByName, elevations };
}

export function coverageRoom(find: (id: string) => BimElement | undefined, id: string, levelId: string,
  { levelIds, levelIdsByName }: ReturnType<typeof coverageLevels>): RoomRectangle | FloorRoomCoverageExclusion {
  const skip = (code: FloorRoomCoverageExclusion["code"], reason: string): FloorRoomCoverageExclusion => ({ roomId: id, code, reason });
  const room = find(id);
  if (!room) return skip("missing", "This room is not in the read. Add its ID to the script's reads.");
  if (room.kind !== "room" && room.kind !== "space") return skip("unsupported", "This record is not a room or space.");
  const bounds = room.kind === "space" ? room.bounds : undefined;
  const placement = room.kind === "room" && room.placement?.kind === "area" ? room.placement : undefined;
  const actual = room.kind === "room" ? placement?.levelId ?? levelIdsByName.get(room.partition?.level ?? "") : room.levelId;
  if (!actual || !levelIds.has(actual) || (bounds?.kind === "bounded" && bounds.levelId !== actual)) {
    return skip("unsupported", "This room's level is missing or ambiguous. Read the model's levels and check the room's level.");
  }
  if (actual !== levelId) return skip("other_level", "This room is on another level.");
  if (bounds?.kind === "bounded" && bounds.open) return skip("open", "The room is no longer closed. Its last outline is not current.");
  if (room.kind === "room" && room.placement && (!placement || placement.holes?.length || placement.slope)) {
    return skip("unsupported", "The room's placement is not a flat area without holes.");
  }
  const outline = room.kind === "room" ? placement?.outline ?? room.outline : bounds?.kind === "outline" || bounds?.kind === "bounded" ? bounds.outline : undefined;
  const shape = outline && axisRectangle(outline);
  return shape ? { ...shape, id } : skip("unsupported", "This read needs the room's own axis-aligned rectangular outline.");
}
