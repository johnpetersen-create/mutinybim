import {
  elementsAabb,
  elementsOfKind,
  explicitGroupMemberIds,
  isLiveElement,
  measuredPlanRings,
  organizationOf,
  outlineAreaMm2,
  planAreaCoverage,
  planUnionAreaMm2,
  pointInOutline,
  slabTopRange,
  type BimElement,
  type Slab,
  type Vec2,
  type Zone,
} from "@permitzip/bim-kernel";
import { BASIS_NOT_RECORDED, type BasisRollup, type ValueBasis } from "@permitzip/bim-kernel/basis";
import { measureIn } from "@permitzip/bim-units";
import type { ModelState, PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { buildingSlabs, isWholeOutline } from "./building-floors";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";
import { formatter } from "./site-yield";
import { isZoneOfCivilClass, polygonsOverlap, zoneOutlineOf } from "./site-zoning";
import {
  evaluateUncheckedZoningEnvelope,
  zoningEnvelopeInputSchema,
  ZONING_TOL_MM,
  type ZoningControlSummary,
  type ZoningEnvelopeResult,
  type ZoningLotAreaInfo,
} from "./zoning-envelope";

/**
 * Massing check against the derived zoning envelope (#2148, slice 2):
 * checks the building's real modeled footprints, floor areas, and building
 * height (or a specific massing option group) directly against the **derived**
 * buildable footprint and 3D height cap — not only a hand-drawn setback zone.
 *
 * Every control row carries `{ control, label, value, limit, source, verified,
 * result, detail }` where `result` is strictly:
 *   - `"pass"` only when the control is supplied, verified (`verified: true`),
 *     readable, and satisfied;
 *   - `"fail"` when a verified control is breached;
 *   - `"not_checked"` when a control is unverified, or geometry is unreadable/blocked;
 *   - `"not_set"` when the control is not supplied (never a silent default).
 *
 * Writes nothing.
 */

export const CHECK_ZONING_READ_ID = "civil.check_zoning";
const ROOF_USE_PREFIX = "struct.roof";
const MASSING_USE_KEY = "struct.occupancy";

const id = z.string().trim().min(1).max(200);

export const zoningCheckInputSchema = zoningEnvelopeInputSchema.extend({
  /** Optional massing option group id to check instead of the parcel's whole modeled building(s). */
  groupId: id.optional(),
});

export type ZoningCheckInput = z.input<typeof zoningCheckInputSchema>;
export type UncheckedZoningCheckInput = { readonly [K in keyof ZoningCheckInput]: unknown };

export type ZoningCheckResultCode = "pass" | "fail" | "not_checked" | "not_set";

export interface ZoningCheckControlRow {
  readonly control: "setbacks" | "height" | "coverage" | "far";
  readonly label: string;
  readonly value: string;
  readonly limit: string;
  readonly source: string | null;
  readonly verified: boolean;
  readonly result: ZoningCheckResultCode;
  readonly detail: string;
  /** Shared `ValueBasis` recorded for this control, null when not recorded. */
  readonly valueBasis: ValueBasis | null;
  readonly valueBasisWords: string;
}

export interface ZoningEncroachment {
  readonly elementId: string;
  readonly areaMm2: number;
  /** Vertices of this floor outline that fall outside the derived buildable footprint. */
  readonly vertices: readonly { readonly at: Vec2; readonly overMm: number | null }[];
  /** Polygon regions of this floor outside the derived buildable footprint. */
  readonly regions: readonly { readonly outline: readonly Vec2[]; readonly areaMm2: number }[];
}

export interface ZoningCheckBuildingSummary {
  readonly floorIds: readonly string[];
  readonly roofIds: readonly string[];
  readonly highestElementId: string | null;
  readonly unreadable: readonly { readonly id: string; readonly reason: string }[];
  readonly footprintMm2: number | null;
  readonly grossFloorAreaMm2: number | null;
  readonly baseElevationMm: number | null;
  readonly topElevationMm: number | null;
  readonly heightMm: number | null;
  readonly heightBasis: string | null;
  readonly coveragePct: number | null;
  readonly far: number | null;
}

export interface ZoningCheckResult {
  readonly schema: "civil-zoning-check/1";
  readonly parcelId: string;
  readonly parcelName: string | null;
  readonly groupId: string | null;
  readonly display: "imperial" | "metric";
  /** pass: all 4 controls verified and satisfied with readable geometry. fail: at least one verified control breached. not_checked: no verified breach, but at least one control is not_set/not_checked or geometry unreadable. blocked: parcel/group missing or envelope blocked. */
  readonly overall: "pass" | "fail" | "not_checked" | "blocked";
  readonly envelope: ZoningEnvelopeResult;
  readonly lotArea: ZoningLotAreaInfo;
  readonly building: ZoningCheckBuildingSummary;
  readonly controls: readonly ZoningCheckControlRow[];
  /** Shared `ValueBasis` rollup across all resolved zoning controls used in this check. */
  readonly basisSummary: BasisRollup;
  readonly encroachments: readonly ZoningEncroachment[];
  readonly reasons: readonly string[];
}

/** Exact fits stay inside: allow only roundoff from adding areas or heights. */
const exceeds = (value: number, limit: number) => value - limit > 4 * Number.EPSILON * Math.max(Math.abs(value), Math.abs(limit), 1);

function inMassingStudy(elements: ModelState["elements"], el: BimElement): boolean {
  const vals = "values" in el && el.values && typeof el.values === "object" ? (el.values as Readonly<Record<string, unknown>>) : undefined;
  const studyId = vals?.[SITE_LAYOUT_PARAM.massingStudy];
  if (typeof studyId !== "string" || !studyId) return false;
  const lot = elements[studyId];
  return lot?.kind === "zone" && isZoneOfCivilClass(lot, SITE_LAYOUT_CLASS.parcel)
    && lot.values?.[SITE_LAYOUT_PARAM.massingStudy] === lot.id;
}

function isRoofSlab(slab: Slab): boolean {
  if ("role" in slab && slab.role === "roof") return true;
  if (typeof slab.classId === "string" && slab.classId.startsWith(ROOF_USE_PREFIX)) return true;
  const occ = slab.values?.[MASSING_USE_KEY];
  return typeof occ === "string" && occ.startsWith(ROOF_USE_PREFIX);
}

interface MeasuredFloor {
  readonly slab: Slab;
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly areaMm2: number;
  readonly topMm: number | null;
}

/** Signed outward distance from a vertex to a convex polygon boundary (mm > 0 when outside). */
function convexOverDistanceMm(pt: Vec2, poly: readonly Vec2[]): number {
  const n = poly.length;
  let worst = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % n] as Vec2;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) continue;
    // poly is counter-clockwise: interior normal points left (-dy, dx)/len.
    // Outward distance = -((p - a) · n).
    const signedIn = ((pt.x - a.x) * (-(b.y - a.y)) + (pt.y - a.y) * (b.x - a.x)) / len;
    if (signedIn < 0 && -signedIn > worst) worst = -signedIn;
  }
  return worst;
}

