import { recordsOfKinds, type PlanGraphicsContext, areaConvexPieces, asElementId, elementsOfKind, isConvexRing, lengthText, nextStoryLevel, pitchText, planHostHoles, planRings, pointInOutline, segmentSpansInOutline, signedPolygonArea, type TrackKindRead, type BimElement, type ElementKindItem, type FacePair, type KindSolidContext, type KindSolidShape, type ParamValue, type PlanGraphic, type SectionGraphic, type StoredAddOnElement, type SurfaceFaceRow, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { creationOnlyValueRefusal } from "./creation-only";
import { slopeMark } from "./roof-slope-mark";
import { SLOPE_ZONE_KEY_PREFIX, isSlopeZoneKey, parseSlopeZones, slopeZoneValues, storedZones, translatedZones, zoneBlocks, zonedRiseAt, zonePlane, type RoofSlopeZone } from "./roof-zones";

/**
 * The Architecture add-on's own kinds: roofs and stairs.
 *
 * - `architecture.roof`: a footprint on a level with a thickness and an
 *   optional single-plane slope; it hosts skylights, hatches and rooftop
 *   units. Voids cut in it (`kernel.host_void`) are plan outlines in model
 *   coordinates; its body is left in blocks round them.
 * - `architecture.stair`: one straight run from its start to its end on a
 *   level, rising to the level above; risers and treads come from the
 *   level-to-level height (or the risers asked for).
 *
 * A roof's slope is one plane rising from its low edge (`roofPlane`), or one
 * plane per slope zone (`roof-zones.ts`) for a roof that falls to drains; its
 * body is drawn pitched and its faces are offered to walls run to its
 * underside (`kernel.surface_face`). Native openings and hosted voids cut the
 * actual plan footprint, including concave edges.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const ROOF_KIND = "architecture.roof";
export const STAIR_KIND = "architecture.stair";

/** Highest riser the stair tool picks when none is asked for, mm (7 in). */
export const MAX_RISER_MM = 178;
const DEFAULT_ROOF_THICKNESS_MM = 250;
const DEFAULT_STAIR_WIDTH_MM = 1100;

/**
 * The tread depth a stair was given, mm. A stair that holds one is drawn exactly at its given sizes: this tread on
 * every flight, and a given landing depth as given. One without it (saved before, or drawn with no size named) keeps
 * the default 280 to 330 mm treads and a landing at least as deep as it is wide. Code minimums are for the stair checks.
 */
export const STAIR_TREAD_KEY = "architecture.tread_depth_mm";
/** Read when a stair is made: the run it is drawn on is its given size, so the tread is worked out from it and kept. */
export const STAIR_TREAD_FROM_RUN_KEY = "architecture.tread_from_run";
/** Default tread of a stair given none, mm (11 in). */
const DEFAULT_TREAD_MM = 280;
/** Deepest tread an L or a U takes from its run by default, mm. */
const MAX_DEFAULT_TREAD_MM = 330;
/** A straight flight only clicked has treads shallower than this stretched to `DEFAULT_TREAD_MM`, mm. */
const STRETCHED_UNDER_MM = 240;
/** Shallowest tread taken, mm: under it the number is a slip (inches typed as mm), not a stair. */
const MIN_GIVEN_TREAD_MM = 100;
/** A drawn run says a tread depth only when it lands here (6 to 24 in). Outside it, the run is just a direction. */
const RUN_TREAD_MM = { min: 150, max: 610 } as const;
/** A move whose run is this close to the saved one keeps the stair's tread, mm. */
const SAME_RUN_MM = 1;
/** Limit display detail per edge even for bad units in imported files. Never alter the stair footprint. */
const railPostCount = (lengthMm: number, min: number) => Math.min(1024, Math.max(min, Math.round(lengthMm / 1100) + 1));

export type RoofForm = "flat" | "shed" | "gable" | "hip";

export interface RoofSlope {
  /** The way the roof rises, degrees counter-clockwise from east (for gable: perpendicular to the ridge). */
  readonly directionDeg: number;
  /** Rise per unit run (0.25 is 3 in 12; 0.5 is 6 in 12). */
  readonly rise: number;
}

export interface RoofRecord {
  readonly id: string;
  readonly kind: typeof ROOF_KIND;
  readonly levelId: string;
  readonly outline: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
  /** The shared roof type (`element_type` for `architecture.roof`) it takes its thickness and assembly values from. */
  readonly typeId?: string;
  readonly thicknessMm: number;
  /** Bottom above the level, mm. */
  readonly baseOffsetMm: number;
  /** Roof form: flat, single-slope shed, two-slope gable, or four-slope hip. */
  readonly form?: RoofForm;
  readonly slope?: RoofSlope;
  /** Slope zones that tile the outline, each with its own plane (`roof-zones.ts`). When present, form and slope are absent. */
  readonly zones?: readonly RoofSlopeZone[];
}

export type StairForm = "straight" | "l_shape" | "u_shape";
export type StairTurn = "left" | "right";

export interface StairRecord {
  readonly id: string;
  readonly kind: typeof STAIR_KIND;
  readonly levelId: string;
  /** The level it rises to. Absent: the next level up. */
  readonly topLevelId?: string;
  /** Intended walking surface at the first flight's lower entry. Independent of rise and run. */
  readonly entrySlabId?: string;
  /** Intended walking surface at the last flight's exit. Independent of rise and run. */
  readonly arrivalSlabId?: string;
  /** Explicit exemption for the lower entry landing check (`true` or a reason string). */
  readonly entryExempt?: true | string;
  /** Explicit exemption for the upper exit landing check (`true` or a reason string). */
  readonly arrivalExempt?: true | string;
  /** Foot of the run and the top nosing line's centre, in plan (for L/U stairs: foot and direction of Flight 1). */
  readonly start: Vec2;
  readonly end: Vec2;
  readonly widthMm: number;
  /** Risers asked for. Absent: the fewest that keep each riser at most `MAX_RISER_MM`. */
  readonly risers?: number;
  /** Risers in Flight 1 for two-flight stairs (L-shape, U-shape, or straight with landing). Absent: equal split (`Math.ceil(risers / 2)`). */
  readonly flight1Risers?: number;
  /** Stair configuration: straight, 90° quarter-turn L-shape with landing, or 180° U-shape switchback (high-rise core). */
  readonly form?: StairForm;
  /** Turn direction at the landing when climbing (`left` = CCW, `right` = CW). Default: `right`. */
  readonly turn?: StairTurn;
  /** Landing depth along the run. Without `treadMm` it is drawn at least as deep as the stair is wide. */
  readonly landingDepthMm?: number;
  /** Tread depth given (`STAIR_TREAD_KEY`). Present: every given size is drawn exactly. */
  readonly treadMm?: number;
  /** Open stairwell gap between parallel switchback flights (U-shape), mm. Default: 150 mm. */
  readonly wellGapMm?: number;
}

declare module "@permitzip/bim-kernel/types" {
  interface AddOnElementTypes {
    "architecture.roof": StoredAddOnElement<RoofRecord>;
    "architecture.stair": StoredAddOnElement<StairRecord>;
  }
}

export interface StairFlightLayout {
  readonly start: Vec2;
  readonly end: Vec2;
  readonly u: Vec2;
  /** Unit normal pointing to the left of travel direction `u`. */
  readonly n: Vec2;
  readonly widthMm: number;
  readonly runMm: number;
  readonly z0: number;
  readonly z1: number;
  readonly risers: number;
  readonly treads: number;
  readonly riserMm: number;
  readonly treadMm: number;
}

/** The walking surface of one tread in the resolved flight. Shared by the solid and import fidelity check. */
export function stairTread(f: StairFlightLayout, index: number): { readonly outline: readonly Vec2[]; readonly zTop: number } {
  const at = (d: number, side: number): Vec2 => ({
    x: f.start.x + f.u.x * d + f.n.x * (f.widthMm / 2) * side,
    y: f.start.y + f.u.y * d + f.n.y * (f.widthMm / 2) * side,
  });
  const a = index * f.treadMm;
  const b = (index + 1) * f.treadMm;
  return { outline: [at(a, 1), at(b, 1), at(b, -1), at(a, -1)], zTop: f.z0 + (index + 1) * f.riserMm };
}

export interface StairLandingLayout {
  readonly outline: readonly Vec2[];
  readonly zTop: number;
  readonly zBot: number;
  /** Perimeter edges of the landing not attached to a flight (for 3D guardrails). */
  readonly openEdges: readonly (readonly [Vec2, Vec2])[];
}

/** Depth parallel to travel, shared by the inspector and the code review. */
export function stairLandingDepth(landing: StairLandingLayout, direction: Vec2): number {
  const along = landing.outline.map(q => q.x * direction.x + q.y * direction.y);
  return Math.max(...along) - Math.min(...along);
}

export interface StairLayout {
  readonly form: StairForm;
  readonly flights: readonly StairFlightLayout[];
  readonly landings: readonly StairLandingLayout[];
  /** Continuous centerline walk path across all flights and landings. */
  readonly walkPath: readonly Vec2[];
}

const STAIR_FORM_SET = new Set<string>(["straight", "l_shape", "u_shape"]);
const STAIR_TURN_SET = new Set<string>(["left", "right"]);
const STAIR_WIDTH_SHADOW_KEYS = new Set<string>(["width", "widthMm", "width_mm", "stair.width", "architecture.width", "architecture.width_mm"]);
const STAIR_FLIGHT1_SHADOW_KEYS = new Set<string>(["flight1Risers", "flight1_risers", "flightRisers", "flight_risers"]);

const isVec = (v: unknown): v is Vec2 => typeof v === "object" && v !== null && typeof (v as { x?: unknown }).x === "number" && typeof (v as { y?: unknown }).y === "number";
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const ROOF_FORM_SET = new Set<string>(["flat", "shed", "gable", "hip"]);

/** A stored record as a roof, or null when it isn't one in this shape (kept as stored). */
export function asRoof(el: BimElement): RoofRecord | null {
  const r: Record<string, unknown> = { ...el };
  if (r.kind !== ROOF_KIND || typeof r.levelId !== "string" || !Array.isArray(r.outline) || num(r.thicknessMm) === null) return null;
  const rings = planRings(el);
  if (!rings) return null;
  const slope = r.slope;
  const okSlope = typeof slope === "object" && slope !== null && num((slope as { directionDeg?: unknown }).directionDeg) !== null && num((slope as { rise?: unknown }).rise) !== null;
  const rawForm = typeof r.form === "string" ? r.form.toLowerCase() : undefined;
  const form = rawForm && ROOF_FORM_SET.has(rawForm) ? (rawForm as RoofForm) : undefined;
  const zones = storedZones(r.zones);
  return { id: el.id, kind: ROOF_KIND, levelId: r.levelId, outline: rings.outline, ...(rings.holes.length ? { holes: rings.holes } : {}), ...(typeof r.typeId === "string" ? { typeId: r.typeId } : {}), thicknessMm: num(r.thicknessMm) ?? 0, baseOffsetMm: num(r.baseOffsetMm) ?? 0, ...(form ? { form } : {}), ...(okSlope ? { slope: slope as RoofSlope } : {}), ...(zones ? { zones } : {}) };
}

/** A stored record as a stair, or null. */
export function asStair(el: BimElement): StairRecord | null {
  const r: Record<string, unknown> = { ...el };
  if (r.kind !== STAIR_KIND || typeof r.levelId !== "string" || !isVec(r.start) || !isVec(r.end) || num(r.widthMm) === null) return null;
  const vals = typeof r.values === "object" && r.values !== null ? (r.values as Record<string, unknown>) : undefined;
  const entrySlabId = vals?.["architecture.entry_slab"];
  const arrivalSlabId = vals?.["architecture.arrival_slab"];
  const rawEntryExempt = vals?.["architecture.entry_slab_exempt"];
  const entryExempt = rawEntryExempt === true ? true : typeof rawEntryExempt === "string" && rawEntryExempt.trim().length > 0 ? rawEntryExempt.trim() : undefined;
  const rawArrivalExempt = vals?.["architecture.arrival_slab_exempt"];
  const arrivalExempt = rawArrivalExempt === true ? true : typeof rawArrivalExempt === "string" && rawArrivalExempt.trim().length > 0 ? rawArrivalExempt.trim() : undefined;
  const risers = num(vals?.["architecture.risers"]) ?? num(r.risers);
  const flight1Risers = num(vals?.["architecture.flight1_risers"]) ?? num(r.flight1Risers);
  const rawForm = typeof vals?.["architecture.stair_form"] === "string" ? String(vals["architecture.stair_form"]).toLowerCase() : typeof r.form === "string" ? r.form.toLowerCase() : undefined;
  const form = rawForm && STAIR_FORM_SET.has(rawForm) ? (rawForm as StairForm) : undefined;
  const rawTurn = typeof vals?.["architecture.stair_turn"] === "string" ? String(vals["architecture.stair_turn"]).toLowerCase() : typeof r.turn === "string" ? r.turn.toLowerCase() : undefined;
  const turn = rawTurn && STAIR_TURN_SET.has(rawTurn) ? (rawTurn as StairTurn) : undefined;
  const landingDepthMm = num(vals?.["architecture.landing_depth_mm"]) ?? num(r.landingDepthMm);
  const wellGapMm = num(vals?.["architecture.well_gap_mm"]) ?? num(r.wellGapMm);
  const treadMm = num(vals?.[STAIR_TREAD_KEY]);
  return {
    id: el.id,
    kind: STAIR_KIND,
    levelId: r.levelId,
    start: r.start,
    end: r.end,
    widthMm: num(r.widthMm) ?? 0,
    ...(typeof r.topLevelId === "string" ? { topLevelId: r.topLevelId } : {}),
    ...(typeof entrySlabId === "string" ? { entrySlabId } : {}),
    ...(typeof arrivalSlabId === "string" ? { arrivalSlabId } : {}),
    ...(entryExempt !== undefined ? { entryExempt } : {}),
    ...(arrivalExempt !== undefined ? { arrivalExempt } : {}),
    ...(risers !== null && risers >= 2 ? { risers: Math.round(risers) } : {}),
    ...(flight1Risers !== null && flight1Risers >= 2 ? { flight1Risers: Math.round(flight1Risers) } : {}),
    ...(form ? { form } : {}),
    ...(turn ? { turn } : {}),
    ...(landingDepthMm !== null && landingDepthMm > 0 ? { landingDepthMm } : {}),
    ...(wellGapMm !== null && wellGapMm >= 0 ? { wellGapMm } : {}),
    ...(treadMm !== null && treadMm > 0 ? { treadMm } : {}),
  };
}

const formOf = (s: StairRecord): StairForm => s.form ?? "straight";
/** One flight with no landing. */
const isSingleFlight = (s: StairRecord): boolean => formOf(s) === "straight" && !(s.landingDepthMm && s.landingDepthMm > 0);

/** A landing depth given that is less than the stair is wide: only a stair with a tread of its own is drawn with one. */
const isShallowLanding = (s: StairRecord): boolean => s.landingDepthMm !== undefined && s.landingDepthMm < s.widthMm;

/** Risers and treads of the two flights: Flight 1 as asked (each flight keeps at least 2 risers), else equal halves. */
function flightSplit(s: StairRecord, risers: number): { readonly r1: number; readonly r2: number; readonly t1: number; readonly t2: number } {
  const defaultR1 = Math.max(2, Math.ceil(risers / 2));
  const r1 = s.flight1Risers !== undefined && risers >= 4 ? Math.min(risers - 2, Math.max(2, Math.round(s.flight1Risers))) : defaultR1;
  const r2 = Math.max(2, risers - r1);
  return { r1, r2, t1: Math.max(1, r1 - 1), t2: Math.max(1, r2 - 1) };
}

/** The placement line spans a straight stair or the first flight of a turning stair.
 * Recompute it after a parameter edit. The stored points still supply its direction. */
function stairRun(s: StairRecord, risers = s.risers): number {
  if (s.treadMm === undefined || risers === undefined) return Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
  if (isSingleFlight(s)) return (risers - 1) * s.treadMm;
  const { t1, t2 } = flightSplit(s, risers);
  return formOf(s) === "straight" ? (t1 + t2) * s.treadMm + landingDepthOf(s) : t1 * s.treadMm;
}

function stairEnd(s: StairRecord, risers = s.risers): Vec2 {
  if (s.treadMm === undefined || risers === undefined) return s.end;
  const dx = s.end.x - s.start.x;
  const dy = s.end.y - s.start.y;
  const drawn = Math.hypot(dx, dy);
  if (drawn === 0) return s.end;
  const k = stairRun(s, risers) / drawn;
  const at = (v: number): number => Math.round(v * 10) / 10;
  return { x: at(s.start.x + dx * k), y: at(s.start.y + dy * k) };
}

/** The landing between two flights: as given on a stair drawn at its given sizes, else at least the stair's width. */
function landingDepthOf(s: StairRecord): number {
  if (s.treadMm !== undefined && s.landingDepthMm) return s.landingDepthMm;
  return Math.max(s.landingDepthMm ?? Math.max(s.widthMm, 1120), s.widthMm);
}

function elevationOf(elements: Elements, levelId: string): number | null {
  const l = elements[levelId];
  return l?.kind === "level" ? l.elevationMm : null;
}

/** The level just above `levelId`, or null when it is the top one. */
function levelAbove(elements: Elements, levelId: string): string | null {
  const z = elevationOf(elements, levelId);
  if (z === null) return null;
  return nextStoryLevel(elementsOfKind(elements, "level"), z)?.id ?? null;
}

/** How a stair climbs: from its level to the one above. Null when it has nowhere to rise to. */
export interface StairGeometry {
  readonly heightMm: number;
  readonly runMm: number;
  readonly risers: number;
  readonly riserMm: number;
  readonly treads: number;
  readonly treadMm: number;
  readonly topLevelId: string;
}

export function stairGeometry(s: StairRecord, elements: Elements): StairGeometry | null {
  const topLevelId = s.topLevelId ?? levelAbove(elements, s.levelId);
  const z0 = elevationOf(elements, s.levelId);
  const z1 = topLevelId ? elevationOf(elements, topLevelId) : null;
  if (!topLevelId || z0 === null || z1 === null || z1 <= z0) return null;
  const heightMm = z1 - z0;
  const risers = s.risers ?? Math.max(2, Math.ceil(heightMm / MAX_RISER_MM));
  const treads = risers - 1;
  const runMm = stairRun(s, risers);
  return { heightMm, runMm, risers, riserMm: heightMm / risers, treads, treadMm: s.treadMm ?? runMm / treads, topLevelId };
}

/**
 * Resolve every flight, landing platform, guardrail edge, and continuous walk
 * path for a straight, 90° L-shape, or 180° U-shape switchback stair.
 */
export function stairLayout(s: StairRecord, g: StairGeometry, z0: number): StairLayout {
  const form = formOf(s);
  const w = s.widthMm;
  const halfW = w / 2;
  const waistMm = 215;
  const dx = s.end.x - s.start.x;
  const dy = s.end.y - s.start.y;
  const dist = Math.hypot(dx, dy);
  const u: Vec2 = dist > 1e-6 ? { x: dx / dist, y: dy / dist } : { x: 1, y: 0 };
  const nL: Vec2 = { x: -u.y, y: u.x };
  const turnSign = s.turn === "left" ? 1 : -1;
  const nT: Vec2 = { x: nL.x * turnSign, y: nL.y * turnSign };
  const add = (p: Vec2, v: Vec2, k = 1): Vec2 => ({ x: p.x + v.x * k, y: p.y + v.y * k });
  const z1 = z0 + g.heightMm;

  // 1. Classic single-flight straight stair (100% identical to legacy geometry for IFC round-trips)
  if (isSingleFlight(s)) {
    const end = s.treadMm !== undefined ? add(s.start, u, g.runMm) : s.end;
    const flight: StairFlightLayout = {
      start: s.start,
      end,
      u,
      n: nL,
      widthMm: w,
      runMm: g.runMm,
      z0,
      z1,
      risers: g.risers,
      treads: g.treads,
      riserMm: g.riserMm,
      treadMm: g.treadMm,
    };
    return { form, flights: [flight], landings: [], walkPath: [s.start, end] };
  }

  const { r1, r2, t1, t2 } = flightSplit(s, g.risers);
  const riserMm = g.heightMm / (r1 + r2);
  const zMid = z0 + r1 * riserMm;
  const landingD = landingDepthOf(s);

  // 2. Straight stair with mid-flight rest landing
  if (form === "straight") {
    const treadMm = s.treadMm ?? Math.max(DEFAULT_TREAD_MM, (Math.max(dist, (t1 + t2) * DEFAULT_TREAD_MM + landingD) - landingD) / (t1 + t2));
    const run1 = t1 * treadMm;
    const run2 = t2 * treadMm;
    const f1End = add(s.start, u, run1);
    const f2Start = add(f1End, u, landingD);
    const f2End = add(f2Start, u, run2);
    const cA = add(f1End, nL, halfW);
    const cB = add(f1End, nL, -halfW);
    const cC = add(f2Start, nL, -halfW);
    const cD = add(f2Start, nL, halfW);
    return {
      form,
      flights: [
        { start: s.start, end: f1End, u, n: nL, widthMm: w, runMm: run1, z0, z1: zMid, risers: r1, treads: t1, riserMm, treadMm },
        { start: f2Start, end: f2End, u, n: nL, widthMm: w, runMm: run2, z0: zMid, z1, risers: r2, treads: t2, riserMm, treadMm },
      ],
      landings: [{ outline: [cA, cB, cC, cD], zTop: zMid, zBot: zMid - waistMm, openEdges: [[cB, cC], [cD, cA]] }],
      walkPath: [s.start, f1End, f2Start, f2End],
    };
  }

  // One tread depth for both flights: the one given, else the default from Flight 1's span, held to 280 to 330 mm
  const treadMm = s.treadMm ?? Math.max(DEFAULT_TREAD_MM, Math.min(MAX_DEFAULT_TREAD_MM, dist > 1 ? dist / t1 : DEFAULT_TREAD_MM));
  const run1 = t1 * treadMm;
  const run2 = t2 * treadMm;
  const f1End = add(s.start, u, run1);

  // 3. 90° Quarter-turn L-shape stair with square corner landing
  if (form === "l_shape") {
    const cA = add(f1End, nT, -halfW);
    const cB = add(f1End, nT, halfW);
    const cC = add(cB, u, landingD);
    const cD = add(cA, u, landingD);
    const u2 = nT;
    const n2: Vec2 = { x: -u2.y, y: u2.x };
    const landMid = add(f1End, u, landingD / 2);
    const f2Start = add(landMid, nT, halfW);
    const f2End = add(f2Start, u2, run2);
    return {
      form,
      flights: [
        { start: s.start, end: f1End, u, n: nL, widthMm: w, runMm: run1, z0, z1: zMid, risers: r1, treads: t1, riserMm, treadMm },
        { start: f2Start, end: f2End, u: u2, n: n2, widthMm: w, runMm: run2, z0: zMid, z1, risers: r2, treads: t2, riserMm, treadMm },
      ],
      landings: [{ outline: [cA, cB, cC, cD], zTop: zMid, zBot: zMid - waistMm, openEdges: [[cC, cD], [cD, cA]] }],
      walkPath: [s.start, f1End, landMid, f2Start, f2End],
    };
  }

  // 4. 180° Switchback U-shape stair (commercial / high-rise egress core & architectural residence)
  const wellGap = Math.max(0, s.wellGapMm ?? 150);
  const cA = add(f1End, nT, -halfW);
  const cB = add(f1End, nT, halfW + wellGap + w);
  const cC = add(cB, u, landingD);
  const cD = add(cA, u, landingD);
  const u2: Vec2 = { x: -u.x, y: -u.y };
  const n2: Vec2 = { x: -u2.y, y: u2.x };
  const f2Start = add(f1End, nT, w + wellGap);
  const f2End = add(f2Start, u2, run2);
  const gapA = add(f1End, nT, halfW);
  const gapB = add(f1End, nT, halfW + wellGap);
  const openEdges: Array<readonly [Vec2, Vec2]> = [[cB, cC], [cC, cD], [cD, cA]];
  if (wellGap > 20) openEdges.push([gapA, gapB]);
  const landMid1 = add(f1End, u, landingD / 2);
  const landMid2 = add(f2Start, u, landingD / 2);
  return {
    form,
    flights: [
      { start: s.start, end: f1End, u, n: nL, widthMm: w, runMm: run1, z0, z1: zMid, risers: r1, treads: t1, riserMm, treadMm },
      { start: f2Start, end: f2End, u: u2, n: n2, widthMm: w, runMm: run2, z0: zMid, z1, risers: r2, treads: t2, riserMm, treadMm },
    ],
    landings: [{ outline: [cA, cB, cC, cD], zTop: zMid, zBot: zMid - waistMm, openEdges }],
    walkPath: [s.start, f1End, landMid1, landMid2, f2Start, f2End],
  };
}

// ── geometry ────────────────────────────────────────────────────────────────

/** The same native accessory blocks for the viewer and read-only coordination;
 * the IFC body intentionally stays with its normal treads, risers and landings. */
function stairDisplaySupplement(el: BimElement, ctx: KindSolidContext): KindSolidShape | null {
  const raw: Record<string, unknown> = { ...el };
  const values = typeof raw.values === "object" && raw.values !== null ? raw.values as Record<string, unknown> : undefined;
  const specified = (key: string, legacy: string): unknown => values?.[key] ?? raw[legacy];
  const supported = (v: unknown, choices: ReadonlySet<string>) => v === undefined || typeof v === "string" && choices.has(v.toLowerCase());
  const positive = (v: unknown) => v === undefined || typeof v === "number" && Number.isFinite(v) && v > 0;
  const nonnegative = (v: unknown) => v === undefined || typeof v === "number" && Number.isFinite(v) && v >= 0;
  const count = (v: unknown) => v === undefined || typeof v === "number" && Number.isInteger(v) && v >= 2 && v <= 10000;
  // The viewer historically drew a default rail from legacy values. Only a
  // complete-geometry caller refuses unknown or invalid authored inputs.
  if (ctx.whole && (!supported(specified("architecture.stair_form","form"), STAIR_FORM_SET) ||
    !supported(specified("architecture.stair_turn","turn"), STAIR_TURN_SET) ||
    !nonnegative(specified("architecture.landing_depth_mm","landingDepthMm")) ||
    !nonnegative(specified("architecture.well_gap_mm","wellGapMm")) || !positive(values?.[STAIR_TREAD_KEY]) ||
    !count(specified("architecture.risers","risers")) || !count(specified("architecture.flight1_risers","flight1Risers")))) return null;
  const stair = asStair(el);
  if (!stair) return null;
  const string = (key: string, field: string, fallback: string): string =>
    (typeof values?.[key] === "string" ? String(values[key]) : typeof raw[field] === "string" ? String(raw[field]) : fallback).toLowerCase();
  const number = (key: string, field: string) => typeof values?.[key] === "number" ? Number(values[key]) : typeof raw[field] === "number" ? Number(raw[field]) : undefined;
  const form = string("architecture.stair_form","form","straight");
  const risers = number("architecture.risers","risers");
  const flight1 = number("architecture.flight1_risers","flight1Risers");
  const landingDepthMm = number("architecture.landing_depth_mm","landingDepthMm");
  const wellGapMm = number("architecture.well_gap_mm","wellGapMm");
  const {landingDepthMm:_landing,wellGapMm:_gap,risers:_risers,flight1Risers:_flight,...base} = stair;
  const display: StairRecord = {...base, form:form==="straight"||form==="l_shape"?form:"u_shape",
    turn:string("architecture.stair_turn","turn","right")==="left"?"left":"right",
    ...(risers!==undefined && risers>=2?{risers:Math.round(risers)}:{}),
    ...(flight1!==undefined && flight1>=2?{flight1Risers:Math.round(flight1)}:{}),
    ...(landingDepthMm!==undefined && (form!=="straight" || landingDepthMm>0)?{landingDepthMm}:{}),
    ...(wellGapMm!==undefined?{wellGapMm}:{}),
  };
  const geom = stairGeometry(display, ctx.elements);
  if (!geom || geom.runMm < 100) return null;
  const floor = elevationOf(ctx.elements, stair.levelId);
  if (floor === null) return null;
  if (ctx.whole && (!(stair.widthMm > 0 && geom.risers <= 10000) ||
    ![geom.runMm, geom.heightMm, stair.widthMm, floor].every(Number.isFinite))) return null;
  const layout = stairLayout(display, geom, floor);
  const railEdges = layout.landings.flatMap((land) => {
    // Preserve the straight resting landing edges' original orientation for post placement.
    const [a,b,c,d] = land.outline;
    const edges = layout.form === "straight" && a && b && c && d ? [[a,d],[b,c]] as const : land.openEdges;
    return edges.map(([a,b]) => ({a,b,z:land.zTop}));
  });

  const railH = 915; // 36" code handrail height
  const barHalf = 18;
  const blocks: Array<Extract<KindSolidShape,{form:"prisms"}>["blocks"][number]> = [];

  for (const f of layout.flights) {
    const halfW = f.widthMm / 2;
    const fRise = f.z1 - f.z0;
    const pitch = fRise / Math.max(1, f.runMm);
    const tilt = { at: f.start, rise: { x: f.u.x * pitch, y: f.u.y * pitch } };
    const railW = Math.min(36 / Math.max(1, halfW), 0.09);
    const at = (d: number, side: number): Vec2 => ({
      x: f.start.x + f.u.x * d + f.n.x * halfW * side,
      y: f.start.y + f.u.y * d + f.n.y * halfW * side,
    });
    // Close the top riser solidly up to f.z1 in 3D (flush with the landing / upper floor slab)
    // without adding an extra block to the kernel/IFC body so IFC round-trip preserves exact step counts.
    const capMm = Math.min(60, f.runMm * 0.05);
    if (capMm > 1) {
      blocks.push({
        outline: [at(f.runMm - capMm, 1), at(f.runMm, 1), at(f.runMm, -1), at(f.runMm - capMm, -1)],
        z0: Math.max(f.z0, f.z1 - 215),
        z1: f.z1,
        finishRole: "body",
      });
    }
    for (const side of [-1, 1] as const) {
      const sOut = side;
      const sIn = side * (1 - railW * 2);
      blocks.push({ outline: [at(0, sOut), at(f.runMm, sOut), at(f.runMm, sIn), at(0, sIn)], z0: f.z0 + railH - 42, z1: f.z0 + railH, tilt0: tilt, tilt1: tilt });
      blocks.push({ outline: [at(0, sOut), at(f.runMm, sOut), at(f.runMm, sIn), at(0, sIn)], z0: f.z0 + railH * 0.52 - 16, z1: f.z0 + railH * 0.52 + 16, tilt0: tilt, tilt1: tilt });
      const posts = railPostCount(f.runMm, 3);
      // Preserve old display blocks on unmeasured stairs. Measured posts bear on the step under the post.
      const legacyDrop = Math.min(200, fRise / Math.max(2, Math.round(f.runMm / DEFAULT_TREAD_MM) + 1));
      for (let i = 0; i < posts; i++) {
        const frac = i / (posts - 1);
        const d0 = Math.max(0, frac * f.runMm - barHalf);
        const d1 = Math.min(f.runMm, d0 + barHalf * 2);
        const baseZ = f.z0 + frac * fRise;
        const step = Math.min(f.treads - 1, Math.floor(d0 / f.treadMm));
        const bearing = stair.treadMm === undefined ? baseZ - legacyDrop : f.z0 + (step + 1) * f.riserMm;
        blocks.push({ outline: [at(d0, sOut), at(d1, sOut), at(d1, sIn), at(d0, sIn)], z0: Math.max(f.z0, Math.min(bearing - 20, baseZ + railH - 42)), z1: baseZ + railH - 36 });
      }
    }
  }

  for (const edge of railEdges) {
    const ex = edge.b.x - edge.a.x;
    const ey = edge.b.y - edge.a.y;
    const elen = Math.hypot(ex, ey);
    if (elen < 40) continue;
    const eux = ex / elen;
    const euy = ey / elen;
    const enx = -euy * barHalf;
    const eny = eux * barHalf;
    const rect = (d0: number, d1: number): Vec2[] => [
      { x: edge.a.x + eux * d0 + enx, y: edge.a.y + euy * d0 + eny },
      { x: edge.a.x + eux * d1 + enx, y: edge.a.y + euy * d1 + eny },
      { x: edge.a.x + eux * d1 - enx, y: edge.a.y + euy * d1 - eny },
      { x: edge.a.x + eux * d0 - enx, y: edge.a.y + euy * d0 - eny },
    ];
    blocks.push({ outline: rect(0, elen), z0: edge.z + railH - 42, z1: edge.z + railH });
    blocks.push({ outline: rect(0, elen), z0: edge.z + railH * 0.52 - 16, z1: edge.z + railH * 0.52 + 16 });
    const posts = railPostCount(elen, 2);
    for (let i = 0; i < posts; i++) {
      const d = (i / (posts - 1)) * elen;
      const d0 = Math.max(0, d - barHalf);
      const d1 = Math.min(elen, d0 + barHalf * 2);
      blocks.push({ outline: rect(d0, d1), z0: edge.z - 20, z1: edge.z + railH - 36 });
    }
  }

  return blocks.length ? {form:"prisms",blocks,category:"structure",role:"architecture"} : null;
}

function hull(points: readonly Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Vec2, a: Vec2, b: Vec2): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2] as Vec2, lower[lower.length - 1] as Vec2, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Vec2[] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2] as Vec2, upper[upper.length - 1] as Vec2, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function area(poly: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s / 2);
}

