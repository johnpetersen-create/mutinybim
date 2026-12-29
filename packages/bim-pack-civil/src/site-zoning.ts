import { z } from "zod";
import {
  ancestorsOf,
  elementsOfKind,
  isReadonlyArray,
  isLiveElement,
  outlineAreaMm2,
  segmentWithinOutline,
  siteLevelOf,
  polygonBounds,
  type BimElement,
  type ModelState,
  type PartInstance,
  type Slab,
  type Space,
  type Vec2,
  type Zone,
} from "@permitzip/bim-kernel";
import { defineCalc, type CalcOutput, type CalcValue, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { buildingSlabs, hasCoordinates, isSiteSlab, isWholeOutline } from "./building-floors";
import { CIVIL_PACK_ID } from "./ids";
import { containsOutline } from "./site-containment";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";

import { type CivilCitation as Citation } from "./citations";
type CalcStep = NonNullable<CalcOutput<unknown>["steps"]>[number];
type CalcIssue = NonNullable<CalcOutput<unknown>["issues"]>[number];
const round = (n: number, d = 2): number => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

/**
 * Live Site Statistics, Zoning Compliance, Metes-and-Bounds, Open-Space vs.
 * Non-Open-Space Verification, Parking / 2010 ADA Standards §208.2 Compliance,
 * and ITE Trip Generation (11th Ed.) engine (Issue #318).
 *
 * Every quantity is derived live from the shared model: moving a building wall,
 * resizing a slab/room, or editing a parking bay immediately updates FAR,
 * impervious %, open space %, required parking/ADA stalls, and ITE trip counts.
 */

const MM_PER_FT = 304.8;
const SQMM_PER_SQFT = MM_PER_FT * MM_PER_FT;
const SQFT_PER_ACRE = 43_560;

// ── Citations ────────────────────────────────────────────────────────────────

const CITE_ZONING: Citation = {
  source: "design_criteria",
  code: "Local Zoning Ordinance",
  edition: null,
  clause: "Bulk, Coverage, Open Space & Parking Standards",
  text: "Local Zoning Ordinance — FAR, impervious coverage, open-space ratio, setbacks, and off-street parking (preliminary — verify against AHJ zoning code)",
};

const CITE_ADA_208: Citation = {
  source: "code",
  code: "2010 ADA Standards for Accessible Design",
  edition: "2010",
  clause: "§208.2 Table 208.2 & §208.2.4",
  text: "2010 ADA Standards §208.2 Table 208.2 (minimum accessible parking spaces) & §208.2.4 (min 1 in 6 van-accessible)",
};

const CITE_ITE_11: Citation = {
  source: "method",
  code: "ITE Trip Generation Manual",
  edition: "11th Ed. (2021)",
  clause: "Average Vehicle Trip Ends (VTE) per 1,000 SF GFA / DU",
  text: "ITE Trip Generation Manual, 11th Ed. (2021) — representative commercial/industrial average trip rates (check against the manual)",
};

// ── ITE Trip Generation Reference Table (11th Ed. representative rates) ──────

export interface IteLandUseRate {
  readonly code: string;
  readonly name: string;
  readonly basis: "per_1000sf" | "per_du";
  readonly weekdayAdtRate: number;
  readonly amPeakRate: number;
  readonly amEnterPct: number;
  readonly pmPeakRate: number;
  readonly pmEnterPct: number;
}

/** The rate used when a site names no land use, or one this table lacks. */
const GENERAL_OFFICE_RATE: IteLandUseRate = {
  code: "710",
  name: "General Office Building",
  basis: "per_1000sf",
  weekdayAdtRate: 10.84,
  amPeakRate: 1.52,
  amEnterPct: 0.88,
  pmPeakRate: 1.44,
  pmEnterPct: 0.17,
};

export const ITE_LAND_USE_RATES: Readonly<Record<string, IteLandUseRate>> = {
  "710": GENERAL_OFFICE_RATE,
  "720": {
    code: "720",
    name: "Medical-Dental Office Building",
    basis: "per_1000sf",
    weekdayAdtRate: 36.0,
    amPeakRate: 3.1,
    amEnterPct: 0.79,
    pmPeakRate: 3.93,
    pmEnterPct: 0.3,
  },
  "820": {
    code: "820",
    name: "Shopping Center / Retail",
    basis: "per_1000sf",
    weekdayAdtRate: 37.01,
    amPeakRate: 0.84,
    amEnterPct: 0.62,
    pmPeakRate: 3.4,
    pmEnterPct: 0.48,
  },
  "110": {
    code: "110",
    name: "General Light Industrial",
    basis: "per_1000sf",
    weekdayAdtRate: 4.87,
    amPeakRate: 0.74,
    amEnterPct: 0.88,
    pmPeakRate: 0.65,
    pmEnterPct: 0.14,
  },
  "150": {
    code: "150",
    name: "Warehousing",
    basis: "per_1000sf",
    weekdayAdtRate: 1.71,
    amPeakRate: 0.17,
    amEnterPct: 0.77,
    pmPeakRate: 0.18,
    pmEnterPct: 0.28,
  },
  "932": {
    code: "932",
    name: "High-Turnover (Sit-Down) Restaurant",
    basis: "per_1000sf",
    weekdayAdtRate: 107.2,
    amPeakRate: 9.57,
    amEnterPct: 0.55,
    pmPeakRate: 9.05,
    pmEnterPct: 0.61,
  },
  "220": {
    code: "220",
    name: "Multifamily Housing (Low-Rise)",
    basis: "per_du",
    weekdayAdtRate: 6.74,
    amPeakRate: 0.4,
    amEnterPct: 0.24,
    pmPeakRate: 0.51,
    pmEnterPct: 0.63,
  },
};

// ── 2010 ADA Standards §208.2 Table 208.2 ────────────────────────────────────

export function requiredAdaStalls(totalProvidedStalls: number): { readonly ada: number; readonly van: number } {
  const n = Math.max(0, Math.floor(totalProvidedStalls));
  if (n === 0) return { ada: 0, van: 0 };
  let ada: number;
  if (n <= 25) ada = 1;
  else if (n <= 50) ada = 2;
  else if (n <= 75) ada = 3;
  else if (n <= 100) ada = 4;
  else if (n <= 150) ada = 5;
  else if (n <= 200) ada = 6;
  else if (n <= 300) ada = 7;
  else if (n <= 400) ada = 8;
  else if (n <= 500) ada = 9;
  else if (n <= 1000) ada = Math.ceil(n * 0.02);
  else ada = 20 + Math.ceil((n - 1000) / 100);
  // 2010 ADA §208.2.4: at least 1 of every 6 (or fraction of 6) accessible spaces shall be van-accessible
  const van = Math.max(1, Math.ceil(ada / 6));
  return { ada, van };
}

// ── Polygon & Geometry Helpers (Pure TS) ─────────────────────────────────────

function numVal(values: Readonly<Record<string, unknown>> | undefined, key: string): number | null {
  const v = values?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function strVal(values: Readonly<Record<string, unknown>> | undefined, key: string): string | null {
  const v = values?.[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

export function zoneOutlineOf(zone: Zone): readonly Vec2[] | null {
  const b = zone.bounds as { readonly kind?: string; readonly outline?: readonly Vec2[] } | undefined;
  if (b?.kind === "outline" && isReadonlyArray(b.outline) && b.outline.length >= 3) {
    return b.outline;
  }
  return null;
}

export function isZoneOfCivilClass(zone: Zone, classId: string): boolean {
  return zone.classId === classId || String(zone.purpose) === classId;
}

export function pointInPolygon(pt: Vec2, poly: readonly Vec2[]): boolean {
  let last = poly.at(-1);
  if (!last || poly.length < 3) return false;
  let inside = false;
  for (const corner of poly) {
    const { x: xi, y: yi } = corner;
    const { x: xj, y: yj } = last;
    last = corner;
    // Boundary points count as inside
    if (pointOnSegment(pt, { x: xi, y: yi }, { x: xj, y: yj }, 1.0)) return true;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointOnSegment(p: Vec2, a: Vec2, b: Vec2, tolMm: number): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y) <= tolMm;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) <= tolMm;
}

function orient2d(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

export function segmentsIntersectStrict(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2, eps = 1e-3): boolean {
  const d1 = orient2d(b1, b2, a1);
  const d2 = orient2d(b1, b2, a2);
  const d3 = orient2d(a1, a2, b1);
  const d4 = orient2d(a1, a2, b2);
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
    return true;
  }
  return false;
}

export function polygonsOverlap(polyA: readonly Vec2[], polyB: readonly Vec2[]): boolean {
  if (polyA.length < 3 || polyB.length < 3) return false;
  // Fast AABB reject
  let minAx = Infinity, maxAx = -Infinity, minAy = Infinity, maxAy = -Infinity;
  for (const p of polyA) {
    if (p.x < minAx) minAx = p.x;
    if (p.x > maxAx) maxAx = p.x;
    if (p.y < minAy) minAy = p.y;
    if (p.y > maxAy) maxAy = p.y;
  }
  let minBx = Infinity, maxBx = -Infinity, minBy = Infinity, maxBy = -Infinity;
  for (const p of polyB) {
    if (p.x < minBx) minBx = p.x;
    if (p.x > maxBx) maxBx = p.x;
    if (p.y < minBy) minBy = p.y;
    if (p.y > maxBy) maxBy = p.y;
  }
  if (maxAx < minBx - 1 || maxBx < minAx - 1 || maxAy < minBy - 1 || maxBy < minAy - 1) return false;

  // Edge crossing
  for (let i = 0; i < polyA.length; i++) {
    const a1 = polyA[i];
    const a2 = polyA[i + 1] ?? polyA[0];
    let b1 = polyB.at(-1);
    if (!a1 || !a2 || !b1) break;
    for (const b2 of polyB) {
      if (segmentsIntersectStrict(a1, a2, b1, b2)) return true;
      b1 = b2;
    }
  }
  // Containment via interior centroids & vertices
  const cA = polygonCentroid(polyA);
  const cB = polygonCentroid(polyB);
  if (pointInPolygon(cA, polyB) || pointInPolygon(cB, polyA)) return true;
  for (const p of polyA) if (pointInPolygon(p, polyB)) return true;
  for (const p of polyB) if (pointInPolygon(p, polyA)) return true;
  return false;
}

/** The same 1 mm boundary allowance as pointInPolygon, over every edge including notches. */
function reachesOutside(footprint: readonly Vec2[], envelope: readonly Vec2[]): boolean {
  return footprint.some((from, i) => !segmentWithinOutline(envelope, from, footprint[(i + 1) % footprint.length] ?? from, 1));
}

export function polygonCentroid(poly: readonly Vec2[]): Vec2 {
  if (poly.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of poly) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / poly.length, y: sy / poly.length };
}

export function polygonPerimeterFt(poly: readonly Vec2[]): number {
  const [first] = poly;
  if (!first || poly.length < 2) return 0;
  let sumMm = 0;
  for (const [i, a] of poly.entries()) {
    const b = poly[i + 1] ?? first;
    sumMm += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return sumMm / MM_PER_FT;
}

/** A damaged outline, which the areas may leave out. */
export interface UnmeasuredOutline {
  readonly id: string;
  readonly name: string;
  readonly kind: "slab" | "pad" | "space" | "room" | "zone";
}

/** True when the floor area may be short because a slab, a space or a room couldn't be measured. */
export function floorAreaIsPartial(stats: Pick<SiteStatisticsResult, "unmeasured">): boolean {
  return stats.unmeasured?.some((o) => o.kind !== "zone") ?? false;
}

/**
 * An outline's area, or null when a corner has no coordinates. Adding such an area to a total would
 * turn the whole total into NaN, so the caller leaves it out and names the outline instead.
 */
function measuredAreaSqFt(outline: readonly Vec2[]): number | null {
  // A space may be drawn without bounds. Slabs with fewer than three
  // corners are already excluded from classification and reported below.
  if (outline.length === 0) return 0;
  return isWholeOutline(outline) ? outlineAreaMm2(outline) / SQMM_PER_SQFT : null;
}

/**
 * The building of an outline that can't be measured. The setback, easement and vehicle checks still use
 * its other corners: it adds no area, but it is still in the way.
 */
function unmeasuredFootprint(footprint: Omit<BuildingFootprintSummary, "areaSqFt">): BuildingFootprintSummary {
  return { ...footprint, outline: footprint.outline.filter(hasCoordinates), areaSqFt: 0 };
}

// ── Building Footprint & GFA Discovery (Live from Model Elements) ────────────

export interface BuildingFootprintSummary {
  readonly elementId: string;
  readonly name: string;
  readonly levelId: string;
  readonly outline: readonly Vec2[];
  /** Zero when the outline can't be measured. It is named in `unmeasured` then. */
  readonly areaSqFt: number;
}

/** The level the site stands on: the first one near project zero, else the lowest. */
export function groundLevelOf(elements: ModelState["elements"]) {
  return siteLevelOf([...elementsOfKind(elements, "level")]);
}

export function discoverBuildingGeometry(model: Pick<ModelState, "elements">, parcel?: readonly Vec2[] | null): {
  readonly floorsWithinParcel: boolean;
  readonly footprintWithinParcel: boolean;
  /** All measured slabs are on the parcel, even if other slabs were unreadable. */
  readonly measuredSlabsWithinParcel: boolean;
  readonly groundFootprints: readonly BuildingFootprintSummary[];
  readonly buildingFootprintSqFt: number;
  readonly totalGfaSqFt: number;
  /** Hard pads on the ground outside the building (door landings, stoops): impervious, but no floor area. */
  readonly padSqFt: number;
  /** Floors, pads, spaces and rooms these areas leave out. */
  readonly unmeasured: readonly UnmeasuredOutline[];
} {
  const groundLevel = groundLevelOf(model.elements);
  const groundLevelId = groundLevel?.id;

  const { floors, pads } = buildingSlabs(model);
  const isOnGround = (slab: Slab): boolean => {
    const slabLevel = slab.partition?.level;
    return !groundLevel || !slabLevel || slabLevel === groundLevelId || slabLevel.toLowerCase() === groundLevel.name.toLowerCase();
  };

  // Ground-level building footprints: prefer floor slabs on ground level (excluding exterior site slabs if any)
  const groundFootprints: BuildingFootprintSummary[] = [];
  const unmeasured: UnmeasuredOutline[] = [];
  let groundSlabSqFt = 0;
  let allSlabSqFt = 0;
  // Scope the same contributors that supply GFA without a second model scan.
  let floorsWithinParcel = !!parcel;
  let footprintWithinParcel = !!parcel;
  let missingFloor = false;
  let missingFootprint = false;

  for (const slab of floors) {
    if (inMassingStudy(model.elements, slab)) continue;
    const areaSqFt = measuredAreaSqFt(slab.outline);
    const isGroundSlab = isOnGround(slab);
    const footprint = { elementId: slab.id, name: slab.id, levelId: slab.partition?.level ?? groundLevelId ?? "", outline: slab.outline };
    if (areaSqFt === null) {
      unmeasured.push({ id: slab.id, name: slab.id, kind: "slab" });
      missingFloor = true;
      if (isGroundSlab) {
        missingFootprint = true;
        groundFootprints.push(unmeasuredFootprint(footprint));
      }
      continue;
    }
    if (areaSqFt <= 1) continue;
    allSlabSqFt += areaSqFt;
    // A previous upper floor can invalidate the floor total while the ground
    // footprints still need checking. Clip each contributing slab at most once.
    if (parcel && (floorsWithinParcel || (isGroundSlab && footprintWithinParcel)) && !containsOutline(parcel, slab.outline)) {
      floorsWithinParcel = false;
      if (isGroundSlab) footprintWithinParcel = false;
    }
    if (isGroundSlab) {
      groundSlabSqFt += areaSqFt;
      groundFootprints.push({ ...footprint, areaSqFt });
    }
  }

  let padSqFt = 0;
  for (const pad of pads) {
    if (inMassingStudy(model.elements, pad)) continue;
    if (!isOnGround(pad)) continue;
    const areaSqFt = measuredAreaSqFt(pad.outline);
    if (areaSqFt === null) {
      unmeasured.push({ id: pad.id, name: pad.id, kind: "pad" });
      missingFootprint = true;
      continue;
    }
    padSqFt += areaSqFt;
    // Pads are in the impervious cover, which reads whether the footprint is all on the parcel.
    if (parcel && footprintWithinParcel && !containsOutline(parcel, pad.outline)) footprintWithinParcel = false;
  }

  // Fallback to rooms/spaces if no floor slabs are modeled. Decide before the
  // loops add to the list: every ground room and space is a footprint, not
  // only the first. A ground slab that can't be measured leaves the rooms to give the area.
  const noGroundSlab = groundSlabSqFt === 0;
  const rooms = noGroundSlab ? elementsOfKind(model.elements, "room") : [];
  const spaces = noGroundSlab ? elementsOfKind(model.elements, "space") : [];
  let roomGroundSqFt = 0;
  let roomAllSqFt = 0;
  // Rooms inside a space that is counted already (a suite) add no area of their own.
  const nestedRooms = new Set<string>();
  const drawnSpaces = spaces.flatMap((sp) => {
    if (sp.bounds.kind !== "outline") return [];
    const { outline } = sp.bounds;
    const bounds = measuredAreaSqFt(outline) === null ? null : polygonBounds(outline);
    if (!bounds) return [];
    const { min, max } = bounds;
    return [{ levelId: sp.levelId, outline, west: min.x - 1, east: max.x + 1, south: min.y - 1, north: max.y + 1 }];
  });
  const levelOfLinkedRoom = new Map<string, Space["levelId"]>();
  for (const sp of spaces) {
    if (sp.bounds.kind === "rooms") for (const rid of sp.bounds.roomIds) levelOfLinkedRoom.set(rid, sp.levelId);
    if (sp.bounds.kind === "rooms" && ancestorsOf(model.elements, sp).some((a) => a.kind === "space" && a.bounds.kind === "outline" && measuredAreaSqFt(a.bounds.outline) !== null)) {
      for (const rid of sp.bounds.roomIds) nestedRooms.add(rid);
    }
    const sf = sp.bounds.kind === "outline" ? measuredAreaSqFt(sp.bounds.outline) : 0;
    const onGround = !groundLevelId || sp.levelId === groundLevelId;
    if (sf === null) {
      unmeasured.push({ id: sp.id, name: sp.name || sp.id, kind: "space" });
      if (!allSlabSqFt) floorsWithinParcel = false;
      if (onGround) {
        footprintWithinParcel = false;
        if (sp.bounds.kind === "outline") groundFootprints.push(unmeasuredFootprint({ elementId: sp.id, name: sp.name || sp.id, levelId: sp.levelId ?? "", outline: sp.bounds.outline }));
      }
      continue;
    }
    if (sf > 1) {
      roomAllSqFt += sf;
      if ((!allSlabSqFt || (onGround && !groundSlabSqFt)) && parcel &&
          (sp.bounds.kind !== "outline" || !containsOutline(parcel, sp.bounds.outline))) {
        if (!allSlabSqFt) floorsWithinParcel = false;
        if (onGround && !groundSlabSqFt) footprintWithinParcel = false;
      }
      if (onGround) {
        roomGroundSqFt += sf;
        if (noGroundSlab && sp.bounds.kind === "outline") {
          groundFootprints.push({
            elementId: sp.id,
            name: sp.name || sp.id,
            levelId: sp.levelId ?? "",
            outline: sp.bounds.outline,
            areaSqFt: sf,
          });
        }
      }
    }
  }
  for (const rm of rooms) {
    const sf =
      typeof rm.areaSqM === "number" && rm.areaSqM > 0
        ? rm.areaSqM * 10.763910416709722
        : Array.isArray(rm.outline) && rm.outline.length >= 3
          ? measuredAreaSqFt(rm.outline)
          : 0;
    const lvlName = rm.partition?.level;
    const isGround = !groundLevel || !lvlName || lvlName === groundLevelId || lvlName.toLowerCase() === groundLevel.name.toLowerCase();
    if (sf === null) {
      if (isGround) groundFootprints.push(unmeasuredFootprint({ elementId: rm.id, name: rm.name || rm.id, levelId: groundLevelId ?? "", outline: rm.outline }));
      // A room in a counted suite adds no area of its own, so nothing is missing. A room that only lies
      // inside a drawn space is named: without all its corners, nothing shows that it lies wholly inside.
      if (nestedRooms.has(rm.id)) continue;
      unmeasured.push({ id: rm.id, name: rm.name || rm.id, kind: "room" });
      if (!allSlabSqFt) floorsWithinParcel = false;
      if (isGround) footprintWithinParcel = false;
      continue;
    }
    if (sf > 1) {
      // Nor does a room with a space of its own that lies inside a drawn space on that level.
      // The box around the space rules out nearly all of them before the exact test.
      const spaceLevel = levelOfLinkedRoom.get(rm.id), corner = rm.outline?.[0];
      const insideDrawnSpace = levelOfLinkedRoom.has(rm.id) && corner !== undefined && drawnSpaces.some((sp) =>
        corner.x >= sp.west && corner.x <= sp.east && corner.y >= sp.south && corner.y <= sp.north
        && sp.levelId === spaceLevel && containsOutline(sp.outline, rm.outline));
      const addedSqFt = nestedRooms.has(rm.id) || insideDrawnSpace ? 0 : sf;
      roomAllSqFt += addedSqFt;
      if ((!allSlabSqFt || (isGround && !groundSlabSqFt)) && parcel &&
          (!rm.outline || rm.outline.length < 3 || !containsOutline(parcel, rm.outline))) {
        if (!allSlabSqFt) floorsWithinParcel = false;
        if (isGround && !groundSlabSqFt) footprintWithinParcel = false;
      }
      if (isGround) {
        roomGroundSqFt += addedSqFt;
        if (noGroundSlab && Array.isArray(rm.outline) && rm.outline.length >= 3) {
          groundFootprints.push({
            elementId: rm.id,
            name: rm.name || rm.id,
            levelId: groundLevelId ?? "",
            outline: rm.outline,
            areaSqFt: sf,
          });
        }
      }
    }
  }

  const buildingFootprintSqFt = groundSlabSqFt > 0 ? groundSlabSqFt : roomGroundSqFt;
  const totalGfaSqFt = allSlabSqFt > 0 ? allSlabSqFt : roomAllSqFt;

  return {
    floorsWithinParcel: floorsWithinParcel && !missingFloor,
    footprintWithinParcel: footprintWithinParcel && !missingFootprint,
    measuredSlabsWithinParcel: groundSlabSqFt > 0 && floorsWithinParcel && footprintWithinParcel,
    groundFootprints,
    buildingFootprintSqFt: round(buildingFootprintSqFt, 1),
    totalGfaSqFt: round(totalGfaSqFt, 1),
    padSqFt: round(padSqFt, 1),
    unmeasured,
  };
}

// ── Site Statistics Evaluation ───────────────────────────────────────────────

export interface MetesAndBoundsCourse {
  readonly course: string;
  readonly from: Vec2;
  readonly to: Vec2;
  readonly bearing: string;
  readonly distanceFt: number;
}

export interface SiteEasementSummary {
  readonly id: string;
  readonly name: string;
  readonly easementType: string;
  readonly grantee: string;
  readonly widthFt: number | null;
  readonly instrumentRef: string;
  readonly areaSqFt: number;
  readonly buildingConflictIds: readonly string[];
}

export interface SiteParkingBaySummary {
  readonly id: string;
  readonly name: string;
  readonly stallType: string;
  readonly totalStalls: number;
  readonly adaStalls: number;
  readonly adaVanStalls: number;
  readonly loadingSpaces: number;
  readonly areaSqFt: number;
}

export interface IteTripGenSummary {
  readonly code: string;
  readonly landUseName: string;
  readonly basisQty: number;
  readonly basisLabel: string;
  readonly weekdayAdt: number;
  readonly amPeakTotal: number;
  readonly amPeakEnter: number;
  readonly amPeakExit: number;
  readonly pmPeakTotal: number;
  readonly pmPeakEnter: number;
  readonly pmPeakExit: number;
}

export interface SiteStatisticsOptions {
  readonly parcelId?: string;
  readonly iteLandUseCode?: string;
  readonly dwellingUnits?: number;
  readonly maxFar?: number;
  readonly maxImperviousPct?: number;
  readonly minOpenSpacePct?: number;
  readonly parkingRatioPer1000Sf?: number;
  readonly requiredLoadingSpaces?: number;
}

export type ZoningLimitKey = "maxFar" | "maxImperviousPct" | "minOpenSpacePct" | "parkingRatioPer1000Sf" | "requiredLoadingSpaces";

/** One zoning limit the site is measured against, and where its value comes from. */
export interface ZoningLimit {
  readonly key: ZoningLimitKey;
  readonly label: string;
  readonly value: number;
  /** "%", "stalls per 1,000 SF", or null for a ratio or a count. */
  readonly unit: string | null;
  /**
   * "option": the caller passed it. "parcel": stored on the parcel. "built_in": nobody set it, and the value is
   * this calculation's own stand-in, not the site's zoning.
   */
  readonly source: "option" | "parcel" | "built_in";
}

const ZONING_LIMITS: readonly { readonly key: ZoningLimitKey; readonly param: string; readonly label: string; readonly unit: string | null; readonly builtIn: number; readonly whole?: true }[] = [
  { key: "maxFar", param: SITE_LAYOUT_PARAM.maxFar, label: "maximum FAR", unit: null, builtIn: 0.5 },
  { key: "maxImperviousPct", param: SITE_LAYOUT_PARAM.maxImperviousPct, label: "maximum impervious coverage", unit: "%", builtIn: 75 },
  { key: "minOpenSpacePct", param: SITE_LAYOUT_PARAM.minOpenSpacePct, label: "minimum open space", unit: "%", builtIn: 20 },
  { key: "parkingRatioPer1000Sf", param: SITE_LAYOUT_PARAM.parkingRatioPer1000Sf, label: "parking ratio", unit: "stalls per 1,000 SF", builtIn: 3.0 },
  { key: "requiredLoadingSpaces", param: SITE_LAYOUT_PARAM.requiredLoadingSpaces, label: "required loading spaces", unit: null, builtIn: 0, whole: true },
];

/** Each zoning limit in force: the caller's, else the parcel's, else a built-in stand-in. A value equal to the stand-in still counts as set. */
export function zoningLimits(options: SiteStatisticsOptions = {}, values?: Readonly<Record<string, unknown>>): readonly ZoningLimit[] {
  return ZONING_LIMITS.map(({ key, param, label, unit, builtIn, whole }): ZoningLimit => {
    const option = options[key];
    if (option !== undefined && option !== null) return { key, label, unit, value: option, source: "option" };
    const stored = numVal(values, param);
    if (stored !== null) return { key, label, unit, value: whole ? Math.round(stored) : stored, source: "parcel" };
    return { key, label, unit, value: builtIn, source: "built_in" };
  });
}

/** A limit as a sentence names it: "maximum impervious coverage 75%". */
export function zoningLimitText(limit: ZoningLimit): string {
  const unit = limit.unit === null ? "" : limit.unit === "%" ? "%" : ` ${limit.unit}`;
  return `${limit.label} ${limit.value}${unit}`;
}

function parkingRatioIsSet(limits: readonly ZoningLimit[]): boolean {
  return limits.some((l) => l.key === "parkingRatioPer1000Sf" && l.source !== "built_in");
}

export interface SiteStatisticsResult {
  /** Inputs before preliminary defaults, and the scope of the geometry checks. */
  readonly controlBasis: {
    readonly parcelCount: number;
    readonly hasParcelArea: boolean;
    /** Every parking bay has a nonempty outline wholly inside this parcel. */
    readonly parkingWithinParcel: boolean;
    readonly floorsWithinParcel: boolean;
    /** Missing floor geometry precludes a positive zoning determination on its quantities. */
    readonly incompleteFloorArea?: true;
    readonly coverageWithinParcel: boolean;
    readonly imperviousExceedsParcel: boolean;
    readonly openSpaceAreaConflict: boolean;
    readonly zoningDistrict: string | null;
    readonly maxFar: number | null;
    readonly maxImperviousPct: number | null;
    readonly minOpenSpacePct: number | null;
    readonly parkingRatioPer1000Sf: number | null;
    readonly setbacksChecked: boolean;
    readonly easementsChecked: boolean;
  };
  readonly parcelId: string | null;
  readonly parcelName: string;
  readonly parcelNumber: string;
  readonly zoningDistrict: string;
  readonly deedRef: string;
  readonly parcelAreaSqFt: number;
  readonly parcelAreaAcres: number;
  readonly parcelPerimeterFt: number;
  readonly metesAndBounds: readonly MetesAndBoundsCourse[];

  readonly buildingFootprintSqFt: number;
  readonly totalGfaSqFt: number;
  readonly providedFar: number;
  readonly maxFar: number | null;
  readonly passFar: boolean;

  readonly imperviousBreakdown: {
    readonly buildingSqFt: number;
    readonly parkingAndDriveSqFt: number;
    readonly sidewalkSqFt: number;
    readonly dumpsterAndPadsSqFt: number;
    readonly totalImperviousSqFt: number;
    readonly imperviousPct: number;
    readonly maxImperviousPct: number | null;
    readonly passImpervious: boolean;
  };

  readonly openSpace: {
    readonly dedicatedOpenSpaceSqFt: number;
    readonly derivedPerviousSqFt: number;
    readonly qualifyingOpenSpaceSqFt: number;
    readonly nonOpenSpaceSqFt: number;
    readonly openSpacePct: number;
    readonly minOpenSpacePct: number | null;
    readonly passOpenSpace: boolean;
  };

  readonly parking: {
    readonly bays: readonly SiteParkingBaySummary[];
    readonly providedTotal: number;
    readonly providedStandard: number;
    readonly providedAda: number;
    readonly providedAdaVan: number;
    readonly providedLoading: number;
    readonly requiredTotal: number;
    readonly requiredAda: number;
    readonly requiredAdaVan: number;
    /** General table for one future facility at the zoning target, separate from the spaces drawn. */
    readonly adaAtParkingTarget?: { readonly ada: number; readonly van: number };
    readonly requiredLoading: number;
    readonly ratioPer1000Sf: number;
    readonly passParking: boolean;
    readonly passAda: boolean;
    readonly passLoading: boolean;
  };

  readonly lodAreaSqFt: number;
  readonly lodAreaAcres: number;

  readonly setbacks: {
    readonly frontFt: number | null;
    readonly sideFt: number | null;
    readonly rearFt: number | null;
    readonly encroachments: readonly { readonly setbackId: string; readonly buildingId: string; readonly buildingName: string }[];
    readonly passSetbacks: boolean;
  };

  readonly easements: readonly SiteEasementSummary[];
  readonly passEasements: boolean;
  readonly iteTrips: IteTripGenSummary;
  /** Every zoning limit the checks used, and where each came from. */
  readonly limits: readonly ZoningLimit[];
  /** False when a built-in value stands in for a limit nobody set. A pass then says nothing about the site's zoning. */
  readonly allLimitsSet: boolean;
  /** Whether the model quantities used in each comparison belong to the selected parcel. */
  readonly scope: {
    readonly far: boolean;
    readonly impervious: boolean;
    readonly openSpace: boolean;
    readonly parking: boolean;
    readonly accessible: boolean;
    readonly loading: boolean;
  };
  /** False with no parcel, or one with no area. FAR, impervious coverage and open space are then 0 because nothing was measured. */
  readonly parcelMeasured: boolean;
  /** Damaged outlines, which the areas may leave out. Absent when there are none. */
  readonly unmeasured?: readonly UnmeasuredOutline[];
  /** Only supplied limits and quantities verified for the parcel can return an overall pass. */
  readonly overallPass: boolean;
}

function formatBearingDistance(from: Vec2, to: Vec2): { readonly bearing: string; readonly distanceMm: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distanceMm = Math.hypot(dx, dy);
  if (distanceMm < 1e-6) return { bearing: "N 00°00'00\" E", distanceMm: 0 };
  const ns = dy >= 0 ? "N" : "S";
  const ew = dx >= 0 ? "E" : "W";
  const deg = (Math.atan2(Math.abs(dx), Math.abs(dy)) * 180) / Math.PI;
  const totalSec = Math.round(deg * 3600);
  const d = Math.floor(totalSec / 3600);
  const rem = totalSec - d * 3600;
  const m = Math.floor(rem / 60);
  const s = rem - m * 60;
  const pad = (v: number) => String(v).padStart(2, "0");
  return { bearing: `${ns} ${pad(d)}°${pad(m)}'${pad(s)}" ${ew}`, distanceMm };
}

// Alternatives overlaid on a separate study lot are checked individually
// by massing_fit. Do not sum their mutually exclusive floors or apply that
// lot's setback to the project's buildings. Visibility is irrelevant. A
// missing or broken link never removes an element from project checks.
function inMassingStudy(elements: ModelState["elements"], element: Zone | Slab): boolean {
  const id = element.values?.[SITE_LAYOUT_PARAM.massingStudy];
  if (typeof id !== "string" || !id) return false;
  const lot = elements[id];
  return lot?.kind === "zone" && isZoneOfCivilClass(lot, SITE_LAYOUT_CLASS.parcel) &&
    lot.values?.[SITE_LAYOUT_PARAM.massingStudy] === lot.id;
}

export function evaluateSiteStatistics(
  model: Pick<ModelState, "elements">,
  options: SiteStatisticsOptions = {},
): SiteStatisticsResult {
  const zones = ([...elementsOfKind(model.elements, "zone")] as Zone[]).filter(zone => !inMassingStudy(model.elements, zone));
  const parts = [...elementsOfKind(model.elements, "part")] as PartInstance[];

  const parcelZones = zones.filter((z) => isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parcel));
  const parcel =
    (options.parcelId === undefined ? parcelZones[0] : parcelZones.find((z) => z.id === options.parcelId)) ?? null;

  const parcelOutline = parcel ? zoneOutlineOf(parcel) : null;
  const parcelAreaSqFt = parcelOutline ? outlineAreaMm2(parcelOutline) / SQMM_PER_SQFT : 0;
  const parcelAreaAcres = parcelAreaSqFt / SQFT_PER_ACRE;
  const parcelPerimeterFt = parcelOutline ? polygonPerimeterFt(parcelOutline) : 0;

  const metesAndBounds: MetesAndBoundsCourse[] = [];
  if (parcelOutline && parcelOutline.length >= 3) {
    for (const [i, from] of parcelOutline.entries()) {
      const to = parcelOutline[i + 1] ?? parcelOutline[0];
      if (!to) break;
      const bd = formatBearingDistance(from, to);
      metesAndBounds.push({
        course: `L${i + 1}`,
        from,
        to,
        bearing: bd.bearing,
        distanceFt: round(bd.distanceMm / MM_PER_FT, 2),
      });
    }
  }

  const building = discoverBuildingGeometry(model, parcelOutline);
  const unmeasured = new Map(building.unmeasured.map((o) => [o.id, o]));
  /** What a zone adds to a total: nothing when it has no outline, or one that can't be measured. */
  const zoneAreaSqFt = (z: Zone, outline: readonly Vec2[] | null): number => {
    if (!outline) return 0;
    const areaSqFt = measuredAreaSqFt(outline);
    if (areaSqFt === null) unmeasured.set(z.id, { id: z.id, name: z.name || z.id, kind: "zone" });
    return areaSqFt ?? 0;
  };

  // Parking bays
  const bays: SiteParkingBaySummary[] = [];
  // The preliminary totals remain model-wide. A parcel comparison also
  // needs evidence that every parking bay lies inside this boundary.
  let parkingWithinParcel = parcelAreaSqFt > 0;
  let parkingBayAreaSqFt = 0;
  let providedTotal = 0;
  let providedAda = 0;
  let providedAdaVan = 0;
  let providedLoading = 0;

  for (const z of zones) {
    if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.parkingBay)) continue;
    const out = zoneOutlineOf(z);
    const areaSqFt = zoneAreaSqFt(z, out);
    if (!out || !parcelOutline || !(areaSqFt > 0) || !containsOutline(parcelOutline, out)) parkingWithinParcel = false;
    parkingBayAreaSqFt += areaSqFt;
    const stallType = strVal(z.values, SITE_LAYOUT_PARAM.stallType) ?? "standard";
    const total = Math.max(0, Math.round(numVal(z.values, SITE_LAYOUT_PARAM.stallCount) ?? 0));
    const ada = Math.max(0, Math.round(numVal(z.values, SITE_LAYOUT_PARAM.adaStallCount) ?? (stallType === "ada" || stallType === "ada_van" ? total : 0)));
    const van = Math.max(0, Math.round(numVal(z.values, SITE_LAYOUT_PARAM.adaVanStallCount) ?? (stallType === "ada_van" ? ada : 0)));
    const loading = Math.max(0, Math.round(numVal(z.values, SITE_LAYOUT_PARAM.loadingSpaceCount) ?? (stallType === "loading" ? total : 0)));
    providedTotal += total;
    providedAda += ada;
    providedAdaVan += van;
    providedLoading += loading;
    bays.push({
      id: z.id,
      name: z.name || z.id,
      stallType,
      totalStalls: total,
      adaStalls: ada,
      adaVanStalls: van,
      loadingSpaces: loading,
      areaSqFt: round(areaSqFt, 1),
    });
  }

  // Pavement areas & sidewalks
  let pavingWithinParcel = parkingWithinParcel;
  let drivePavementSqFt = 0;
  let dumpsterPadSqFt = 0;
  let damagedDumpsterPad = false;
  // A door landing or a stoop is paving, not building.
  let sidewalkSqFt = building.padSqFt;

  for (const z of zones) {
    const out = zoneOutlineOf(z);
    const pavement = isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.pavementArea);
    if (!pavement && !isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.sidewalk)) continue;
    const sf = zoneAreaSqFt(z, out);
    if (!out || !parcelOutline || !(sf > 0) || !containsOutline(parcelOutline, out)) pavingWithinParcel = false;
    if (!out) continue;
    if (pavement) {
      const role = strVal(z.values, SITE_LAYOUT_PARAM.pavementRole) ?? "drive_aisle";
      const loading = Math.max(0, Math.round(numVal(z.values, SITE_LAYOUT_PARAM.loadingSpaceCount) ?? 0));
      providedLoading += loading;
      if (role === "dumpster_pad") {
        dumpsterPadSqFt += sf;
        damagedDumpsterPad ||= unmeasured.has(z.id);
      } else drivePavementSqFt += sf;
    } else {
      sidewalkSqFt += sf;
    }
  }

  // Count placed dumpster enclosure parts (12' x 12' = 144 SF pad each if no explicit dumpster_pad zone)
  const dumpsterParts = parts.filter((p) => p.classId === SITE_LAYOUT_CLASS.dumpsterEnclosure);
  if (dumpsterPadSqFt === 0 && !damagedDumpsterPad && dumpsterParts.length > 0) {
    // A count-based allowance has no traced pad to locate on a particular parcel.
    pavingWithinParcel = false;
    dumpsterPadSqFt = dumpsterParts.length * 144;
  }

  const parkingAndDriveSqFt = parkingBayAreaSqFt + drivePavementSqFt;
  const totalImperviousSqFt = building.buildingFootprintSqFt + parkingAndDriveSqFt + sidewalkSqFt + dumpsterPadSqFt;
  const imperviousPct = parcelAreaSqFt > 0 ? (totalImperviousSqFt / parcelAreaSqFt) * 100 : 0;

  // Open space vs. non-open space
  let dedicatedOpenSpaceSqFt = 0;
  let openSpaceOutsideParcel = false;
  for (const z of zones) {
    if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.openSpace) && !isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.landscapeBed)) continue;
    const out = zoneOutlineOf(z);
    const areaSqFt = zoneAreaSqFt(z, out);
    dedicatedOpenSpaceSqFt += areaSqFt;
    if (!out || !parcelOutline || !(areaSqFt > 0) || !containsOutline(parcelOutline, out)) openSpaceOutsideParcel = true;
  }
  const derivedPerviousSqFt = Math.max(0, parcelAreaSqFt - totalImperviousSqFt);
  const qualifyingOpenSpaceSqFt = dedicatedOpenSpaceSqFt > 0 ? Math.min(parcelAreaSqFt, dedicatedOpenSpaceSqFt) : derivedPerviousSqFt;
  const nonOpenSpaceSqFt = Math.max(0, parcelAreaSqFt - qualifyingOpenSpaceSqFt);
  const openSpacePct = parcelAreaSqFt > 0 ? (qualifyingOpenSpaceSqFt / parcelAreaSqFt) * 100 : 0;

  // LOD area
  let lodAreaSqFt = 0;
  for (const z of zones) {
    if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.escLod)) continue;
    lodAreaSqFt += zoneAreaSqFt(z, zoneOutlineOf(z));
  }

  // Zoning limits
  const limits = zoningLimits(options, parcel?.values);
  const inForce = Object.fromEntries(limits.map((l) => [l.key, l.value])) as Record<ZoningLimitKey, number>;
  const { maxFar, maxImperviousPct, minOpenSpacePct, parkingRatioPer1000Sf: ratioPer1000Sf, requiredLoadingSpaces: requiredLoading } = inForce;
  // Only stated controls are published to the Development summary.
  const declared = (key: ZoningLimitKey) => limits.find((l) => l.key === key && l.source !== "built_in")?.value ?? null;
  const stated = {
    zoningDistrict: strVal(parcel?.values, SITE_LAYOUT_PARAM.zoningDistrict),
    maxFar: declared("maxFar"),
    maxImperviousPct: declared("maxImperviousPct"),
    minOpenSpacePct: declared("minOpenSpacePct"),
    parkingRatioPer1000Sf: declared("parkingRatioPer1000Sf"),
  };

  const providedFar = parcelAreaSqFt > 0 ? building.totalGfaSqFt / parcelAreaSqFt : 0;
  const passFar = providedFar <= maxFar + 1e-6;
  const passImpervious = imperviousPct <= maxImperviousPct + 1e-6;
  const passOpenSpace = openSpacePct >= minOpenSpacePct - 1e-6;

  const requiredTotal = building.totalGfaSqFt > 0 ? Math.ceil((building.totalGfaSqFt / 1000) * ratioPer1000Sf) : 0;
  // Table 208.2 uses the spaces provided in a facility. Treat these bays as
  // one facility. Expanding to the zoning target is a separate planning case.
  const adaReq = requiredAdaStalls(providedTotal);
  const passParking = providedTotal >= requiredTotal;
  const passAda = providedAda >= adaReq.ada && providedAdaVan >= adaReq.van;
  const passLoading = providedLoading >= requiredLoading;

  // Setback encroachment check: a ground building footprint must lie wholly inside the drawn buildable setback envelope
  const setbackZones = zones.filter((z) => isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.setback));
  const encroachments: { readonly setbackId: string; readonly buildingId: string; readonly buildingName: string }[] = [];
  let checkedEnvelopes = 0;
  for (const sb of setbackZones) {
    const sbOut = zoneOutlineOf(sb);
    if (!sbOut) continue;
    if (outlineAreaMm2(sbOut) > 0) checkedEnvelopes++;
    for (const fp of building.groundFootprints) {
      if (reachesOutside(fp.outline, sbOut)) {
        encroachments.push({ setbackId: sb.id, buildingId: fp.elementId, buildingName: fp.name });
      }
    }
  }

  // Easement building conflict check
  const easementZones = zones.filter((z) => isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.easement));
  const easements: SiteEasementSummary[] = [];
  for (const ez of easementZones) {
    const ezOut = zoneOutlineOf(ez);
    const areaSqFt = ezOut ? outlineAreaMm2(ezOut) / SQMM_PER_SQFT : 0;
    const easementType = strVal(ez.values, SITE_LAYOUT_PARAM.easementType) ?? "public_utility";
    const conflicts: string[] = [];
    if (ezOut && easementType !== "temporary_construction") {
      for (const fp of building.groundFootprints) {
        if (polygonsOverlap(fp.outline, ezOut)) {
          conflicts.push(fp.elementId);
        }
      }
    }
    easements.push({
      id: ez.id,
      name: ez.name || ez.id,
      easementType,
      grantee: strVal(ez.values, SITE_LAYOUT_PARAM.easementGrantee) ?? "Municipal / Utility",
      widthFt: numVal(ez.values, SITE_LAYOUT_PARAM.easementWidthFt),
      instrumentRef: strVal(ez.values, SITE_LAYOUT_PARAM.instrumentRef) ?? "To be recorded",
      areaSqFt: round(areaSqFt, 1),
      buildingConflictIds: conflicts,
    });
  }
  const passEasements = easements.every((e) => e.buildingConflictIds.length === 0);

  // ITE Trip Generation (11th Ed.)
  const iteCode = options.iteLandUseCode ?? strVal(parcel?.values, SITE_LAYOUT_PARAM.iteLandUseCode) ?? "710";
  const rate = ITE_LAND_USE_RATES[iteCode] ?? GENERAL_OFFICE_RATE;
  const basisQty =
    rate.basis === "per_du"
      ? (options.dwellingUnits ?? Math.max(1, Math.round(building.totalGfaSqFt / 1000)))
      : building.totalGfaSqFt / 1000;
  const weekdayAdt = Math.round(basisQty * rate.weekdayAdtRate);
  const amPeakTotal = Math.round(basisQty * rate.amPeakRate);
  const amPeakEnter = Math.round(amPeakTotal * rate.amEnterPct);
  const amPeakExit = Math.max(0, amPeakTotal - amPeakEnter);
  const pmPeakTotal = Math.round(basisQty * rate.pmPeakRate);
  const pmPeakEnter = Math.round(pmPeakTotal * rate.pmEnterPct);
  const pmPeakExit = Math.max(0, pmPeakTotal - pmPeakEnter);

  const iteTrips: IteTripGenSummary = {
    code: rate.code,
    landUseName: rate.name,
    basisQty: round(basisQty, 2),
    basisLabel: rate.basis === "per_du" ? `${round(basisQty, 0)} DU` : `${round(basisQty, 2)} kSF GFA`,
    weekdayAdt,
    amPeakTotal,
    amPeakEnter,
    amPeakExit,
    pmPeakTotal,
    pmPeakEnter,
    pmPeakExit,
  };

  const passSetbacks = encroachments.length === 0;
  const parcelMeasured = parcelAreaSqFt > 0;
  const allLimitsSet = limits.every((l) => l.source !== "built_in");
  const imperviousExceedsParcel = totalImperviousSqFt > parcelAreaSqFt + 1e-6;
  const coverageWithinParcel = building.footprintWithinParcel && building.floorsWithinParcel && pavingWithinParcel;
  const openSpaceAreaConflict = openSpaceOutsideParcel || (dedicatedOpenSpaceSqFt > 0
    ? dedicatedOpenSpaceSqFt > parcelAreaSqFt + 1e-6
    : !coverageWithinParcel || imperviousExceedsParcel);
  // Quantities are model-wide. Selecting a boundary alone cannot assign off-site work to that parcel.
  // A sound, bounded subtotal can prove a violation even if another floor
  // was unreadable. It cannot prove compliance. Don't extend this to guessed
  // room areas or to an off-site or unmeasured parking/paving inventory.
  const measuredCoverage = building.measuredSlabsWithinParcel && pavingWithinParcel;
  const scope = {
    far: parcelMeasured && (building.floorsWithinParcel || (!passFar && stated.maxFar !== null && building.measuredSlabsWithinParcel)),
    impervious: parcelMeasured && !imperviousExceedsParcel && (coverageWithinParcel || (!passImpervious && stated.maxImperviousPct !== null && measuredCoverage)),
    openSpace: parcelMeasured && (!openSpaceAreaConflict || (!passOpenSpace && stated.minOpenSpacePct !== null && measuredCoverage && !imperviousExceedsParcel && !openSpaceOutsideParcel && !dedicatedOpenSpaceSqFt)),
    parking: parkingWithinParcel && (building.floorsWithinParcel || (!passParking && stated.parkingRatioPer1000Sf !== null && building.measuredSlabsWithinParcel)),
    accessible: parkingWithinParcel,
    loading: parcelMeasured && (coverageWithinParcel || (!passLoading && declared("requiredLoadingSpaces") !== null && measuredCoverage)),
  };
  // Name every other damaged slab too: a roof, an upper pad, one with too few corners. This comes after the figures, so it changes none.
  for (const slab of elementsOfKind(model.elements, "slab")) {
    if (!isLiveElement(slab) || isWholeOutline(slab.outline) || unmeasured.has(slab.id) || isSiteSlab(model.elements, slab) || inMassingStudy(model.elements, slab)) continue;
    unmeasured.set(slab.id, { id: slab.id, name: slab.id, kind: "slab" });
  }

  const overallPass = unmeasured.size === 0 && allLimitsSet && Object.values(scope).every(Boolean)
    && passFar && passImpervious && passOpenSpace && passParking && passAda && passLoading && passSetbacks && passEasements;

  // The room fallback retains only one outline, so it cannot prove a site-wide check.
  const hasFootprints = building.groundFootprints.length > 0 &&
    building.groundFootprints.every((fp) => model.elements[fp.elementId]?.kind === "slab");
  return {
    controlBasis: {
      ...stated,
      parcelCount: parcelZones.length,
      hasParcelArea: parcelAreaSqFt > 0,
      floorsWithinParcel: building.floorsWithinParcel,
      ...(floorAreaIsPartial({ unmeasured: [...unmeasured.values()] }) ? { incompleteFloorArea: true } : {}),
      coverageWithinParcel,
      parkingWithinParcel,
      // Check the sums before rounding or clamping. Where open space is inferred
      // by subtraction, an oversized impervious area invalidates that read too.
      imperviousExceedsParcel,
      openSpaceAreaConflict,
      setbacksChecked: building.footprintWithinParcel && hasFootprints && checkedEnvelopes > 0 && checkedEnvelopes === setbackZones.length,
      easementsChecked: building.footprintWithinParcel && hasFootprints && easements.length > 0 && easements.every((e) => e.areaSqFt > 0 && e.easementType !== "temporary_construction"),
    },
    parcelId: parcel?.id ?? null,
    parcelName: parcel?.name ?? "Site Parcel",
    parcelNumber: strVal(parcel?.values, SITE_LAYOUT_PARAM.parcelNumber) ?? "",
    zoningDistrict: stated.zoningDistrict ?? "",
    deedRef: strVal(parcel?.values, SITE_LAYOUT_PARAM.deedRef) ?? "",
    parcelAreaSqFt: round(parcelAreaSqFt, 1),
    parcelAreaAcres: round(parcelAreaAcres, 4),
    parcelPerimeterFt: round(parcelPerimeterFt, 2),
    metesAndBounds,

    buildingFootprintSqFt: building.buildingFootprintSqFt,
    totalGfaSqFt: building.totalGfaSqFt,
    providedFar: round(providedFar, 3),
    maxFar,
    passFar,

    imperviousBreakdown: {
      buildingSqFt: round(building.buildingFootprintSqFt, 1),
      parkingAndDriveSqFt: round(parkingAndDriveSqFt, 1),
      sidewalkSqFt: round(sidewalkSqFt, 1),
      dumpsterAndPadsSqFt: round(dumpsterPadSqFt, 1),
      totalImperviousSqFt: round(totalImperviousSqFt, 1),
      imperviousPct: round(imperviousPct, 1),
      maxImperviousPct,
      passImpervious,
    },

    openSpace: {
      dedicatedOpenSpaceSqFt: round(dedicatedOpenSpaceSqFt, 1),
      derivedPerviousSqFt: round(derivedPerviousSqFt, 1),
      qualifyingOpenSpaceSqFt: round(qualifyingOpenSpaceSqFt, 1),
      nonOpenSpaceSqFt: round(nonOpenSpaceSqFt, 1),
      openSpacePct: round(openSpacePct, 1),
      minOpenSpacePct,
      passOpenSpace,
    },

    parking: {
      bays,
      providedTotal,
      providedStandard: Math.max(0, providedTotal - providedAda),
      providedAda,
      providedAdaVan,
      providedLoading,
      requiredTotal,
      requiredAda: adaReq.ada,
      requiredAdaVan: adaReq.van,
      ...(requiredTotal > providedTotal ? { adaAtParkingTarget: requiredAdaStalls(requiredTotal) } : {}),
      requiredLoading,
      ratioPer1000Sf,
      passParking,
      passAda,
      passLoading,
    },

    lodAreaSqFt: round(lodAreaSqFt, 1),
    lodAreaAcres: round(lodAreaSqFt / SQFT_PER_ACRE, 4),

    setbacks: {
      frontFt: numVal(parcel?.values, SITE_LAYOUT_PARAM.frontSetbackFt),
      sideFt: numVal(parcel?.values, SITE_LAYOUT_PARAM.sideSetbackFt),
      rearFt: numVal(parcel?.values, SITE_LAYOUT_PARAM.rearSetbackFt),
      encroachments,
      passSetbacks,
    },

    easements,
    passEasements,
    iteTrips,
    limits,
    scope,
    allLimitsSet,
    parcelMeasured,
    ...(unmeasured.size > 0 ? { unmeasured: [...unmeasured.values()] } : {}),
    overallPass,
  };
}