function parcelBaseElevMm(model: ModelState, parcel: Zone, explicitBaseMm: number | undefined): number {
  if (explicitBaseMm !== undefined) return explicitBaseMm;
  const levelId = parcel.bounds && "levelId" in parcel.bounds ? parcel.bounds.levelId : undefined;
  const level = levelId ? model.elements[levelId] : undefined;
  return level?.kind === "level" && isLiveElement(level) && Number.isFinite(level.elevationMm) ? level.elevationMm : 0;
}

function blockedCheck(
  envelope: ZoningEnvelopeResult,
  groupId: string | null,
  extraReasons: readonly string[],
): ZoningCheckResult {
  return {
    schema: "civil-zoning-check/1",
    parcelId: envelope.parcelId,
    parcelName: envelope.parcelName,
    groupId,
    display: envelope.display,
    overall: "blocked",
    envelope,
    lotArea: envelope.lotArea,
    building: {
      floorIds: [], roofIds: [], highestElementId: null, unreadable: [],
      footprintMm2: null, grossFloorAreaMm2: null, baseElevationMm: null, topElevationMm: null,
      heightMm: null, heightBasis: null, coveragePct: null, far: null,
    },
    controls: [],
    basisSummary: envelope.basisSummary,
    encroachments: [],
    reasons: [...envelope.reasons, ...extraReasons],
  };
}