interface Box {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

const boxOf = (pts: readonly Vec2[]): Box => ({ x0: Math.min(...pts.map((p) => p.x)), x1: Math.max(...pts.map((p) => p.x)), y0: Math.min(...pts.map((p) => p.y)), y1: Math.max(...pts.map((p) => p.y)) });

/** The edit that leaves a roof with these openings and nothing else about it changed: its place, slopes and type stay. */
export function roofHolesCommand(roof: RoofRecord, holes: readonly (readonly Vec2[])[]): { readonly type: "set_element_placement"; readonly elementId: string; readonly placement: { readonly kind: "area"; readonly levelId: string; readonly outline: Vec2[]; readonly holes: Vec2[][]; readonly offsetMm: 0; readonly vertical: "bottom" } } {
  return { type: "set_element_placement", elementId: roof.id, placement: { kind: "area", levelId: roof.levelId, outline: [...roof.outline], holes: holes.map((hole) => [...hole]), offsetMm: 0, vertical: "bottom" } };
}

/** Split the actual footprint round all profiles, without filling re-entrant corners. */
export function roofBlocks(outline: readonly Vec2[], holes: readonly (readonly Vec2[])[]): Vec2[][] {
  if (!holes.length && outline.length >= 3 && isConvexRing(outline)) {
    return [signedPolygonArea(outline) < 0 ? [...outline].reverse() : [...outline]];
  }
  return areaConvexPieces(outline, holes);
}

/** The stretches of a line that no ring covers. Rings that overlap leave one gap. */
export function outsideRings(a: Vec2, b: Vec2, rings: readonly (readonly Vec2[])[]): (readonly [Vec2, Vec2])[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const covered = rings.flatMap((ring) => segmentSpansInOutline(ring, a, b)).sort((p, q) => p[0] - q[0]);
  if (!covered.length) return [[a, b]];
  const at = (d: number): Vec2 => ({ x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len });
  const out: (readonly [Vec2, Vec2])[] = [];
  let from = 0;
  for (const [s0, s1] of [...covered, [len, len] as const]) {
    if (s0 - from > 1e-6) out.push([at(from), at(s0)]);
    from = Math.max(from, s1);
  }
  return out;
}

const centroid = (pts: readonly Vec2[]): Vec2 => ({ x: pts.reduce((s, p) => s + p.x, 0) / Math.max(1, pts.length), y: pts.reduce((s, p) => s + p.y, 0) / Math.max(1, pts.length) });

/** Where a roof's pitch is written: its middle, or the middle of the largest piece of roof left when that is over an opening. */
function calloutPoint(outline: readonly Vec2[], holes: readonly (readonly Vec2[])[]): Vec2 {
  const middle = centroid(outline);
  if (!holes.some((hole) => pointInOutline(middle, hole))) return middle;
  const pieces = roofBlocks(outline, holes);
  return pieces.length ? centroid(pieces.reduce((largest, piece) => (area(piece) > area(largest) ? piece : largest))) : middle;
}

/** A single-slope surface's mark: the pitch, then an arrow from the middle of the slope up it. */
function slopeArrow(c: Vec2, directionDeg: number, text: string, outline: readonly Vec2[], covered: readonly (readonly Vec2[])[], scale: number, arrowMm?: number): PlanGraphic[] {
  const a = (directionDeg * Math.PI) / 180;
  return slopeMark({ text, heightMm: 2.2, at: { x: c.x - Math.cos(a) * 380, y: c.y - Math.sin(a) * 380 }, directionDeg, ...(arrowMm !== undefined ? { arrowMm } : {}), cramped: "as asked" }, outline, covered, scale);
}

/** The higher roofs filed on the same level: a plan looks down on them, so what lies under them isn't seen. */
function roofsOver(r: RoofRecord, ctx: Pick<PlanGraphicsContext, "elements" | "standing">): (readonly Vec2[])[] {
  return recordsOfKinds(ctx.elements, [ROOF_KIND]).flatMap((el) => {
    const over = el.id === r.id || ctx.standing?.of(el) === "absent" ? null : asRoof(el);
    return over && over.levelId === r.levelId && over.baseOffsetMm > r.baseOffsetMm ? [over.outline] : [];
  });
}

/** A gable or hip roof's mark: on its largest slope, clear of the ridge and hip lines and of the openings. */
function pitchMark(r: RoofRecord, rise: number, holes: readonly (readonly Vec2[])[], covered: readonly (readonly Vec2[])[], scale: number, units: UnitSystem | undefined): PlanGraphic[] {
  const [first, ...rest] = roofFacets(r);
  if (!first) return [];
  const largest = rest.reduce((best, facet) => (area(facet.outline) > area(best.outline) ? facet : best), first);
  const directionDeg = (Math.atan2(largest.rise.y, largest.rise.x) * 180) / Math.PI;
  return slopeMark({ text: pitchText(rise, units), heightMm: 2, at: calloutPoint(largest.outline, holes), directionDeg, cramped: "text only" }, largest.outline, covered, scale);
}

// ── rows ────────────────────────────────────────────────────────────────────

export const ROOF_KIND_ROW: ElementKindItem = {
  kind: ROOF_KIND,
  label: "Roof",
  // A roof takes a shared roof type (set_element_type): the type's thickness comes with it.
  applyTypeSize(el, size) {
    if (size.thicknessMm === undefined || size.thicknessMm === asRoof(el)?.thicknessMm) return el;
    return { ...el, thicknessMm: size.thicknessMm } as BimElement;
  },
  nature: "physical",
  ifcPredefinedType(el, cls) {
    if (cls.id !== "arch.roof" || cls.source !== "builtin") return null;
    const r = asRoof(el);
    if (!r) return null;
    const form = roofFormOf(r);
    const predefinedType = r.zones ? "FREEFORM" : form === "gable" ? "GABLE_ROOF" : form === "hip" ? "HIP_ROOF" : form === "shed" ? "SHED_ROOF" : "FLAT_ROOF";
    return { entity: "IfcRoof", predefinedType };
  },
  play: { fields: ["levelId", "outline", "holes", "thicknessMm", "baseOffsetMm", "form", "slope", "zones"] },
  newForOlderPeers: true,
  hiddenAboveCut: true,
  shape: { fields: [{ name: "levelId", form: "id" }, { name: "outline", form: "points" }, { name: "holes", form: "architecture.rings", optional: true }, { name: "typeId", form: "id", optional: true }, { name: "thicknessMm", form: "number" }, { name: "baseOffsetMm", form: "number", optional: true }, { name: "form", form: "string", optional: true }, { name: "slope", form: "architecture.slope", optional: true }, { name: "zones", form: "architecture.slope_zones", optional: true }], points: (el) => asRoof(el)?.outline ?? [] },
  validateValues(el, incoming) {
    const zoneKey = Object.keys(incoming).find((k) => isSlopeZoneKey(k) && incoming[k] !== null);
    if (zoneKey) return `${zoneKey} is read only when a roof is made, so setting it now would store a value the roof never uses. To change the slope zones, delete the roof and make it again with them`;
    return creationOnlyValueRefusal(el, incoming, "roof");
  },
  anchor: (el) => {
    const r = asRoof(el);
    return r ? centroid(r.outline) : null;
  },
  create: {
    placements: ["area"],
    make(input, elements) {
      if (input.placement.kind !== "area") return { refused: "A roof is drawn as an area: click its corners" };
      const thicknessMm = input.size?.thicknessMm ?? DEFAULT_ROOF_THICKNESS_MM;
      const rise = num(input.values?.["architecture.slope_rise"]) ?? num(input.values?.["architecture.roof_slope_rise"]);
      const directionDeg = num(input.values?.["architecture.slope_direction_deg"]) ?? num(input.values?.["architecture.roof_slope_direction_deg"]) ?? 90;
      const baseOffsetMm = num(input.values?.["architecture.base_offset_mm"]) ?? 0;
      const rawForm = typeof input.values?.["architecture.roof_form"] === "string" ? input.values["architecture.roof_form"].toLowerCase() : undefined;
      const form = rawForm && ROOF_FORM_SET.has(rawForm) ? (rawForm as RoofForm) : undefined;
      const zoneValues = slopeZoneValues(input.values);
      let zones: readonly RoofSlopeZone[] | undefined;
      if (zoneValues) {
        if (form === "gable" || form === "hip") return { refused: `A ${form} roof has its own planes; leave the ${SLOPE_ZONE_KEY_PREFIX}<n> values out, or make a flat or shed roof with zones` };
        if (rise !== null) return { refused: `A roof with slope zones takes each zone's own rise and direction; leave the roof's slope rise out` };
        const parsed = parseSlopeZones(zoneValues, input.placement.outline);
        if ("refused" in parsed) return parsed;
        zones = parsed;
      }
      const effectiveRise = zones ? null : rise !== null && rise !== 0 ? rise : form === "gable" || form === "hip" ? 0.5 : null;
      // The zones live on the record; their JSON text isn't kept as values as well.
      const values = input.values && zones ? Object.fromEntries(Object.entries(input.values).filter(([k]) => !isSlopeZoneKey(k))) : input.values;
      const roof: RoofRecord = {
        id: input.id,
        kind: ROOF_KIND,
        levelId: input.levelId,
        outline: input.placement.outline,
        ...(input.placement.holes.length ? { holes: input.placement.holes } : {}),
        thicknessMm,
        baseOffsetMm,
        ...(form ? { form } : {}),
        ...(effectiveRise !== null ? { slope: { directionDeg, rise: effectiveRise } } : {}),
        ...(zones ? { zones } : {}),
      };
      const lvl = elements[input.levelId];
      const levelName = lvl?.kind === "level" ? lvl.name : input.levelId;
      return {
        ...roof,
        id: asElementId(roof.id),
        ...(input.typeId ? { typeId: input.typeId } : {}),
        ...(values && Object.keys(values).length > 0 ? { values } : {}),
        partition: { level: levelName, zone: "*", discipline: "architecture" },
        version: 0,
        authoredRev: {},
      };
    },
    // A same-level move: the saved roof on a new outline. Its thickness, base offset, form and slope stay as stored.
    relocate(saved, placement) {
      if (placement.kind !== "area") return { refused: "A roof moves as an area: give its corners" };
      const roof = asRoof(saved);
      if (saved.kind !== ROOF_KIND || !roof) return { refused: "This roof's record is missing its outline or thickness, so it can't be moved; draw it again" };
      if (placement.outline.length < 3) return { refused: "A roof needs at least 3 corners" };
      // Slope zones follow a roof that slides; a reshaped outline no longer matches them.
      const zones = roof.zones ? translatedZones(roof.outline, placement.outline, roof.zones) : undefined;
      if (zones === null) return { refused: "This roof falls to its drains in slope zones, which only follow a move that keeps its shape. Slide it without reshaping it, or delete it and make it again with new zones" };
      return { ...saved, outline: placement.outline, ...(placement.holes.length || roof.holes ? { holes: placement.holes } : {}), ...(zones ? { zones } : {}) };
    },
  },
  planGraphics(el, ctx) {
    const r = asRoof(el);
    if (!r || r.levelId !== ctx.levelId) return null;
    const out: PlanGraphic[] = [{ form: "polyline", points: r.outline, closed: true, pen: "medium" }];
    const holes = planHostHoles(ctx.elements, el, ctx.standing);
    for (const points of holes) out.push({ form: "polyline", points, closed: true, pen: "thin" });
    // A line between two planes stops at an opening and carries on past it: there is no roof in between.
    const seam = (a: Vec2, b: Vec2, pen: "medium" | "thin"): PlanGraphic[] => outsideRings(a, b, holes).map(([from, to]) => ({ form: "line", a: from, b: to, pen }));
    // Where a slope's mark can't go: over an opening, or under a higher roof.
    const covered = [...holes, ...roofsOver(r, ctx)];
    if (r.zones) {
      for (const zone of r.zones) {
        out.push(...(holes.length ? zone.outline.flatMap((p, i) => seam(p, zone.outline[(i + 1) % zone.outline.length] ?? p, "thin")) : [{ form: "polyline", points: zone.outline, closed: true, pen: "thin" } as const]));
        if (zone.rise === 0) continue;
        const c = calloutPoint(zone.outline, holes);
        const box = boxOf(zone.outline);
        const width = box.x1 - box.x0;
        const depth = box.y1 - box.y0;
        // Leave the horizontal centreline free for grid lines and the low point.
        const y = c.y + Math.abs(Math.cos(zone.directionDeg * Math.PI / 180)) * Math.min(300, depth / 16);
        const length = Math.min(1200, width / 5, depth / 5);
        out.push(...slopeArrow({ x: c.x, y }, zone.directionDeg, ctx.unitSystem === "metric" || zone.rise > 0.15 ? pitchText(zone.rise, ctx.unitSystem) : `${Math.round(zone.rise * 10000) / 100}%`, zone.outline, covered, ctx.scale, length));
      }
      return out;
    }
    const form = roofFormOf(r);
    if (form === "gable" && r.slope) {
      const g = gableSpec(r);
      if (g) {
        out.push(...seam(g.ridgeA, g.ridgeB, "medium"));
        out.push(...pitchMark(r, r.slope.rise, holes, covered, ctx.scale, ctx.unitSystem));
      }
    } else if (form === "hip" && r.slope) {
      const hp = hipPlanes(r);
      if (hp) {
        for (const edge of hp.ridges) out.push(...seam(edge[0], edge[1], "medium"));
        out.push(...pitchMark(r, r.slope.rise, holes, covered, ctx.scale, ctx.unitSystem));
      }
    } else if (r.slope) {
      out.push(...slopeArrow(calloutPoint(r.outline, holes), r.slope.directionDeg, pitchText(r.slope.rise, ctx.unitSystem), r.outline, covered, ctx.scale));
    }
    return out;
  },
  solid(el, ctx) {
    const r = asRoof(el);
    if (!r) return null;
    const z0 = (elevationOf(ctx.elements, r.levelId) ?? ctx.floorMm) + r.baseOffsetMm;
    const holes = planHostHoles(ctx.elements, el, ctx.standing);
    if (r.zones) {
      const blocks = zoneBlocks(r.zones).flatMap((piece) => {
        const tilt = piece.rise.x === 0 && piece.rise.y === 0 ? undefined : { at: piece.low, rise: piece.rise };
        return roofBlocks(piece.outline, holes).map((outline) => ({ outline, z0: z0 + piece.aboveMm, z1: z0 + piece.aboveMm + r.thicknessMm, ...(tilt ? { tilt0: tilt, tilt1: tilt } : {}) }));
      });
      return { form: "prisms", ...(blocks.length > r.zones.length ? { divided: true } : {}), blocks, category: "structure", role: "architecture" };
    }
    const form = roofFormOf(r);
    if (form === "gable" && r.slope) {
      const g = gableSpec(r);
      if (g) {
        const blocks: { outline: Vec2[]; z0: number; z1: number; tilt0: { at: Vec2; rise: Vec2 }; tilt1: { at: Vec2; rise: Vec2 } }[] = [];
        for (const half of [g.negHalf, g.posHalf]) {
          if (half.poly.length < 3 || area(half.poly) < 1e-3) continue;
          const tilt = { at: half.low, rise: half.rise };
          for (const outline of roofBlocks(half.poly, holes)) blocks.push({ outline, z0, z1: z0 + r.thicknessMm, tilt0: tilt, tilt1: tilt });
        }
        if (blocks.length > 0) return { form: "prisms", ...(blocks.length > 2 ? { divided: true } : {}), blocks, category: "structure", role: "architecture" };
      }
    }
    if (form === "hip" && r.slope) {
      const hp = hipPlanes(r);
      if (hp) {
        const blocks = hp.faces
          .filter((f) => f.poly.length >= 3 && area(f.poly) > 1e-3)
          .flatMap((f) => {
            const tilt = { at: f.low, rise: f.rise };
            return roofBlocks(f.poly, holes).map(outline => ({ outline, z0, z1: z0 + r.thicknessMm, tilt0: tilt, tilt1: tilt }));
          });
        if (blocks.length > 0) return { form: "prisms", ...(blocks.length > hp.faces.length ? { divided: true } : {}), blocks, category: "structure", role: "architecture" };
      }
    }
    // Single-slope shed or flat roof.
    const plane = roofPlane(r);
    const tilt = plane ? { at: plane.low, rise: plane.rise } : undefined;
    const blocks = roofBlocks(r.outline, holes).map((outline) => ({ outline, z0, z1: z0 + r.thicknessMm, ...(tilt ? { tilt0: tilt, tilt1: tilt } : {}) }));
    const shape: KindSolidShape = { form: "prisms", ...(blocks.length > 1 ? { divided: true } : {}), blocks, category: "structure", role: "architecture" };
    return shape;
  },
};

function roofFormOf(r: RoofRecord): RoofForm {
  if (r.form) return r.form;
  return r.slope && r.slope.rise !== 0 ? "shed" : "flat";
}

function clipHalfPlane(poly: readonly Vec2[], keep: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % poly.length] as Vec2;
    const da = keep(a);
    const db = keep(b);
    if (da >= -1e-6) out.push(a);
    if ((da >= 0) !== (db >= 0) && Math.abs(da - db) > 1e-9) {
      const t = da / (da - db);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

function gableSpec(r: RoofRecord): {
  readonly u: Vec2;
  readonly sMid: number;
  readonly ridgeA: Vec2;
  readonly ridgeB: Vec2;
  readonly negHalf: { readonly poly: Vec2[]; readonly low: Vec2; readonly rise: Vec2 };
  readonly posHalf: { readonly poly: Vec2[]; readonly low: Vec2; readonly rise: Vec2 };
} | null {
  if (!r.slope || r.slope.rise === 0 || r.outline.length < 3) return null;
  const fp = hull(r.outline);
  const a = (r.slope.directionDeg * Math.PI) / 180;
  const u = { x: Math.cos(a), y: Math.sin(a) };
  const n = { x: -u.y, y: u.x };
  let sMin = Infinity, sMax = -Infinity, tMin = Infinity, tMax = -Infinity;
  for (const p of fp) {
    const s = p.x * u.x + p.y * u.y;
    const t = p.x * n.x + p.y * n.y;
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
  }
  if (sMax - sMin < 1) return null;
  const sMid = (sMin + sMax) / 2;
  const pt = (s: number, t: number): Vec2 => ({ x: u.x * s + n.x * t, y: u.y * s + n.y * t });
  const negPoly = clipHalfPlane(fp, (p) => sMid - (p.x * u.x + p.y * u.y));
  const posPoly = clipHalfPlane(fp, (p) => (p.x * u.x + p.y * u.y) - sMid);
  return {
    u,
    sMid,
    ridgeA: pt(sMid, tMin),
    ridgeB: pt(sMid, tMax),
    negHalf: { poly: negPoly, low: pt(sMin, (tMin + tMax) / 2), rise: { x: u.x * r.slope.rise, y: u.y * r.slope.rise } },
    posHalf: { poly: posPoly, low: pt(sMax, (tMin + tMax) / 2), rise: { x: -u.x * r.slope.rise, y: -u.y * r.slope.rise } },
  };
}

function hipPlanes(r: RoofRecord): {
  readonly faces: readonly { readonly poly: Vec2[]; readonly low: Vec2; readonly rise: Vec2 }[];
  readonly ridges: readonly (readonly [Vec2, Vec2])[];
  readonly heightAt: (p: Vec2) => number;
} | null {
  if (!r.slope || r.slope.rise === 0 || r.outline.length < 3) return null;
  const b = boxOf(r.outline);
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  if (w < 1 || h < 1) return null;
  const inset = Math.min(w, h) / 2;
  const rise = r.slope.rise;
  const bl: Vec2 = { x: b.x0, y: b.y0 };
  const br: Vec2 = { x: b.x1, y: b.y0 };
  const tr: Vec2 = { x: b.x1, y: b.y1 };
  const tl: Vec2 = { x: b.x0, y: b.y1 };
  const faces: { poly: Vec2[]; low: Vec2; rise: Vec2 }[] = [];
  const ridges: [Vec2, Vec2][] = [];
  // On a square plan the ridge is one point. Its two ends are measured in from opposite sides, so rounding can leave
  // them a hair apart or swapped, which opens a gap or a crossing where the four faces meet. Both ends are that point.
  const pointRidge = Math.abs(w - h) <= 1e-6;
  if (w >= h) {
    const rL: Vec2 = { x: b.x0 + inset, y: (b.y0 + b.y1) / 2 };
    const rR: Vec2 = pointRidge ? rL : { x: b.x1 - inset, y: (b.y0 + b.y1) / 2 };
    faces.push(
      { poly: [bl, br, rR, rL], low: bl, rise: { x: 0, y: rise } },
      { poly: [tr, tl, rL, rR], low: tr, rise: { x: 0, y: -rise } },
      { poly: [tl, bl, rL], low: bl, rise: { x: rise, y: 0 } },
      { poly: [br, tr, rR], low: br, rise: { x: -rise, y: 0 } },
    );
    ridges.push([rL, rR], [bl, rL], [tl, rL], [br, rR], [tr, rR]);
  } else {
    const rB: Vec2 = { x: (b.x0 + b.x1) / 2, y: b.y0 + inset };
    const rT: Vec2 = pointRidge ? rB : { x: (b.x0 + b.x1) / 2, y: b.y1 - inset };
    faces.push(
      { poly: [tl, bl, rB, rT], low: bl, rise: { x: rise, y: 0 } },
      { poly: [br, tr, rT, rB], low: br, rise: { x: -rise, y: 0 } },
      { poly: [bl, br, rB], low: bl, rise: { x: 0, y: rise } },
      { poly: [tr, tl, rT], low: tr, rise: { x: 0, y: -rise } },
    );
    ridges.push([rB, rT], [bl, rB], [br, rB], [tl, rT], [tr, rT]);
  }
  const heightAt = (p: Vec2): number => {
    const dEdge = Math.min(Math.max(0, p.x - b.x0), Math.max(0, b.x1 - p.x), Math.max(0, p.y - b.y0), Math.max(0, b.y1 - p.y));
    return dEdge * rise;
  };
  return { faces, ridges, heightAt };
}

/**
 * A roof's slope as a plane: its underside is `baseOffsetMm` above its level
 * along its low edge (the footprint's corner furthest down the slope) and
 * rises `rise` per unit run toward `directionDeg`. Null when flat.
 */
export function roofPlane(r: RoofRecord): { readonly low: Vec2; readonly rise: Vec2 } | null {
  if (!r.slope || r.slope.rise === 0 || r.outline.length === 0) return null;
  const a = (r.slope.directionDeg * Math.PI) / 180;
  const u = { x: Math.cos(a), y: Math.sin(a) };
  let low = r.outline[0] as Vec2;
  for (const p of r.outline) if (p.x * u.x + p.y * u.y < low.x * u.x + low.y * u.y) low = p;
  return { low, rise: { x: u.x * r.slope.rise, y: u.y * r.slope.rise } };
}

/** One face of a roof's body in plan: its outline, and its underside's plane (rising `rise` per unit run from `low`). */
export interface RoofFacet {
  readonly outline: readonly Vec2[];
  readonly low: Vec2;
  readonly rise: Vec2;
  /** Where the face starts higher than the roof's base: its underside at `low` above that, mm. */
  readonly aboveMm?: number;
}

/** The underside at the low edge, relative to the roof level. */
export function lowEdgeOffsetMm(roof: RoofRecord, face: RoofFacet): number {
  return roof.baseOffsetMm + (face.aboveMm ?? 0);
}

/**
 * The faces a roof's body is drawn as, before any void: one for a flat or shed roof, two for a gable, four for a
 * hip, or one per slope zone. Each face rises `rise` per unit run from its own low edge.
 */
export function roofFacets(r: RoofRecord): readonly RoofFacet[] {
  if (r.zones) return r.zones.map(zone => ({ outline: zone.outline, ...zonePlane(zone), ...(zone.aboveMm ? { aboveMm: zone.aboveMm } : {}) }));
  const form = roofFormOf(r);
  const gable = form === "gable" ? gableSpec(r) : null;
  if (gable) return [gable.negHalf, gable.posHalf].map((h) => ({ outline: h.poly, low: h.low, rise: h.rise }));
  const hip = form === "hip" ? hipPlanes(r) : null;
  if (hip) return hip.faces.map((f) => ({ outline: f.poly, low: f.low, rise: f.rise }));
  const plane = roofPlane(r);
  return [{ outline: r.outline, low: plane?.low ?? r.outline[0] ?? { x: 0, y: 0 }, rise: plane?.rise ?? { x: 0, y: 0 } }];
}

interface RoofFaceGeometry {
  readonly facets: readonly (readonly Vec2[])[];
  undersideAt(baseMm: number, p: Vec2): number;
}

function roofFaceGeometry(r: RoofRecord): RoofFaceGeometry {
  const zones = r.zones;
  if (zones) return {
    facets: zones.map((z) => z.outline),
    undersideAt: (baseMm, p) => baseMm + zonedRiseAt(zones, p),
  };
  const form = roofFormOf(r);
  const gable = form === "gable" ? gableSpec(r) : null;
  if (gable) return {
    facets: [gable.negHalf.poly, gable.posHalf.poly],
    undersideAt(baseMm, p) {
      const s = p.x * gable.u.x + p.y * gable.u.y;
      const half = s <= gable.sMid ? gable.negHalf : gable.posHalf;
      return baseMm + half.rise.x * (p.x - half.low.x) + half.rise.y * (p.y - half.low.y);
    },
  };
  const hip = form === "hip" ? hipPlanes(r) : null;
  if (hip) return {
    facets: hip.faces.map((face) => face.poly),
    undersideAt: (baseMm, p) => baseMm + hip.heightAt(p),
  };
  const plane = roofPlane(r);
  return {
    facets: [r.outline],
    undersideAt: (baseMm, p) => baseMm + (plane ? plane.rise.x * (p.x - plane.low.x) + plane.rise.y * (p.y - plane.low.y) : 0),
  };
}

function roofFacePair(roof: RoofRecord, geometry: RoofFaceGeometry, levelMm: number, p: Vec2): FacePair {
  const underside = geometry.undersideAt(levelMm + roof.baseOffsetMm, p);
  return { underside, top: underside + roof.thicknessMm };
}

/** A roof's underside and top at a plan point, mm above project zero (supports flat, shed, gable, and hip). */
export function roofFaceAt(r: RoofRecord, elements: Elements, p: Vec2): FacePair | null {
  const level = elevationOf(elements, r.levelId);
  return level === null ? null : roofFacePair(r, roofFaceGeometry(r), level, p);
}

interface StoredRoofSurface {
  readonly roof: RoofRecord;
  readonly geometry: RoofFaceGeometry;
  /** The facets with the roof's own openings cut out of them. */
  readonly openFacets: readonly (readonly Vec2[])[];
}

// Revisions reuse untouched immutable records. Levels remain a separate lookup in the caller's elements.
const storedRoofSurfaces = new WeakMap<BimElement, StoredRoofSurface | null>();

function storedRoofSurface(el: BimElement): StoredRoofSurface | null {
  const cached = storedRoofSurfaces.get(el);
  if (cached !== undefined) return cached;
  const roof = asRoof(el);
  let geometry: RoofFaceGeometry | undefined;
  let openFacets: RoofFaceGeometry["facets"] | undefined;
  const surface: StoredRoofSurface | null = roof && {
    roof,
    get geometry() { return geometry ??= roofFaceGeometry(roof); },
    get openFacets() {
      const holes = roof.holes;
      return openFacets ??= holes?.length ? this.geometry.facets.flatMap((facet) => roofBlocks(facet, holes)) : this.geometry.facets;
    },
  };
  storedRoofSurfaces.set(el, surface);
  return surface;
}

/** Roofs offer their faces (`kernel.surface_face`): a wall runs to a roof's underside, sloped or flat; a parapet stands on its top. */
export const ROOF_SURFACE_FACE_ROW: SurfaceFaceRow = {
  kind: ROOF_KIND,
  label: "Roof",
  role: "roof",
  footprint: (el) => {
    const r = storedRoofSurface(el)?.roof;
    return r && r.outline.length >= 3 ? r.outline : null;
  },
  planarFacets(el, _elements, whole) {
    const surface = storedRoofSurface(el);
    if (!surface || surface.roof.outline.length < 3) return null;
    return whole ? surface.geometry.facets : surface.openFacets;
  },
  faceAt(el, elements, p) {
    const surface = storedRoofSurface(el);
    if (!surface) return null;
    const { roof } = surface;
    const level = elevationOf(elements, roof.levelId);
    return level === null ? null : roofFacePair(roof, surface.geometry, level, p);
  },
};

/** Only check a new assignment. An existing reference survives deletion for Coordination to diagnose. */
function slabBindingProblem(key: "architecture.entry_slab" | "architecture.arrival_slab", target: unknown, elements: Elements): string | null {
  if (target === undefined || target === null) return null;
  if (typeof target !== "string" || elements[target]?.kind !== "slab") return `${key} must name an existing floor slab`;
  return null;
}

function stairExemptProblem(key: "architecture.entry_slab_exempt" | "architecture.arrival_slab_exempt", value: unknown): string | null {
  if (value === undefined || value === null || typeof value === "boolean") return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return `${key} must be true, false, or a non-empty exemption reason`;
    if (trimmed.length > 200) return `${key} exemption reason must be at most 200 characters`;
    return null;
  }
  return `${key} must be true, false, or a non-empty exemption reason`;
}

function stairSlabValuesProblem(values: Readonly<Record<string, unknown>> | undefined, elements: Elements): string | null {
  if (!values) return null;
  return slabBindingProblem("architecture.arrival_slab", values["architecture.arrival_slab"], elements)
    ?? slabBindingProblem("architecture.entry_slab", values["architecture.entry_slab"], elements)
    ?? stairExemptProblem("architecture.arrival_slab_exempt", values["architecture.arrival_slab_exempt"])
    ?? stairExemptProblem("architecture.entry_slab_exempt", values["architecture.entry_slab_exempt"]);
}

/** The creation and edit hooks receive elements without display settings. Include both unit systems. */
const lengthWords = (mm: number, round: "nearest" | "up" = "nearest"): string =>
  lengthText(mm, "metric", { round }) + " (" + lengthText(mm, "imperial", { round }) + ")";
const SAY_TREAD = `give the tread depth (${STAIR_TREAD_KEY}, or tread in building.stair), and the run then only sets the direction`;

function stairSizeProblem(values: Readonly<Record<string, unknown>> | undefined): string | null {
  const depth = values?.["architecture.landing_depth_mm"];
  const gap = values?.["architecture.well_gap_mm"];
  if (depth != null && (num(depth) ?? 0) <= 0) return "A stair landing depth must be positive";
  if (gap != null && (num(gap) ?? -1) < 0) return "A stair well gap must be zero or greater";
  const value = values?.[STAIR_TREAD_KEY];
  if (value === undefined || value === null) return null;
  const mm = num(value);
  return mm !== null && mm >= MIN_GIVEN_TREAD_MM ? null : `${STAIR_TREAD_KEY} must be a tread depth of at least ${lengthWords(MIN_GIVEN_TREAD_MM, "up")}`;
}

/** The second flight of an L leaves its landing sideways, so the landing holds the whole width of that flight. */
function landingProblem(s: StairRecord): string | null {
  if (formOf(s) !== "l_shape" || !isShallowLanding(s)) return null;
  return `The landing of an L-shaped stair has to be at least as deep as the stair is wide, because the second flight leaves it sideways: ${lengthWords(s.landingDepthMm ?? 0)} is less than ${lengthWords(s.widthMm)}`;
}

/**
 * A stair at the sizes it was given, or why it can't be drawn at them; nothing is stretched. With a tread given, the
 * run gives the direction and its end is set where the flight ends. Without one, the run is the given size: Flight 1
 * of an L or a U, the whole run of a straight stair with its landing, and the tread is what it leaves each step.
 */
function atGivenSizes(s: StairRecord, geom: StairGeometry): StairRecord | { readonly refused: string } {
  const problem = landingProblem(s);
  if (problem) return { refused: problem };
  const straight = formOf(s) === "straight";
  const single = isSingleFlight(s);
  const { t1, t2 } = flightSplit(s, geom.risers);
  const treads = single ? geom.treads : straight ? t1 + t2 : t1;
  const landing = straight ? (s.landingDepthMm ?? 0) : 0;
  const dx = s.end.x - s.start.x;
  const dy = s.end.y - s.start.y;
  const drawn = Math.hypot(dx, dy);
  if (s.treadMm !== undefined) return { ...s, end: stairEnd(s, geom.risers) };
  if (drawn <= landing) return { refused: `The stair's run, ${lengthWords(drawn)}, leaves no room for its flights beside a landing ${lengthWords(landing)} deep; draw a longer run, or ${SAY_TREAD}` };
  const treadMm = (drawn - landing) / treads;
  // A straight flight may be as shallow as it is drawn; an L or a U asks when the run is too long to be its first flight.
  if (treadMm < RUN_TREAD_MM.min || (!straight && treadMm > RUN_TREAD_MM.max)) {
    return { refused: `The run drawn, ${lengthWords(drawn)}, makes ${treads} treads ${lengthWords(treadMm)} deep, which isn't a stair; draw ${straight ? "the whole run" : "the first flight's run"}, or ${SAY_TREAD}` };
  }
  return { ...s, treadMm: Math.round(treadMm * 1e4) / 1e4 };
}

/** Whether the defaults already draw a stair at the tread its run gives and its landing: it needs no tread of its own. */
function defaultsDraw(s: StairRecord, treadMm: number): boolean {
  const least = isSingleFlight(s) ? STRETCHED_UNDER_MM : DEFAULT_TREAD_MM;
  return treadMm > least - 0.01 && (formOf(s) === "straight" || treadMm < MAX_DEFAULT_TREAD_MM + 0.01) && !isShallowLanding(s);
}

/**
 * A stair's run checked by the rules every stair meets, new or moved, with the risers it has (a count it was given or
 * imported with, else the fewest the height allows): it rises to a level and Flight 2 keeps at least 2 risers. A stair
 * `given` its sizes is drawn at them (`atGivenSizes`). One only clicked, with no size named, has a straight single
 * flight with treads under 240 mm stretched to 280 mm treads (IBC / IRC; L/U stairs size each flight in `stairLayout`).
 */
function checkedStairRun(s: StairRecord, given: boolean, elements: Elements, trackRead?: TrackKindRead): StairRecord | { readonly refused: string } {
  const geom = stairGeometry(s, elements);
  if (!geom) return { refused: "A stair rises to the level above, and this level has none; add a level above or pick the level it rises to" };
  // The resolved rise sets the tread count, including when no top was named.
  trackRead?.(geom.topLevelId, { inferred: s.topLevelId === undefined, baseId: s.levelId, riseMm: geom.heightMm });
  if (s.flight1Risers !== undefined && s.flight1Risers > geom.risers - 2) {
    return { refused: `architecture.flight1_risers (${s.flight1Risers}) must leave at least 2 risers for Flight 2 (total risers: ${geom.risers})` };
  }
  if (!isSingleFlight(s) && geom.risers < 4) return { refused: "Two flights need at least four risers, two per flight" };
  if (given) return atGivenSizes(s, geom);
  if (isSingleFlight(s) && geom.runMm > 0 && geom.treadMm < STRETCHED_UNDER_MM) {
    const k = (geom.treads * DEFAULT_TREAD_MM) / geom.runMm;
    return { ...s, end: { x: Math.round(s.start.x + (s.end.x - s.start.x) * k), y: Math.round(s.start.y + (s.end.y - s.start.y) * k) } };
  }
  return s;
}

/** Why an edit to a saved stair's sizes would be drawn as something else, or null. */
function sizeEditProblem(next: StairRecord, elements: Elements, incoming: Readonly<Record<string, unknown>>): string | null {
  const touches = (...keys: readonly string[]): boolean => keys.some((k) => incoming[k] !== undefined);
  const landing = "architecture.landing_depth_mm";
  // A run drawn at its default tread has no stored depth. Check the resulting flight count
  // on size edits only, so unrelated edits to older stairs stay possible.
  if (touches("architecture.stair_form", landing, "architecture.risers", STAIR_TREAD_KEY) && !isSingleFlight(next)) {
    const total = next.risers ?? stairGeometry(next, elements)?.risers;
    if (total !== undefined && total < 4) return "Two flights need at least four risers, two per flight";
  }
  if (next.treadMm !== undefined) return touches(STAIR_TREAD_KEY, landing, "architecture.stair_form") ? landingProblem(next) : null;
  if (!touches(STAIR_TREAD_KEY, landing) || !isShallowLanding(next)) return null;
  return `This stair has no tread depth of its own, so its landing is drawn at least as deep as the stair is wide, ${lengthWords(next.widthMm)}, not ${lengthWords(next.landingDepthMm ?? 0)}. Set ${STAIR_TREAD_KEY} with it to draw the stair at its given sizes`;
}

export const STAIR_KIND_ROW: ElementKindItem = {
  displaySupplement: stairDisplaySupplement,
  kind: STAIR_KIND,
  label: "Stair",
  nature: "physical",
  play: { fields: ["levelId", "topLevelId", "entrySlabId", "arrivalSlabId", "entryExempt", "arrivalExempt", "start", "end", "widthMm", "risers", "flight1Risers", "form", "turn", "landingDepthMm", "wellGapMm"] },
  newForOlderPeers: true,
  spansLevels: true,
  ifcPredefinedType(el, cls) {
    if (cls.id !== "arch.stair" || cls.source !== "builtin") return null;
    const s = asStair(el);
    if (!s) return null;
    const predefinedType = s.form === "u_shape" ? "HALF_TURN_STAIR" : s.form === "l_shape" ? "QUARTER_TURN_STAIR" : s.landingDepthMm ? "TWO_STRAIGHT_RUN_STAIR" : "STRAIGHT_RUN_STAIR";
    return { entity: "IfcStair", predefinedType };
  },
  shape: {
    fields: [
      { name: "levelId", form: "id" },
      { name: "start", form: "point" },
      { name: "end", form: "point" },
      { name: "widthMm", form: "number" },
      { name: "topLevelId", form: "id", optional: true },
      { name: "risers", form: "number", optional: true },
      { name: "flight1Risers", form: "number", optional: true },
      { name: "form", form: "string", optional: true },
      { name: "turn", form: "string", optional: true },
      { name: "landingDepthMm", form: "number", optional: true },
      { name: "wellGapMm", form: "number", optional: true },
    ],
    points: (el) => { const s = asStair(el); return s ? [s.start, stairEnd(s)] : []; },
  },
  validateValues(el, incoming, elements) {
    const creationOnly = creationOnlyValueRefusal(el, incoming, "stair");
    if (creationOnly) return creationOnly;
    for (const k of Object.keys(incoming)) {
      if (k === "risers") return 'Use "architecture.risers" (not bare "risers") on a stair so geometry updates';
      if (STAIR_FLIGHT1_SHADOW_KEYS.has(k)) return `Use "architecture.flight1_risers" (not "${k}") on a stair to set Flight 1's riser count`;
      if (STAIR_WIDTH_SHADOW_KEYS.has(k)) return `${k} is a geometry field on a stair, not a stored value — set_element_values will not resize it; recreate the stair with the new width`;
    }
    const problem = stairSlabValuesProblem(incoming, elements) ?? stairSizeProblem(incoming);
    if (problem) return problem;
    // Never stored: `make` turns it into the tread the run gives.
    if (incoming[STAIR_TREAD_FROM_RUN_KEY] != null) return `${STAIR_TREAD_FROM_RUN_KEY} is read only when a stair is made. To change the tread, set ${STAIR_TREAD_KEY}`;
    const inRisers = incoming["architecture.risers"];
    if (inRisers !== undefined && inRisers !== null && (typeof inRisers !== "number" || !Number.isFinite(inRisers) || !Number.isInteger(inRisers) || inRisers < 2)) {
      return "architecture.risers must be a whole number of at least 2";
    }
    const inFlight1 = incoming["architecture.flight1_risers"];
    if (inFlight1 !== undefined && inFlight1 !== null && (typeof inFlight1 !== "number" || !Number.isFinite(inFlight1) || !Number.isInteger(inFlight1) || inFlight1 < 2)) {
      return "architecture.flight1_risers must be a whole number of at least 2";
    }
    const raw = el as BimElement & { readonly values?: Readonly<Record<string, ParamValue>> };
    const merged: Record<string, ParamValue> = { ...(raw.values ?? {}) };
    for (const [k, v] of Object.entries(incoming)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    const next = el.kind === STAIR_KIND ? asStair({ ...el, values: merged }) : null;
    if (!next) return null;
    const sizes = sizeEditProblem(next, elements, incoming);
    if (sizes) return sizes;
    if (
      next.flight1Risers !== undefined &&
      (inFlight1 !== undefined || inRisers !== undefined || incoming["architecture.stair_form"] !== undefined || incoming["architecture.landing_depth_mm"] !== undefined)
    ) {
      const twoFlight = next.form === "l_shape" || next.form === "u_shape" || (next.landingDepthMm !== undefined && next.landingDepthMm > 0);
      if (!twoFlight) return "architecture.flight1_risers applies to two-flight stairs (l_shape, u_shape, or straight with a landing)";
      const geom = stairGeometry(next, elements);
      const total = geom?.risers ?? next.risers;
      if (total !== undefined && next.flight1Risers > total - 2) {
        return `architecture.flight1_risers (${next.flight1Risers}) must leave at least 2 risers for Flight 2 (total risers: ${total})`;
      }
    }
    return null;
  },
  create: {
    placements: ["line"],
    make(input, elements, trackRead) {
      if (input.placement.kind !== "line") return { refused: "A stair is drawn as a run: click its foot, then its top" };
      const arrival = input.values?.["architecture.arrival_slab"];
      const entry = input.values?.["architecture.entry_slab"];
      if (typeof arrival === "string") trackRead?.(arrival);
      if (typeof entry === "string") trackRead?.(entry);
      const problem = stairSlabValuesProblem(input.values, elements) ?? stairSizeProblem(input.values);
      if (problem) return { refused: problem };
      const top = typeof input.values?.["architecture.top_level"] === "string" ? String(input.values["architecture.top_level"]) : undefined;
      const rawRisersVal = input.values?.["architecture.risers"];
      const risers = num(rawRisersVal);
      if (rawRisersVal !== undefined && (risers === null || !Number.isInteger(risers) || risers < 2)) {
        return { refused: "architecture.risers must be a whole number of at least 2" };
      }
      const rawFlight1Val = input.values?.["architecture.flight1_risers"];
      const flight1Risers = num(rawFlight1Val);
      if (rawFlight1Val !== undefined && (flight1Risers === null || !Number.isInteger(flight1Risers) || flight1Risers < 2)) {
        return { refused: "architecture.flight1_risers must be a whole number of at least 2" };
      }
      const rawForm = typeof input.values?.["architecture.stair_form"] === "string" ? String(input.values["architecture.stair_form"]).toLowerCase() : undefined;
      const form = rawForm && STAIR_FORM_SET.has(rawForm) ? (rawForm as StairForm) : undefined;
      const rawTurn = typeof input.values?.["architecture.stair_turn"] === "string" ? String(input.values["architecture.stair_turn"]).toLowerCase() : undefined;
      const turn = rawTurn && STAIR_TURN_SET.has(rawTurn) ? (rawTurn as StairTurn) : undefined;
      const landingDepthMm = num(input.values?.["architecture.landing_depth_mm"]);
      const wellGapMm = num(input.values?.["architecture.well_gap_mm"]);
      const twoFlight = form === "l_shape" || form === "u_shape" || (landingDepthMm !== null && landingDepthMm > 0);
      if (flight1Risers !== null && !twoFlight) {
        return { refused: "architecture.flight1_risers applies to two-flight stairs (l_shape, u_shape, or straight with a landing)" };
      }
      const treadMm = num(input.values?.[STAIR_TREAD_KEY]);
      const rawStair: StairRecord = {
        id: input.id,
        kind: STAIR_KIND,
        levelId: input.levelId,
        start: input.placement.start,
        end: input.placement.end,
        widthMm: input.size?.widthMm ?? DEFAULT_STAIR_WIDTH_MM,
        ...(top !== undefined ? { topLevelId: top } : {}),
        ...(risers !== null ? { risers: Math.round(risers) } : {}),
        ...(flight1Risers !== null ? { flight1Risers: Math.round(flight1Risers) } : {}),
        ...(form ? { form } : {}),
        ...(turn ? { turn } : {}),
        ...(landingDepthMm !== null && landingDepthMm > 0 ? { landingDepthMm } : {}),
        ...(wellGapMm !== null && wellGapMm >= 0 ? { wellGapMm } : {}),
        ...(treadMm !== null ? { treadMm } : {}),
      };
      // Naming a tread, saying the run is the size, or a landing the defaults would deepen asks for the stair as given.
      const given = treadMm !== null || input.values?.[STAIR_TREAD_FROM_RUN_KEY] === true || isShallowLanding(rawStair);
      const checked = checkedStairRun(rawStair, given, elements, trackRead);
      if ("refused" in checked) return checked;
      // The tread is kept once, in the values, where it can be read, scheduled and changed.
      const { treadMm: tread, ...stair } = checked;
      const { [STAIR_TREAD_FROM_RUN_KEY]: _fromRun, ...asked } = input.values ?? {};
      const values = { ...asked, ...(tread !== undefined && (treadMm !== null || !defaultsDraw(stair, tread)) ? { [STAIR_TREAD_KEY]: tread } : {}) };
      const lvl = elements[input.levelId];
      const levelName = lvl?.kind === "level" ? lvl.name : input.levelId;
      return { ...stair, id: asElementId(stair.id), ...(Object.keys(values).length > 0 ? { values } : {}), partition: { level: levelName, zone: "*", discipline: "architecture" }, version: 0, authoredRev: {} };
    },
    // A same-level move: the saved stair, whatever it keeps (risers, landing, form, an import's own fields), on a new run,
    // checked by the same rules as a new stair. Only its foot and top change; a stair drawn at its given sizes also
    // takes a new tread when it is given a run of another length.
    relocate(saved, placement, elements, trackRead) {
      if (placement.kind !== "line") return { refused: "A stair moves as a run: give its foot, then its top" };
      const s = asStair(saved);
      if (saved.kind !== STAIR_KIND || !s) return { refused: "This stair's record is missing its run or width, so it can't be moved; draw it again" };
      const { treadMm, ...rest } = s;
      const previous = treadMm !== undefined ? stairGeometry(s, elements)?.runMm : undefined;
      // With automatic risers the shape handles have no level context. After a tread or level edit their
      // span can lag the drawn run. Moving those handles as a pair must not undo the edit.
      const requested = Math.hypot(placement.end.x - placement.start.x, placement.end.y - placement.start.y);
      const sameRun = previous !== undefined && (Math.abs(requested - previous) <= SAME_RUN_MM ||
        (s.risers === undefined && Math.abs(requested - Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y)) <= SAME_RUN_MM));
      const moved: StairRecord = { ...rest, start: placement.start, end: placement.end, ...(treadMm !== undefined && sameRun ? { treadMm } : {}) };
      const stair = checkedStairRun(moved, treadMm !== undefined, elements, trackRead);
      if ("refused" in stair) return stair;
      return { ...saved, start: stair.start, end: stair.end, ...(stair.treadMm !== undefined ? { values: { ...saved.values, [STAIR_TREAD_KEY]: stair.treadMm } } : {}) };
    },
  },
  planGraphics(el, ctx) {
    const s = asStair(el);
    const g = s ? stairGeometry(s, ctx.elements) : null;
    if (!s || !g) return null;
    const isBottom = s.levelId === ctx.levelId;
    const isTop = g.topLevelId === ctx.levelId;
    if (!isBottom && !isTop) return null;
    const z0 = elevationOf(ctx.elements, s.levelId) ?? 0;
    const layout = stairLayout(s, g, z0);
    const out: PlanGraphic[] = [];
    const halfW = s.widthMm / 2;

    const flightAt = (f: StairFlightLayout, d: number, side: number): Vec2 => ({
      x: f.start.x + f.u.x * d + f.n.x * halfW * side,
      y: f.start.y + f.u.y * d + f.n.y * halfW * side,
    });

    // Reflected Ceiling Plan (looking up): draw clean dashed stairwell soffit/opening outline only —
    // never floor-plan treads, floor cut break lines, or UP/DN arrows.
    if (ctx.lookingUp) {
      for (const land of layout.landings) {
        out.push({
          form: "polyline",
          points: [...land.outline],
          closed: true,
          pen: "thin",
          dash: "hidden",
          tone: "halftone",
        });
      }
      for (const f of layout.flights) {
        out.push({
          form: "polyline",
          points: [flightAt(f, 0, 1), flightAt(f, f.runMm, 1), flightAt(f, f.runMm, -1), flightAt(f, 0, -1)],
          closed: true,
          pen: "thin",
          dash: "hidden",
          tone: "halftone",
        });
      }
      return out;
    }

    // 1. Opaque white masks + outer carriage/stringer outlines for landings and flights
    for (const land of layout.landings) {
      out.push({
        form: "polyline",
        points: [...land.outline],
        closed: true,
        pen: "medium",
        fill: "#ffffff",
        ...(isBottom ? { tone: "halftone" as const } : {}),
      });
    }
    for (const [fi, f] of layout.flights.entries()) {
      const halftoneFlight = isBottom && fi > 0;
      out.push({
        form: "polyline",
        points: [flightAt(f, 0, 1), flightAt(f, f.runMm, 1), flightAt(f, f.runMm, -1), flightAt(f, 0, -1)],
        closed: true,
        pen: "medium",
        fill: "#ffffff",
        ...(halftoneFlight ? { tone: "halftone" as const } : {}),
      });
    }

    // 2. Treads (plus AIA angled zigzag cut break on bottom-floor Flight 1)
    const f0 = layout.flights[0];
    const fLast = layout.flights[layout.flights.length - 1];
    if (!f0 || !fLast) throw new Error("This stair has no flight to draw.");
    const multiFlight = layout.flights.length > 1;
    const arrowLen = Math.min(240, f0.treadMm * 0.9);
    const arrowSide = Math.min(0.28, 160 / Math.max(1, halfW));

    for (const [fi, f] of layout.flights.entries()) {
      if (isTop) {
        for (let i = 1; i < f.treads; i++) {
          const d = i * f.treadMm;
          out.push({ form: "line", a: flightAt(f, d, 1), b: flightAt(f, d, -1), pen: "thin" });
        }
      } else if (fi === 0) {
        const cutRatio = multiFlight ? 0.64 : 0.48;
        const cutD = f.runMm * cutRatio;
        const skew = Math.min(halfW * 0.45, f.treadMm * 1.15);
        for (let i = 1; i < f.treads; i++) {
          const d = i * f.treadMm;
          const aboveCut = d > cutD + skew * 0.45;
          out.push({
            form: "line",
            a: flightAt(f, d, 1),
            b: flightAt(f, d, -1),
            pen: "thin",
            ...(aboveCut ? { dash: "hidden" as const, tone: "halftone" as const } : {}),
          });
        }
        // Clean AIA double diagonal stair break line across the flight
        const gap = Math.min(70, f.treadMm * 0.25);
        out.push({ form: "line", a: flightAt(f, cutD - skew - gap, -1.06), b: flightAt(f, cutD + skew - gap, 1.06), pen: "medium" });
        out.push({ form: "line", a: flightAt(f, cutD - skew + gap, -1.06), b: flightAt(f, cutD + skew + gap, 1.06), pen: "medium" });
      } else {
        for (let i = 1; i < f.treads; i++) {
          const d = i * f.treadMm;
          out.push({ form: "line", a: flightAt(f, d, 1), b: flightAt(f, d, -1), pen: "thin", dash: "hidden", tone: "halftone" });
        }
      }
    }

    // 3. Continuous walk centerline + V arrowhead + white-haloed UP / DN label
    if (isTop) {
      // Walk path drawn from top of last flight back down to bottom of first flight
      const rev = [...layout.walkPath].reverse();
      if (rev.length >= 2) {
        const tipD = f0.treadMm * 0.35;
        const startD = fLast.runMm - fLast.treadMm * 0.35;
        rev[0] = flightAt(fLast, startD, 0);
        rev[rev.length - 1] = flightAt(f0, tipD, 0);
        const [a, b] = rev;
        if (a && b && rev.length === 2) out.push({ form: "line", a, b, pen: "thin" });
        else out.push({ form: "polyline", points: rev, closed: false, pen: "thin" });
        out.push({ form: "line", a: flightAt(f0, tipD + arrowLen, arrowSide), b: flightAt(f0, tipD, 0), pen: "medium" });
        out.push({ form: "line", a: flightAt(f0, tipD + arrowLen, -arrowSide), b: flightAt(f0, tipD, 0), pen: "medium" });
      }
      const lblD = Math.max(fLast.treadMm * 1.4, fLast.runMm - fLast.treadMm * 2.1);
      const hw = Math.min(260, fLast.treadMm * 0.95);
      const hh = Math.min(0.45, 220 / Math.max(1, halfW));
      out.push({ form: "polyline", points: [flightAt(fLast, lblD - hw, -hh), flightAt(fLast, lblD + hw, -hh), flightAt(fLast, lblD + hw, hh), flightAt(fLast, lblD - hw, hh)], closed: true, pen: "none", fill: "#ffffff" });
      out.push({ form: "text", at: flightAt(fLast, lblD, -0.14), text: "DN", heightMm: 2.2, rotationDeg: 0, anchor: "middle" });
      return out;
    }

    const fwd = [...layout.walkPath];
    if (fwd.length >= 2) {
      const startD = f0.treadMm * 0.4;
      const tipD = fLast.runMm - fLast.treadMm * 0.25;
      fwd[0] = flightAt(f0, startD, 0);
      fwd[fwd.length - 1] = flightAt(fLast, tipD, 0);
      const [a, b] = fwd;
      if (a && b && fwd.length === 2) out.push({ form: "line", a, b, pen: "thin" });
      else out.push({ form: "polyline", points: fwd, closed: false, pen: "thin" });
      out.push({ form: "line", a: flightAt(fLast, tipD - arrowLen, arrowSide), b: flightAt(fLast, tipD, 0), pen: "medium" });
      out.push({ form: "line", a: flightAt(fLast, tipD - arrowLen, -arrowSide), b: flightAt(fLast, tipD, 0), pen: "medium" });
    }
    const lblD = Math.min(f0.runMm * 0.32, f0.treadMm * 1.8);
    const hw = Math.min(260, f0.treadMm * 0.95);
    const hh = Math.min(0.45, 220 / Math.max(1, halfW));
    out.push({ form: "polyline", points: [flightAt(f0, lblD - hw, -hh), flightAt(f0, lblD + hw, -hh), flightAt(f0, lblD + hw, hh), flightAt(f0, lblD - hw, hh)], closed: true, pen: "none", fill: "#ffffff" });
    out.push({ form: "text", at: flightAt(f0, lblD, -0.14), text: "UP", heightMm: 2.2, rotationDeg: 0, anchor: "middle" });
    return out;
  },
  solid(el, ctx) {
    const s = asStair(el);
    const g = s ? stairGeometry(s, ctx.elements) : null;
    if (!s || !g) return null;
    const z0 = elevationOf(ctx.elements, s.levelId) ?? ctx.floorMm;
    const layout = stairLayout(s, g, z0);
    const waistMm = 215;
    const blocks: Array<{ readonly outline: readonly Vec2[]; readonly z0: number; readonly z1: number }> = [];
    for (const f of layout.flights) {
      for (let i = 0; i < f.treads; i++) {
        const { outline, zTop } = stairTread(f, i);
        blocks.push({ outline, z0: Math.max(f.z0, zTop - waistMm), z1: zTop });
      }
    }
    for (const land of layout.landings) {
      blocks.push({ outline: land.outline, z0: land.zBot, z1: land.zTop });
    }
    const shape: KindSolidShape = { form: "prisms", blocks, category: "structure", role: "architecture" };
    return shape;
  },
  sectionGraphics(el, ctx) {
    const s = asStair(el);
    if (!s) return null;
    const g = stairGeometry(s, ctx.elements);
    if (!g) return null;
    const baseLvl = ctx.elements[s.levelId];
    const z0 = baseLvl?.kind === "level" ? baseLvl.elevationMm : ctx.floorMm;
    const layout = stairLayout(s, g, z0);
    const halfW = s.widthMm / 2;
    const waistMm = 215;
    const addP = (a: Vec2, v: Vec2, k = 1): Vec2 => ({ x: a.x + v.x * k, y: a.y + v.y * k });
    const projU = (q: Vec2): number => (q.x - ctx.cutStart.x) * ctx.axis.x + (q.y - ctx.cutStart.y) * ctx.axis.y;
    const projDepth = (q: Vec2): number => (q.x - ctx.cutStart.x) * ctx.look.x + (q.y - ctx.cutStart.y) * ctx.look.y;
    const out: SectionGraphic[] = [];

    for (const land of layout.landings) {
      const ds = land.outline.map(projDepth);
      if (Math.max(...ds) < -50 || Math.min(...ds) > ctx.depthMm + 50) continue;
      const us = land.outline.map(projU);
      const u0 = Math.min(...us);
      const u1 = Math.max(...us);
      const depthMm = ds.reduce((a, b) => a + b, 0) / ds.length;
      const rect: Vec2[] = [{ x: u0, y: land.zBot }, { x: u1, y: land.zBot }, { x: u1, y: land.zTop }, { x: u0, y: land.zTop }];
      out.push(
        { depthMm, graphic: { form: "polyline", points: rect, closed: true, pen: "thin", fill: "#ffffff" } },
        { depthMm, graphic: { form: "line", a: { x: u0, y: land.zTop + 915 }, b: { x: u1, y: land.zTop + 915 }, pen: "thin" } },
        { depthMm, graphic: { form: "line", a: { x: u0, y: land.zTop }, b: { x: u0, y: land.zTop + 915 }, pen: "thin" } },
        { depthMm, graphic: { form: "line", a: { x: u1, y: land.zTop }, b: { x: u1, y: land.zTop + 915 }, pen: "thin" } },
      );
    }

    for (const f of layout.flights) {
      const fEnd = addP(f.start, f.u, f.runMm);
      const corners = [addP(f.start, f.n, halfW), addP(f.start, f.n, -halfW), addP(fEnd, f.n, halfW), addP(fEnd, f.n, -halfW)];
      const ds = corners.map(projDepth);
      if (Math.max(...ds) < -50 || Math.min(...ds) > ctx.depthMm + 50) continue;
      const depthMm = ds.reduce((a, b) => a + b, 0) / ds.length;
      const parallel = Math.abs(f.u.x * ctx.axis.x + f.u.y * ctx.axis.y) > 0.35;
      if (parallel) {
        const pts: Vec2[] = [];
        const uStart = projU(f.start);
        const uEnd = projU(fEnd);
        const uDir = uEnd >= uStart ? 1 : -1;
        pts.push({ x: uStart, y: f.z0 });
        for (let i = 0; i < f.treads; i++) {
          const uA = projU(addP(f.start, f.u, i * f.treadMm));
          const uB = projU(addP(f.start, f.u, (i + 1) * f.treadMm));
          const zStep = f.z0 + (i + 1) * f.riserMm;
          pts.push({ x: uA, y: zStep }, { x: uB, y: zStep });
        }
        pts.push({ x: uEnd, y: f.z1 }, { x: uEnd, y: Math.max(f.z0, f.z1 - waistMm) });
        const soffitShift = Math.min(Math.abs(uEnd - uStart) * 0.2, waistMm * 0.9) * uDir;
        pts.push({ x: uStart + soffitShift, y: f.z0 });
        out.push(
          { depthMm, graphic: { form: "polyline", points: pts, closed: true, pen: "thin", fill: "#ffffff" } },
          { depthMm, graphic: { form: "line", a: { x: uStart, y: f.z0 + 915 }, b: { x: uEnd, y: f.z1 + 915 }, pen: "thin" } },
          { depthMm, graphic: { form: "line", a: { x: uStart, y: f.z0 }, b: { x: uStart, y: f.z0 + 915 }, pen: "thin" } },
          { depthMm, graphic: { form: "line", a: { x: uEnd, y: f.z1 }, b: { x: uEnd, y: f.z1 + 915 }, pen: "thin" } },
        );
      } else {
        const us = corners.map(projU);
        const u0 = Math.min(...us);
        const u1 = Math.max(...us);
        const rect: Vec2[] = [{ x: u0, y: f.z0 }, { x: u1, y: f.z0 }, { x: u1, y: f.z1 }, { x: u0, y: f.z1 }];
        out.push({ depthMm, graphic: { form: "polyline", points: rect, closed: true, pen: "thin", fill: "#ffffff" } });
        for (let i = 1; i < f.risers; i++) {
          const z = f.z0 + i * f.riserMm;
          out.push({ depthMm, graphic: { form: "line", a: { x: u0, y: z }, b: { x: u1, y: z }, pen: "thin" } });
        }
        out.push(
          { depthMm, graphic: { form: "line", a: { x: u0, y: f.z1 }, b: { x: u0, y: f.z1 + 915 }, pen: "thin" } },
          { depthMm, graphic: { form: "line", a: { x: u1, y: f.z1 }, b: { x: u1, y: f.z1 + 915 }, pen: "thin" } },
          { depthMm, graphic: { form: "line", a: { x: u0, y: f.z1 + 915 }, b: { x: u1, y: f.z1 + 915 }, pen: "thin" } },
        );
      }
    }
    return out;
  },
};