// ── Registered CALC_POINT: civil.site_statistics ─────────────────────────────

export const siteStatisticsInput = z
  .object({
    parcelId: z.string().min(1).max(120).optional().describe("Optional civil.parcel zone id (defaults to first parcel in model)."),
    iteLandUseCode: z.string().min(1).max(16).optional().describe("ITE Trip Generation 11th Ed. land use code (e.g. '710', '820', '110', '150', '932')."),
    dwellingUnits: z.number().finite().positive().optional().describe("Dwelling unit count for residential ITE land use codes (e.g. '220')."),
    maxFar: z.number().finite().positive().optional().describe("Maximum allowed FAR override."),
    maxImperviousPct: z.number().finite().min(0).max(100).optional().describe("Maximum allowed impervious coverage % override."),
    minOpenSpacePct: z.number().finite().min(0).max(100).optional().describe("Minimum required open-space % override."),
    parkingRatioPer1000Sf: z.number().finite().min(0).optional().describe("Required parking stalls per 1,000 SF GFA override."),
    requiredLoadingSpaces: z.number().int().min(0).optional().describe("Minimum off-street loading spaces override."),
  })
  .strict();

export const SITE_STATISTICS_CALC = defineCalc({
  id: "civil.site_statistics",
  version: "1.1.4",
  domain: "civil",
  title: "Live site statistics, zoning compliance, open space, parking/ADA & ITE trip generation",
  summary:
    "Computes parcel area & metes-and-bounds, building footprint/GFA, FAR, impervious coverage breakdown, open-space vs. non-open-space %, parking & 2010 ADA §208.2 compliance, LOD acreage, setback/easement checks, and ITE 11th Ed. weekday/peak trip generation live from model geometry. A slab counts as floor area when a room, a space or a storey of wall stands on it, or walls surround it. A roof deck, or a pad at a door, does not. Preliminary: check it against the local ordinance.",
  codeFamily: null,
  needsModel: true,
  input: siteStatisticsInput,
  example: { iteLandUseCode: "710", parkingRatioPer1000Sf: 3.0 },
  run: (input, ctx) => {
    if (!ctx.model) throw new Error("civil.site_statistics requires an open model");
    const r = evaluateSiteStatistics(ctx.model, {
      ...(input.parcelId !== undefined ? { parcelId: input.parcelId } : {}),
      ...(input.iteLandUseCode !== undefined ? { iteLandUseCode: input.iteLandUseCode } : {}),
      ...(input.dwellingUnits !== undefined ? { dwellingUnits: input.dwellingUnits } : {}),
      ...(input.maxFar !== undefined ? { maxFar: input.maxFar } : {}),
      ...(input.maxImperviousPct !== undefined ? { maxImperviousPct: input.maxImperviousPct } : {}),
      ...(input.minOpenSpacePct !== undefined ? { minOpenSpacePct: input.minOpenSpacePct } : {}),
      ...(input.parkingRatioPer1000Sf !== undefined ? { parkingRatioPer1000Sf: input.parkingRatioPer1000Sf } : {}),
      ...(input.requiredLoadingSpaces !== undefined ? { requiredLoadingSpaces: input.requiredLoadingSpaces } : {}),
    });

    const issues: CalcIssue[] = [];
    if (!r.parcelMeasured) {
      const why = r.parcelId ? `Parcel "${r.parcelName}" has no area`
        : input.parcelId !== undefined ? "The requested parcel was not found" : "No civil.parcel zone found in model";
      issues.push({ severity: "warning", message: `${why}, so FAR, impervious coverage and open space can't be measured. They read 0 and aren't checked, and the site can't pass.`, cite: [CITE_ZONING] });
    }
    const { scope } = r;
    if (r.parcelMeasured && !Object.values(scope).every(Boolean)) {
      issues.push({ severity: "warning", message: "The model totals cannot be verified for this parcel. Check the boundary, building floors, parking and site areas before comparing zoning limits.", cite: [CITE_ZONING] });
    }
    if (r.unmeasured) {
      const named = r.unmeasured.slice(0, 5).map((o) => `${o.kind} "${o.name}"${o.name === o.id ? "" : ` (${o.id})`}`).join(", ");
      const more = r.unmeasured.length - 5;
      issues.push({
        severity: "warning",
        message: `The areas may leave out ${named}${more > 0 ? ` and ${more} more` : ""}, because ${r.unmeasured.length === 1 ? "its outline is" : "their outlines are"} damaged. The totals may be short. Redraw ${r.unmeasured.length === 1 ? "this outline" : "these outlines"} and run this again.`,
        cite: [CITE_ZONING],
      });
    }
    const unset = r.limits.filter((l) => l.source === "built_in");
    if (unset.length > 0) {
      issues.push({
        severity: "warning",
        message: `Zoning limits not set: ${unset.map(zoningLimitText).join(", ")} ${unset.length === 1 ? "is a built-in value" : "are built-in values"}, not this site's zoning, so results against ${unset.length === 1 ? "it" : "them"} don't show compliance. Set the local ordinance's figures with civil.setZoningRequirements, or pass them to civil.siteStatistics.`,
        cite: [CITE_ZONING],
      });
    }
    // A failure against a built-in value isn't a failure against the site's zoning: say which it is.
    const standIn = (key: ZoningLimitKey) => (unset.some((l) => l.key === key) ? " That limit is a built-in value, not one set for this site." : "");
    if (scope.far && !r.passFar) {
      issues.push({ severity: "error", message: `Provided FAR ${r.providedFar.toFixed(3)} exceeds maximum ${r.maxFar}.${standIn("maxFar")}`, cite: [CITE_ZONING] });
    }
    if (scope.impervious && !r.imperviousBreakdown.passImpervious) {
      issues.push({ severity: "error", message: `Impervious coverage ${r.imperviousBreakdown.imperviousPct}% exceeds maximum ${r.imperviousBreakdown.maxImperviousPct}%.${standIn("maxImperviousPct")}`, cite: [CITE_ZONING] });
    }
    if (scope.openSpace && !r.openSpace.passOpenSpace) {
      issues.push({ severity: "error", message: `Open space ${r.openSpace.openSpacePct}% is below minimum ${r.openSpace.minOpenSpacePct}%.${standIn("minOpenSpacePct")}`, cite: [CITE_ZONING] });
    }
    if (scope.parking && !r.parking.passParking) {
      issues.push({ severity: "error", message: `Provided parking (${r.parking.providedTotal}) is less than required (${r.parking.requiredTotal}).${standIn("parkingRatioPer1000Sf")}`, cite: [CITE_ZONING] });
    }
    if (scope.loading && !r.parking.passLoading) {
      issues.push({ severity: "error", message: `Provided loading spaces (${r.parking.providedLoading}) are fewer than required (${r.parking.requiredLoading}).`, cite: [CITE_ZONING] });
    }
    if (scope.accessible && !r.parking.passAda) {
      issues.push({
        severity: "error",
        message: `Provided ADA parking (${r.parking.providedAda} ADA, ${r.parking.providedAdaVan} van) fails 2010 ADA §208.2 requirement (${r.parking.requiredAda} ADA, ${r.parking.requiredAdaVan} van).`,
        cite: [CITE_ADA_208],
      });
    }
    if (scope.parking && parkingRatioIsSet(r.limits) && r.parking.adaAtParkingTarget) {
      const target = r.parking.adaAtParkingTarget;
      issues.push({ severity: "info", message: `At the zoning target of ${r.parking.requiredTotal} stalls in one facility, plan for ${target.ada} accessible stalls including ${target.van} van-accessible. The current ADA check uses the stalls drawn.`, cite: [CITE_ADA_208] });
    }
    if (!r.setbacks.passSetbacks) {
      issues.push({
        severity: "error",
        message: `${r.setbacks.encroachments.length} building footprint(s) encroach beyond drawn setback envelope.`,
        cite: [CITE_ZONING],
      });
    }
    if (!r.passEasements) {
      issues.push({ severity: "error", message: "Building footprint overlaps one or more drawn site easements.", cite: [CITE_ZONING] });
    }

    const steps: CalcStep[] = [
      {
        label: "Zoning limits and where they come from",
        detail: r.limits.map((l) => `${zoningLimitText(l)} (${l.source === "option" ? "given to this calculation" : l.source === "parcel" ? "set on the parcel" : "NOT SET, built-in value"})`).join("; ") + ".",
        cite: [CITE_ZONING],
      },
      {
        label: "Parcel & zoning envelope",
        detail: `${r.parcelName} (${r.parcelNumber || "parcel number not set"}, ${r.zoningDistrict ? `Zone ${r.zoningDistrict}` : "zone not set"}): ${r.parcelAreaSqFt.toLocaleString()} ft² (${r.parcelAreaAcres.toFixed(3)} ac), ${r.metesAndBounds.length} metes-and-bounds courses.`,
        cite: [CITE_ZONING],
      },
      {
        label: "Building GFA, FAR & impervious coverage",
        detail: `Footprint ${r.buildingFootprintSqFt.toLocaleString()} ft², GFA ${r.totalGfaSqFt.toLocaleString()} ft², FAR ${r.providedFar.toFixed(3)} (max ${r.maxFar}); impervious ${r.imperviousBreakdown.totalImperviousSqFt.toLocaleString()} ft² (${r.imperviousBreakdown.imperviousPct}%, max ${r.imperviousBreakdown.maxImperviousPct}%).`,
        cite: [CITE_ZONING],
      },
      {
        label: "Open space vs. non-open space",
        detail: `Qualifying open space ${r.openSpace.qualifyingOpenSpaceSqFt.toLocaleString()} ft² (${r.openSpace.openSpacePct}%, min ${r.openSpace.minOpenSpacePct}%); non-open space ${r.openSpace.nonOpenSpaceSqFt.toLocaleString()} ft².`,
        cite: [CITE_ZONING],
      },
      {
        label: "Parking & 2010 ADA §208.2 compliance",
        detail: `Provided ${r.parking.providedTotal} stalls (${r.parking.providedAda} ADA incl. ${r.parking.providedAdaVan} van) vs. ${parkingRatioIsSet(r.limits) ? "zoning target" : "built-in estimate"} ${r.parking.requiredTotal}. For the spaces drawn as one facility, the minimum is ${r.parking.requiredAda} accessible including ${r.parking.requiredAdaVan} van.`,
        cite: [CITE_ADA_208],
      },
      {
        label: "ITE Trip Generation (11th Ed.)",
        detail: `LUC ${r.iteTrips.code} (${r.iteTrips.landUseName}, ${r.iteTrips.basisLabel}): Weekday ADT ${r.iteTrips.weekdayAdt} VTE; AM Peak ${r.iteTrips.amPeakTotal} (${r.iteTrips.amPeakEnter} in / ${r.iteTrips.amPeakExit} out); PM Peak ${r.iteTrips.pmPeakTotal} (${r.iteTrips.pmPeakEnter} in / ${r.iteTrips.pmPeakExit} out).`,
        cite: [CITE_ITE_11],
      },
    ];

    issues.push({
      severity: "info",
      message: "Preliminary: check zoning bulk and coverage, ADA stall geometry and ITE trip generation against the local ordinances.",
      cite: [CITE_ZONING, CITE_ADA_208, CITE_ITE_11],
    });

    const values: CalcValue[] = [
      { key: "parcel_area_ft2", label: "Parcel area", value: r.parcelAreaSqFt, unit: "ft2", cite: [CITE_ZONING] },
      { key: "parcel_area_ac", label: "Parcel acreage", value: r.parcelAreaAcres, unit: "acre", cite: [CITE_ZONING] },
      { key: "building_gfa_ft2", label: "Total building GFA", value: r.totalGfaSqFt, unit: "ft2", cite: [CITE_ZONING] },
      { key: "provided_far", label: "Provided FAR", value: r.providedFar, unit: null, cite: [CITE_ZONING] },
      { key: "impervious_pct", label: "Impervious coverage", value: r.imperviousBreakdown.imperviousPct, unit: "%", cite: [CITE_ZONING] },
      { key: "open_space_pct", label: "Open space ratio", value: r.openSpace.openSpacePct, unit: "%", cite: [CITE_ZONING] },
      { key: "parking_provided", label: "Parking stalls provided", value: r.parking.providedTotal, unit: "ea", cite: [CITE_ZONING] },
      { key: "parking_required", label: "Parking stalls required", value: r.parking.requiredTotal, unit: "ea", cite: [CITE_ZONING] },
      { key: "ada_provided", label: "ADA stalls provided", value: r.parking.providedAda, unit: "ea", cite: [CITE_ADA_208] },
      { key: "ada_required", label: "ADA stalls required", value: r.parking.requiredAda, unit: "ea", cite: [CITE_ADA_208] },
      { key: "lod_area_ac", label: "Land disturbance area (LOD)", value: r.lodAreaAcres, unit: "acre", cite: [CITE_ZONING] },
      { key: "ite_weekday_adt", label: "ITE Weekday ADT (VTE)", value: r.iteTrips.weekdayAdt, unit: "ea", cite: [CITE_ITE_11] },
      { key: "ite_pm_peak", label: "ITE PM Peak Hour (VTE)", value: r.iteTrips.pmPeakTotal, unit: "ea", cite: [CITE_ITE_11] },
      { key: "status", label: "Overall zoning & site status", value: r.overallPass ? "PASS" : "CHECK", unit: null, cite: [CITE_ZONING, CITE_ADA_208] },
    ];

    return { values, steps, issues, detail: r };
  },
});