/** Checks the modeled building(s) or a massing option group against the derived zoning envelope. Pure: writes nothing. */
export function evaluateZoningCheck(model: ModelState, input: ZoningCheckInput, scope?: PackReadScope): ZoningCheckResult | { readonly refused: string } {
  return evaluateUncheckedZoningCheck(model, input, scope);
}

/** `evaluateZoningCheck` for unchecked input from a script or live sheet block. Refuses invalid fields by name. */
export function evaluateUncheckedZoningCheck(model: ModelState, input: unknown, scope?: PackReadScope): ZoningCheckResult | { readonly refused: string } {
  const parsed = zoningCheckInputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { refused: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "Supply a parcel id, display system, edge roles and controls." };
  }
  const request = parsed.data;
  const { groupId, ...envInput } = request;
  const envelope = evaluateUncheckedZoningEnvelope(model, envInput, scope);
  if ("refused" in envelope) return envelope;
  if (envelope.state === "blocked") return blockedCheck(envelope, groupId ?? null, []);

  const parcel = model.elements[request.parcelId] as Zone;
  const parcelOutline = zoneOutlineOf(parcel);
  if (!parcelOutline) return blockedCheck(envelope, groupId ?? null, [`Parcel "${request.parcelId}" has no outline.`]);
  const fmt = formatter(request.display);
  const reasons: string[] = [...envelope.reasons];

  if (scope && !scope.holdsAll("slab")) {
    return blockedCheck(envelope, groupId ?? null, [
      `The script's reads do not hold every slab, so building footprints and floor areas can't be checked. Add "slab" to reads.kinds.`,
    ]);
  }

  // 1. Collect building floors, roofs, and height contributors.
  const floors: MeasuredFloor[] = [];
  const roofIds: string[] = [];
  const unreadable: { id: string; reason: string }[] = [];
  let maxTopZ = -Infinity;
  let highestElementId: string | null = null;
  const recordTop = (elId: string, zMm: number) => {
    if (Number.isFinite(zMm) && zMm > maxTopZ) {
      maxTopZ = zMm;
      highestElementId = elId;
    }
  };

  if (groupId !== undefined) {
    const org = organizationOf(model);
    if (!org.groupById.get(groupId)) {
      return blockedCheck(envelope, groupId, [`No group "${groupId}" in the script's reads. Add "organization" to reads.kinds, or create the group first.`]);
    }
    for (const memberId of explicitGroupMemberIds(model.elements, groupId)) {
      const el = model.elements[memberId];
      if (!isLiveElement(el) || el.kind !== "slab") continue;
      const levelId = el.placement?.kind === "area" ? el.placement.levelId : undefined;
      const level = levelId ? model.elements[levelId] : undefined;
      if (level?.kind !== "level") {
        unreadable.push({ id: el.id, reason: levelId ? `its level "${levelId}" isn't in the script's reads` : "it has no area placement on a level" });
        continue;
      }
      const range = slabTopRange(el);
      const topMm = level.elevationMm + range.highMm;
      recordTop(el.id, topMm);
      if (isRoofSlab(el)) {
        roofIds.push(el.id);
        continue;
      }
      const rings = measuredPlanRings(el);
      if (!rings) {
        unreadable.push({ id: el.id, reason: "its outline or holes can't be measured" });
        continue;
      }
      floors.push({ slab: el, outline: rings.outline, holes: rings.holes, areaMm2: rings.netAreaMm2, topMm });
    }
  } else {
    // Real modeled building(s) on the parcel (excluding massing study alternatives and roof decks).
    const { floors: bldgFloors } = buildingSlabs(model);
    const floorIdSet = new Set<string>();
    for (const slab of bldgFloors) {
      if (inMassingStudy(model.elements, slab) || isRoofSlab(slab)) continue;
      floorIdSet.add(slab.id);
      if (!isWholeOutline(slab.outline)) {
        unreadable.push({ id: slab.id, reason: "its outline has missing coordinates" });
        continue;
      }
      if (!polygonsOverlap(slab.outline, parcelOutline)) continue;
      const rings = measuredPlanRings(slab);
      const aabb = elementsAabb(model, [slab.id]);
      const topMm = aabb ? aabb.max.z : null;
      if (topMm !== null) recordTop(slab.id, topMm);
      const areaMm2 = rings ? rings.netAreaMm2 : outlineAreaMm2(slab.outline);
      if (areaMm2 <= 100) continue;
      floors.push({
        slab,
        outline: rings ? rings.outline : slab.outline,
        holes: rings ? rings.holes : [],
        areaMm2,
        topMm,
      });
    }

    // Also include roof slabs, architecture.roof elements, and building walls on the parcel for true building height.
    for (const slab of elementsOfKind(model.elements, "slab")) {
      if (!isLiveElement(slab) || floorIdSet.has(slab.id) || inMassingStudy(model.elements, slab)) continue;
      if (!isRoofSlab(slab) || !isWholeOutline(slab.outline)) continue;
      if (!polygonsOverlap(slab.outline, parcelOutline)) continue;
      roofIds.push(slab.id);
      const aabb = elementsAabb(model, [slab.id]);
      if (aabb) recordTop(slab.id, aabb.max.z);
    }

    for (const el of Object.values(model.elements)) {
      if (!isLiveElement(el) || inMassingStudy(model.elements, el)) continue;
      if (el.kind === "architecture.roof") {
        const aabb = elementsAabb(model, [el.id]);
        if (!aabb) continue;
        const center = { x: (aabb.min.x + aabb.max.x) / 2, y: (aabb.min.y + aabb.max.y) / 2 };
        if (!pointInOutline(center, parcelOutline)) continue;
        roofIds.push(el.id);
        recordTop(el.id, aabb.max.z);
      } else if (el.kind === "wall" && el.partition?.discipline !== "civil") {
        const mid = { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2 };
        if (!pointInOutline(mid, parcelOutline)) continue;
        const aabb = elementsAabb(model, [el.id]);
        if (aabb) recordTop(el.id, aabb.max.z);
      }
    }
  }

  for (const u of unreadable) {
    reasons.push(`Slab ${u.id} can't be read: ${u.reason}. Its area and height are not counted.`);
  }
  const allReadable = unreadable.length === 0;

  const grossFloorAreaMm2 = floors.length > 0 ? floors.reduce((sum, f) => sum + f.areaMm2, 0) : 0;
  const union = floors.length > 0 ? planUnionAreaMm2(floors) : 0;
  const footprintMm2 = typeof union === "number" ? union : null;
  if (typeof union === "string") reasons.push(`The building footprint can't be measured: ${union}`);

  const baseElevationMm = envelope.envelope3d?.baseElevationMm ?? parcelBaseElevMm(model, parcel, request.baseElevationMm);
  const topElevationMm = Number.isFinite(maxTopZ) ? maxTopZ : null;
  const heightMm = topElevationMm !== null ? Math.max(0, topElevationMm - baseElevationMm) : null;

  const usedLotAreaMm2 = envelope.lotArea.usedMm2;
  const coveragePct = footprintMm2 !== null && usedLotAreaMm2 && usedLotAreaMm2 > 0 ? (footprintMm2 / usedLotAreaMm2) * 100 : null;
  const providedFar = usedLotAreaMm2 && usedLotAreaMm2 > 0 ? grossFloorAreaMm2 / usedLotAreaMm2 : null;

  const notSetControl = (control: ZoningControlSummary["control"], label: string): ZoningControlSummary => ({
    control, label, limit: "not set", numericLimit: null, basis: null, source: null, verified: false, status: "not_set",
    valueBasis: null, valueBasisWords: BASIS_NOT_RECORDED,
  });
  const controlOf = (key: ZoningControlSummary["control"], label: string) =>
    envelope.controls.find((c) => c.control === key) ?? notSetControl(key, label);
  const setbackCtrl = controlOf("setbacks", "Setbacks");
  const heightCtrl = controlOf("height", "Height cap");
  const coverageCtrl = controlOf("coverage", "Lot coverage");
  const farCtrl = controlOf("far", "FAR");

  const heightBasis = heightCtrl.basis;

  const controls: ZoningCheckControlRow[] = [];
  const encroachments: ZoningEncroachment[] = [];

  // 2a. Setbacks check against DERIVED buildable footprint (not hand-drawn setback zone!).
  if (setbackCtrl.status === "not_set" || envelope.footprint === null) {
    controls.push({
      control: "setbacks",
      label: "Setbacks (derived envelope)",
      value: floors.length === 0 ? "no building floors" : `${floors.length} floor slab${floors.length === 1 ? "" : "s"}`,
      limit: setbackCtrl.limit,
      source: setbackCtrl.source,
      verified: false,
      result: setbackCtrl.status === "not_set" ? "not_set" : "not_checked",
      detail: "Derived buildable footprint is unavailable because edge roles or setbacks are missing.",
      valueBasis: setbackCtrl.valueBasis,
      valueBasisWords: setbackCtrl.valueBasisWords,
    });
  } else {
    let totalOutsideMm2 = 0;
    let totalOutsideVertices = 0;
    let setbackGeometryOpen = !allReadable;
    const derived = envelope.footprint;
    const isConvexDerived = envelope.geometry === "exact";

    for (const f of floors) {
      if (derived.length < 3) {
        totalOutsideMm2 += f.areaMm2;
        const vertices = f.outline.map((at) => ({ at, overMm: null }));
        totalOutsideVertices += vertices.length;
        encroachments.push({ elementId: f.slab.id, areaMm2: f.areaMm2, vertices, regions: [{ outline: f.outline, areaMm2: f.areaMm2 }] });
        continue;
      }
      const cover = planAreaCoverage(f, [], [{ outline: derived }]);
      if (typeof cover === "string") {
        setbackGeometryOpen = true;
        reasons.push(`Slab ${f.slab.id} can't be compared with the derived buildable footprint: ${cover}`);
        continue;
      }
      const uncoveredMm2 = measureIn(cover.uncoveredArea, "mm2");
      const outVerts: { at: Vec2; overMm: number | null }[] = [];
      for (const pt of f.outline) {
        if (!pointInOutline(pt, derived)) {
          const overMm = isConvexDerived ? convexOverDistanceMm(pt, derived) : null;
          if (overMm === null || overMm > ZONING_TOL_MM) outVerts.push({ at: pt, overMm });
        }
      }
      if (uncoveredMm2 > ZONING_TOL_MM * ZONING_TOL_MM || outVerts.length > 0) {
        totalOutsideMm2 += uncoveredMm2;
        totalOutsideVertices += outVerts.length;
        encroachments.push({
          elementId: f.slab.id,
          areaMm2: uncoveredMm2,
          vertices: outVerts,
          regions: cover.regions.map((r) => ({
            outline: r.outline.map((p) => ({ x: measureIn(p.x, "mm"), y: measureIn(p.y, "mm") })),
            areaMm2: measureIn(r.area, "mm2"),
          })),
        });
      }
    }

    const hasEncroachment = encroachments.length > 0;
    const approxNote = envelope.approximate ? " (approximate concave envelope)" : "";
    let result: ZoningCheckResultCode;
    let detail: string;
    if (!setbackCtrl.verified) {
      result = "not_checked";
      detail = hasEncroachment
        ? `Unverified setbacks: ${fmt.area(totalOutsideMm2)} (${totalOutsideVertices} ${totalOutsideVertices === 1 ? "vertex" : "vertices"}) outside the derived footprint${approxNote}. Confirm setbacks before relying on this check.`
        : `Unverified setbacks: all modeled floors sit inside the derived footprint${approxNote}, but at least one setback is unverified (never marked pass).`;
    } else if (setbackGeometryOpen) {
      result = hasEncroachment ? "fail" : "not_checked";
      detail = hasEncroachment
        ? `${fmt.area(totalOutsideMm2)} of floor area (${totalOutsideVertices} ${totalOutsideVertices === 1 ? "vertex" : "vertices"}) encroaches past the derived buildable footprint${approxNote}.`
        : "Some slabs could not be read, so setback compliance is not proven.";
    } else if (hasEncroachment) {
      result = "fail";
      detail = `${fmt.area(totalOutsideMm2)} of floor area (${totalOutsideVertices} ${totalOutsideVertices === 1 ? "vertex" : "vertices"}) encroaches past the derived buildable footprint${approxNote}.`;
    } else {
      result = "pass";
      detail = floors.length === 0
        ? `No building floor slabs modeled inside the parcel${approxNote}.`
        : `All ${floors.length} building floor slab${floors.length === 1 ? "" : "s"} fit inside the derived buildable footprint${approxNote}.`;
    }
    controls.push({
      control: "setbacks",
      label: "Setbacks (derived envelope)",
      value: hasEncroachment ? `${fmt.area(totalOutsideMm2)} outside` : floors.length === 0 ? "no building floors" : "all floors inside",
      limit: `${setbackCtrl.limit} (${fmt.area(envelope.footprintAreaMm2 ?? 0)} buildable)`,
      source: setbackCtrl.source,
      verified: setbackCtrl.verified,
      result,
      detail,
      valueBasis: setbackCtrl.valueBasis,
      valueBasisWords: setbackCtrl.valueBasisWords,
    });
  }

  // 2b. Height check against heightCap (with explicit height datum/basis).
  if (heightCtrl.status === "not_set") {
    controls.push({
      control: "height",
      label: "Building height",
      value: heightMm === null ? "—" : fmt.length(heightMm),
      limit: "not set",
      source: null,
      verified: false,
      result: "not_set",
      detail: "Height cap is not set. Nothing is assumed in its place.",
      valueBasis: heightCtrl.valueBasis,
      valueBasisWords: heightCtrl.valueBasisWords,
    });
  } else if (heightCtrl.status === "none") {
    controls.push({
      control: "height",
      label: "Building height",
      value: heightMm === null ? "—" : fmt.length(heightMm),
      limit: "none applies",
      source: heightCtrl.source,
      verified: heightCtrl.verified,
      result: heightCtrl.verified ? "pass" : "not_checked",
      detail: heightCtrl.verified ? "Verified: no height cap applies." : "Unverified: stated as no height cap, but not verified.",
      valueBasis: heightCtrl.valueBasis,
      valueBasisWords: heightCtrl.valueBasisWords,
    });
  } else if (heightCtrl.numericLimit !== null) {
    const capMm = heightCtrl.numericLimit;
    const basisText = heightCtrl.basis ? `above ${heightCtrl.basis}` : "above base elevation";
    const isOver = heightMm !== null && exceeds(heightMm, capMm);
    let result: ZoningCheckResultCode;
    let detail: string;
    if (!heightCtrl.verified) {
      result = "not_checked";
      detail = isOver && heightMm !== null
        ? `Unverified height cap: building height ${fmt.length(heightMm)} (${basisText}) exceeds the unverified ${fmt.length(capMm)} limit by ${fmt.length(heightMm - capMm)}.`
        : `Unverified height cap: building height ${heightMm === null ? "—" : fmt.length(heightMm)} (${basisText}) vs unverified ${fmt.length(capMm)} limit (never marked pass).`;
    } else if (heightMm === null || !allReadable) {
      result = isOver ? "fail" : "not_checked";
      detail = heightMm === null
        ? `No building geometry found to measure height (${basisText}).`
        : "Some slabs could not be read, so building height compliance is not proven.";
    } else if (isOver) {
      result = "fail";
      detail = `Building height ${fmt.length(heightMm)} (${basisText}) exceeds the ${fmt.length(capMm)} cap by ${fmt.length(heightMm - capMm)}${highestElementId ? ` (highest: ${highestElementId})` : ""}.`;
    } else {
      result = "pass";
      detail = `Building height ${fmt.length(heightMm)} (${basisText}) is within the ${fmt.length(capMm)} cap (${fmt.length(capMm - heightMm)} margin).`;
    }
    controls.push({
      control: "height",
      label: "Building height",
      value: heightMm === null ? "—" : `${fmt.length(heightMm)} (${basisText})`,
      limit: heightCtrl.limit,
      source: heightCtrl.source,
      verified: heightCtrl.verified,
      result,
      detail,
      valueBasis: heightCtrl.valueBasis,
      valueBasisWords: heightCtrl.valueBasisWords,
    });
  }

  // 2c. Lot coverage check vs maxLotCoverage (explicitly stating drawn vs recorded lot area basis).
  const areaBasisLabel = envelope.lotArea.basis === "recorded" ? "recorded lot area" : "drawn lot area";
  if (coverageCtrl.status === "not_set") {
    controls.push({
      control: "coverage",
      label: "Lot coverage",
      value: coveragePct === null || footprintMm2 === null ? "—" : `${fmt.ratio(coveragePct)}% (${fmt.area(footprintMm2)} of ${areaBasisLabel})`,
      limit: "not set",
      source: null,
      verified: false,
      result: "not_set",
      detail: `Lot coverage limit is not set. ${envelope.lotArea.basisNote}`,
      valueBasis: coverageCtrl.valueBasis,
      valueBasisWords: coverageCtrl.valueBasisWords,
    });
  } else if (coverageCtrl.status === "none") {
    controls.push({
      control: "coverage",
      label: "Lot coverage",
      value: coveragePct === null || footprintMm2 === null ? "—" : `${fmt.ratio(coveragePct)}% (${fmt.area(footprintMm2)} of ${areaBasisLabel})`,
      limit: "none applies",
      source: coverageCtrl.source,
      verified: coverageCtrl.verified,
      result: coverageCtrl.verified ? "pass" : "not_checked",
      detail: coverageCtrl.verified ? `Verified: no lot coverage limit applies. ${envelope.lotArea.basisNote}` : "Unverified: stated as no lot coverage limit, but not verified.",
      valueBasis: coverageCtrl.valueBasis,
      valueBasisWords: coverageCtrl.valueBasisWords,
    });
  } else if (coverageCtrl.numericLimit !== null) {
    const capPct = coverageCtrl.numericLimit;
    const capMm2 = usedLotAreaMm2 ? (capPct / 100) * usedLotAreaMm2 : null;
    const isOver = coveragePct !== null && exceeds(coveragePct, capPct);
    let result: ZoningCheckResultCode;
    let detail: string;
    if (!coverageCtrl.verified) {
      result = "not_checked";
      detail = isOver && coveragePct !== null
        ? `Unverified lot coverage limit: ${fmt.ratio(coveragePct)}% exceeds unverified ${fmt.ratio(capPct)}% limit by ${fmt.ratio(coveragePct - capPct)}%. ${envelope.lotArea.basisNote}`
        : `Unverified lot coverage limit: ${coveragePct === null ? "—" : `${fmt.ratio(coveragePct)}%`} vs unverified ${fmt.ratio(capPct)}% limit (never marked pass). ${envelope.lotArea.basisNote}`;
    } else if (coveragePct === null || !allReadable) {
      result = isOver ? "fail" : "not_checked";
      detail = "Building footprint could not be fully measured.";
    } else if (isOver && footprintMm2 !== null && capMm2 !== null) {
      result = "fail";
      detail = `Lot coverage ${fmt.ratio(coveragePct)}% (${fmt.area(footprintMm2)}) exceeds ${fmt.ratio(capPct)}% cap (${fmt.area(capMm2)}) by ${fmt.area(footprintMm2 - capMm2)}. ${envelope.lotArea.basisNote}`;
    } else {
      result = "pass";
      detail = `Lot coverage ${fmt.ratio(coveragePct)}% (${fmt.area(footprintMm2 ?? 0)}) is within the ${fmt.ratio(capPct)}% cap (${capMm2 !== null ? fmt.area(capMm2) : "—"}). ${envelope.lotArea.basisNote}`;
    }
    controls.push({
      control: "coverage",
      label: "Lot coverage",
      value: coveragePct === null || footprintMm2 === null ? "—" : `${fmt.ratio(coveragePct)}% (${fmt.area(footprintMm2)})`,
      limit: capMm2 !== null ? `${fmt.ratio(capPct)}% = ${fmt.area(capMm2)} (${envelope.lotArea.basis})` : `${fmt.ratio(capPct)}%`,
      source: coverageCtrl.source,
      verified: coverageCtrl.verified,
      result,
      detail,
      valueBasis: coverageCtrl.valueBasis,
      valueBasisWords: coverageCtrl.valueBasisWords,
    });
  }

  // 2d. FAR check vs maxFar (explicitly stating drawn vs recorded lot area basis).
  if (farCtrl.status === "not_set") {
    controls.push({
      control: "far",
      label: "FAR",
      value: providedFar === null ? "—" : `${fmt.ratio(providedFar)} (${fmt.area(grossFloorAreaMm2)} of ${areaBasisLabel})`,
      limit: "not set",
      source: null,
      verified: false,
      result: "not_set",
      detail: `FAR limit is not set. ${envelope.lotArea.basisNote}`,
      valueBasis: farCtrl.valueBasis,
      valueBasisWords: farCtrl.valueBasisWords,
    });
  } else if (farCtrl.status === "none") {
    controls.push({
      control: "far",
      label: "FAR",
      value: providedFar === null ? "—" : `${fmt.ratio(providedFar)} (${fmt.area(grossFloorAreaMm2)})`,
      limit: "none applies",
      source: farCtrl.source,
      verified: farCtrl.verified,
      result: farCtrl.verified ? "pass" : "not_checked",
      detail: farCtrl.verified ? `Verified: no FAR limit applies. ${envelope.lotArea.basisNote}` : "Unverified: stated as no FAR limit, but not verified.",
      valueBasis: farCtrl.valueBasis,
      valueBasisWords: farCtrl.valueBasisWords,
    });
  } else if (farCtrl.numericLimit !== null) {
    const capFar = farCtrl.numericLimit;
    const capMm2 = usedLotAreaMm2 ? capFar * usedLotAreaMm2 : null;
    const isOver = providedFar !== null && exceeds(providedFar, capFar);
    let result: ZoningCheckResultCode;
    let detail: string;
    if (!farCtrl.verified) {
      result = "not_checked";
      detail = isOver && providedFar !== null
        ? `Unverified FAR limit: ${fmt.ratio(providedFar)} exceeds unverified ${fmt.ratio(capFar)} limit. ${envelope.lotArea.basisNote}`
        : `Unverified FAR limit: ${providedFar === null ? "—" : fmt.ratio(providedFar)} vs unverified ${fmt.ratio(capFar)} limit (never marked pass). ${envelope.lotArea.basisNote}`;
    } else if (providedFar === null || !allReadable) {
      result = isOver ? "fail" : "not_checked";
      detail = "Gross floor area could not be fully measured.";
    } else if (isOver && capMm2 !== null) {
      result = "fail";
      detail = `FAR ${fmt.ratio(providedFar)} (${fmt.area(grossFloorAreaMm2)}) exceeds ${fmt.ratio(capFar)} cap (${fmt.area(capMm2)}) by ${fmt.area(grossFloorAreaMm2 - capMm2)}. ${envelope.lotArea.basisNote}`;
    } else {
      result = "pass";
      detail = `FAR ${fmt.ratio(providedFar)} (${fmt.area(grossFloorAreaMm2)}) is within the ${fmt.ratio(capFar)} cap (${capMm2 !== null ? fmt.area(capMm2) : "—"}). ${envelope.lotArea.basisNote}`;
    }
    controls.push({
      control: "far",
      label: "FAR",
      value: providedFar === null ? "—" : `${fmt.ratio(providedFar)} (${fmt.area(grossFloorAreaMm2)})`,
      limit: capMm2 !== null ? `${fmt.ratio(capFar)} = ${fmt.area(capMm2)} (${envelope.lotArea.basis})` : fmt.ratio(capFar),
      source: farCtrl.source,
      verified: farCtrl.verified,
      result,
      detail,
      valueBasis: farCtrl.valueBasis,
      valueBasisWords: farCtrl.valueBasisWords,
    });
  }

  const anyFail = controls.some((c) => c.result === "fail");
  const anyOpen = controls.some((c) => c.result === "not_checked" || c.result === "not_set") || !allReadable;
  const overall: ZoningCheckResult["overall"] = anyFail ? "fail" : anyOpen ? "not_checked" : "pass";

  return {
    schema: "civil-zoning-check/1",
    parcelId: envelope.parcelId,
    parcelName: envelope.parcelName,
    groupId: groupId ?? null,
    display: envelope.display,
    overall,
    envelope,
    lotArea: envelope.lotArea,
    building: {
      floorIds: floors.map((f) => f.slab.id),
      roofIds,
      highestElementId,
      unreadable,
      footprintMm2,
      grossFloorAreaMm2,
      baseElevationMm,
      topElevationMm,
      heightMm,
      heightBasis,
      coveragePct,
      far: providedFar,
    },
    controls,
    basisSummary: envelope.basisSummary,
    encroachments,
    reasons,
  };
}

export const CIVIL_CHECK_ZONING_READ = {
  id: CHECK_ZONING_READ_ID,
  label: "Check a parcel's modeled building or massing option against its derived buildable footprint, height cap, lot coverage, and FAR",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateUncheckedZoningCheck(model, input, scope);
  },
} satisfies PackReadDef;