// ── Registered LINT_RULE_POINT: Zoning, Setbacks, Easements & Parking/ADA ────

const SITE_STATS_CACHE = new WeakMap<ModelState["elements"], SiteStatisticsResult>();

function cachedSiteStats(model: ModelState): SiteStatisticsResult {
  const hit = SITE_STATS_CACHE.get(model.elements);
  if (hit) return hit;
  const computed = evaluateSiteStatistics(model);
  SITE_STATS_CACHE.set(model.elements, computed);
  return computed;
}

const SITE_LINT_READS = ["zone", "slab", "wall", "architecture.roof", "room", "space", "level", "part"] as const;

export const SITE_ZONING_LINT_RULES: readonly RuleDef[] = [
  {
    id: "civil.setback_encroachment",
    version: 1,
    pack: CIVIL_PACK_ID,
    severity: "error",
    title: "Building footprint encroaches beyond drawn zoning setback envelope",
    scope: "element",
    kinds: ["zone"],
    reads: SITE_LINT_READS,
    run(ctx: RuleContext, el: BimElement) {
      if (el.kind !== "zone" || !isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.setback)) return;
      const stats = cachedSiteStats(ctx.model);
      const hits = stats.setbacks.encroachments.filter((e) => e.setbackId === el.id);
      if (hits.length === 0) return;
      const out = zoneOutlineOf(el);
      const c = out ? polygonCentroid(out) : { x: 0, y: 0 };
      ctx.emit({
        rule: "civil.setback_encroachment",
        severity: "error",
        elementIds: [el.id, ...hits.map((h) => h.buildingId)],
        at: { level: ctx.levelNameOf(el), x_ft: round(c.x / MM_PER_FT, 1), y_ft: round(c.y / MM_PER_FT, 1), z_ft: 0 },
        message: `Building footprint (${hits.map((h) => h.buildingName).join(", ")}) encroaches outside setback envelope ${el.name}.`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Shift the building footprint inside the buildable setback envelope or verify zoning variance." },
      });
    },
  },
  {
    id: "civil.easement_building_conflict",
    version: 1,
    pack: CIVIL_PACK_ID,
    severity: "error",
    title: "Building footprint overlaps a drawn site easement",
    scope: "element",
    kinds: ["zone"],
    reads: SITE_LINT_READS,
    run(ctx: RuleContext, el: BimElement) {
      if (el.kind !== "zone" || !isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.easement)) return;
      const stats = cachedSiteStats(ctx.model);
      const ez = stats.easements.find((e) => e.id === el.id);
      if (!ez || ez.buildingConflictIds.length === 0) return;
      const out = zoneOutlineOf(el);
      const c = out ? polygonCentroid(out) : { x: 0, y: 0 };
      ctx.emit({
        rule: "civil.easement_building_conflict",
        severity: "error",
        elementIds: [el.id, ...ez.buildingConflictIds],
        at: { level: ctx.levelNameOf(el), x_ft: round(c.x / MM_PER_FT, 1), y_ft: round(c.y / MM_PER_FT, 1), z_ft: 0 },
        message: `Building footprint overlaps ${ez.easementType.replace(/_/g, " ")} easement "${ez.name}" (${ez.instrumentRef}).`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Relocate the building footprint outside the easement or vacate/relocate the easement by recorded plat." },
      });
    },
  },
  {
    id: "civil.parking_ada_compliance",
    version: 3,
    pack: CIVIL_PACK_ID,
    severity: "warning",
    title: "Site parking or 2010 ADA accessible stall count below zoning/ADA minimum",
    scope: "element",
    kinds: ["zone"],
    reads: SITE_LINT_READS,
    run(ctx: RuleContext, el: BimElement) {
      if (el.kind !== "zone" || !isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.parcel)) return;
      const stats = cachedSiteStats(ctx.model);
      if (stats.parcelId !== el.id) return;
      const reasons: string[] = [];
      if (stats.scope.parking && !stats.parking.passParking && parkingRatioIsSet(stats.limits)) reasons.push(`total ${stats.parking.providedTotal}/${stats.parking.requiredTotal}`);
      if (stats.scope.accessible && !stats.parking.passAda) reasons.push(`ADA ${stats.parking.providedAda}/${stats.parking.requiredAda} (van ${stats.parking.providedAdaVan}/${stats.parking.requiredAdaVan})`);
      if (stats.scope.loading && !stats.parking.passLoading) reasons.push(`loading ${stats.parking.providedLoading}/${stats.parking.requiredLoading}`);
      if (reasons.length === 0) return;
      const out = zoneOutlineOf(el);
      const c = out ? polygonCentroid(out) : { x: 0, y: 0 };
      ctx.emit({
        rule: "civil.parking_ada_compliance",
        severity: "warning",
        elementIds: [el.id],
        at: { level: ctx.levelNameOf(el), x_ft: round(c.x / MM_PER_FT, 1), y_ft: round(c.y / MM_PER_FT, 1), z_ft: 0 },
        message: `Parking/ADA deficit on ${stats.parcelName}: ${reasons.join("; ")}.`.slice(0, 160),
        fix: { tool: "bim_run_script", hint: "Add parking stalls or designate ADA/van-accessible stalls per 2010 ADA Standards §208.2 Table 208.2." },
      });
    },
  },
];
