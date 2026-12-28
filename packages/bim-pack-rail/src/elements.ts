import { geometryAt } from "@permitzip/bim-kernel";
import { readAsset, mastDetails, signalDetails, turnoutDetails } from "./asset-settings";
import { z } from "zod";
import { readWireSettings, wireParameters } from "./wire-settings";
import {
  aabbOf,
  asElementId,
  evaluateHorizontal2d,
  evaluateAlignmentFrame,
  type ModelElementBase,
  type KindSolidShape,
  type Level,
  type Point3,
  type Vec2,
} from "@permitzip/bim-kernel";
import {
  alignment3dLengthMm,
  completeSolidSweeps,
  kindRowOf,
  isMeshOnlyBody,
  mergeImportMeshes,
  sweepSectionAlongAlignment,
  singlePrismMesh,
  sweptDiskArcs,
  sweptDiskPathLengthMm,
  type Alignment3dSpec,
  type BimElement,
  type ClassSolidsRow,
  type ElementKindItem,
  type ImportProduct,
  type ImportRuleContext,
  type ImportRuleDef,
  type PackClass,
  type SweptDiskPath,
} from "@permitzip/bim-pack/runtime";
import { RAIL_CLASS, RAIL_KIND, RAIL_PARAM } from "./ids";

// Keep opt-in kinds out of the closed built-in kind union. Commands must
// construct a complete pack record before handing it to model storage.
type RailRecord =
  | RailSleeperRecord
  | RailTrackCorridorRecord
  | RailTurnoutRecord
  | RailOleStructureRecord
  | RailOleWireRecord
  | RailSignalingAssetRecord
  | RailClearanceEnvelopeRecord;

export function storedRailElement(record: RailRecord): BimElement {
  const stored: ModelElementBase & { readonly kind: string } = record;
  return stored as BimElement;
}

export interface RailAssetMetadata {
  readonly assetId?: string;
  readonly uniclassCode?: string;
  readonly elrCode?: string;
  readonly trackId?: string;
  readonly designLifeYears?: number;
  readonly requireAssetData?: boolean;
}

export interface RailLinearPlacementSpec {
  readonly alignmentId: string;
  readonly distanceAlongMm: number;
  readonly offsetLateralMm?: number;
  readonly offsetVerticalMm?: number;
}

export interface RailStoredMesh {
  readonly positionsMm: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

export type RailProfileCode = "UIC60" | "54E1" | "115RE" | "136RE" | "BS113A" | "60E2";
export type TrackFormKind = "ballasted" | "slab" | "embedded";

export interface RailTrackCorridorSpec {
  readonly name: string;
  readonly alignmentId?: string;
  readonly startDistanceMm: number;
  readonly endDistanceMm: number;
  readonly gaugeMm: number;
  readonly railProfile: RailProfileCode;
  readonly trackForm: TrackFormKind;
  readonly designSpeedKmh: number;
  readonly maxCantDeficiencyMm?: number;
  readonly sleeperSpacingMm?: number;
  readonly stepMm?: number;
  readonly ballastDepthMm?: number;
  readonly ballastTopWidthMm?: number;
  readonly ballastSlopeRatio?: number;
  readonly trackLengthM: number;
  readonly railSteelKg: number;
  readonly sleeperCount: number;
  readonly ballastVolumeM3: number;
  readonly profileStations?: readonly { readonly distanceAlongMm: number; readonly outer: readonly Vec2[] }[];
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

/** One explicitly classified occurrence, independent of any estimated
 * sleeper count on a track corridor. Preserve its body without deriving a
 * running length, gauge, steel mass or spacing from the bounding box. */
export interface RailSleeperRecord extends ModelElementBase {
  readonly kind: typeof RAIL_KIND.sleeper;
  readonly levelId: string;
  readonly classId: typeof RAIL_CLASS.trackElement;
  readonly railSleeper: { readonly name: string; readonly xMm: number; readonly yMm: number; readonly mesh: RailStoredMesh };
}

export function decodeRailSleeper(el: object | undefined): RailSleeperRecord | null {
  const r = el as Partial<RailSleeperRecord> | undefined;
  return r?.kind === RAIL_KIND.sleeper && r.railSleeper ? r as RailSleeperRecord : null;
}

export interface RailTrackCorridorRecord extends ModelElementBase {
  readonly kind: typeof RAIL_KIND.trackCorridor;
  readonly levelId: string;
  readonly classId: string;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railTrack: RailTrackCorridorSpec;
}

export interface RailTurnoutSpec {
  readonly mark: string;
  readonly turnoutType: "simple" | "crossover" | "diamond" | "slip";
  readonly hand: "left" | "right" | "symmetrical";
  readonly frogRatio: string;
  readonly divergingRadiusMm: number;
  readonly lengthMm: number;
  readonly switchBladeLengthMm?: number;
  readonly maxDivergingSpeedKmh?: number;
  readonly branchAlignmentId?: string;
  readonly linearPlacement?: RailLinearPlacementSpec;
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly headingRad?: number;
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailTurnoutRecord extends ModelElementBase {
  readonly kind: typeof RAIL_KIND.turnout;
  readonly levelId: string;
  readonly classId: typeof RAIL_CLASS.turnout;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railTurnout: RailTurnoutSpec;
}

export interface RailOleStructureSpec {
  readonly mark: string;
  readonly structureType: "single_mast" | "twin_cantilever" | "portal" | "headspan" | "bridge_mount";
  readonly voltageKv: number;
  readonly mastHeightMm: number;
  readonly cantileverArmMm?: number;
  readonly foundationType?: "piled" | "pad" | "bridge_anchor";
  readonly linearPlacement?: RailLinearPlacementSpec;
  readonly xMm: number;
  readonly yMm: number;
  readonly baseZMm: number;
  readonly mastWidthMm?: number;
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailOleStructureRecord extends ModelElementBase {
  readonly kind: typeof RAIL_KIND.oleStructure;
  readonly levelId: string;
  readonly classId: typeof RAIL_CLASS.oleStructure;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railOle: RailOleStructureSpec;
}

export const DROPPER_RADIUS_MM = 3;

/** The wire schedule covers the contact and messenger runs. Droppers are separate fittings. */
export function oleWireLengthM(paths: readonly SweptDiskPath[]): number {
  const lengthMm = paths.reduce((sum, path) => sum + sweptDiskPathLengthMm(path), 0);
  return Math.round(lengthMm / 10) / 100;
}

// IFC export removes redundant collinear vertices. A dropper can therefore meet
// the middle of a run segment. Index contiguous spans once for all fittings.
interface WireContact {
  min: Point3;
  max: Point3;
  touches(p: Point3): boolean;
}

function wireContact(path: SweptDiskPath): WireContact {
  // Each coordinate is rounded to 0.01 mm at export.
  const tolerance = 0.02;
  const points = path.pointsMm;
  const arcs = sweptDiskArcs(path);
  const spans: WireContact[] = [];
  let next = 0;
  const end = points.length - (path.closed ? 0 : 1);
  for (let i = 0; i < end;) {
    const arc = arcs[next];
    if (arc && arc.start === i) {
      // Bound the entire finite arc, including extrema between display samples.
      const bounds = [arc.at(0), arc.at(arc.sweepRad)];
      arc.extrema(p => bounds.push(p));
      spans.push({ ...aabbOf(bounds), touches: p => arc.distanceTo(p) <= tolerance });
      i = arc.end;
      next++;
      continue;
    }
    const a = geometryAt(points, i), b = geometryAt(points, (i + 1) % points.length);
    const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z;
    const length2 = x * x + y * y + z * z;
    spans.push({
      ...aabbOf([a, b]),
      touches(p) {
        const dx = p.x - a.x, dy = p.y - a.y, dz = p.z - a.z;
        const t = length2 ? Math.max(0, Math.min(1, (dx * x + dy * y + dz * z) / length2)) : 0;
        return Math.hypot(dx - t * x, dy - t * y, dz - t * z) <= tolerance;
      },
    });
    i++;
  }
  function tree(start: number, stop: number): WireContact {
    if (stop - start === 1) return geometryAt(spans, start);
    const mid = Math.floor((start + stop) / 2);
    const left = tree(start, mid);
    const right = tree(mid, stop);
    const { min, max } = aabbOf([left.min, left.max, right.min, right.max]);
    return {
      min, max,
      touches: (p) => p.x >= min.x - tolerance && p.x <= max.x + tolerance &&
        p.y >= min.y - tolerance && p.y <= max.y + tolerance &&
        p.z >= min.z - tolerance && p.z <= max.z + tolerance &&
        (left.touches(p) || right.touches(p)),
    };
  }
  return tree(0, spans.length);
}

// IFC representation items are unordered. Only separate droppers for the pack's
// two-wire profile (wire diameters >= 8 mm and straight 6 mm droppers).
function importedWireRuns(paths: readonly SweptDiskPath[]): readonly SweptDiskPath[] {
  if (paths.length <= 2) return paths;
  const runs = paths.filter((p) => p.radiusMm >= 4);
  if (runs.length !== 2 || runs.some(p => p.pointsMm.length < 2) || !paths.every((p) => p.radiusMm >= 4 ||
    (Math.abs(p.radiusMm - DROPPER_RADIUS_MM) < 1e-6 && p.pointsMm.length === 2))) return paths;
  const first = wireContact(geometryAt(runs, 0));
  const second = wireContact(geometryAt(runs, 1));
  return paths.filter((path) => {
    if (path.radiusMm >= 4) return true;
    // The complete profile check above guarantees exactly two endpoints.
    const a = geometryAt(path.pointsMm, 0), b = geometryAt(path.pointsMm, 1);
    return !((first.touches(a) && second.touches(b)) || (first.touches(b) && second.touches(a)));
  });
}

export interface RailOleWireSpec {
  readonly name: string;
  readonly alignmentId?: string;
  readonly startDistanceMm: number;
  readonly endDistanceMm: number;
  readonly contactHeightMm?: number;
  readonly systemHeightMm?: number;
  readonly staggerMm?: number;
  readonly maxStaggerMm?: number;
  readonly minContactHeightMm?: number;
  readonly maxContactHeightMm?: number;
  readonly mastSpacingMm?: number;
  readonly dropperSpacingMm?: number;
  readonly catenarySagMm?: number;
  readonly contactWireDiameterMm?: number;
  readonly catenaryWireDiameterMm?: number;
  readonly wireLengthM: number;
  readonly paths: readonly SweptDiskPath[];
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailOleWireRecord extends ModelElementBase {
  readonly kind: typeof RAIL_KIND.oleWire;
  readonly levelId: string;
  readonly classId: string;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railWire: RailOleWireSpec;
}

export const signalingCategorySchema = z.enum(["signal", "etcs_balise", "axle_counter", "aws_tpws", "lineside_cabinet", "telecom_mast"]);
export type SignalingAssetCategory = z.infer<typeof signalingCategorySchema>;

/** Authoring and IFC input must agree on which categories share a class. */
export const signalingClass = {
  signal: RAIL_CLASS.signal,
  etcs_balise: RAIL_CLASS.sensor,
  axle_counter: RAIL_CLASS.sensor,
  aws_tpws: RAIL_CLASS.sensor,
  lineside_cabinet: RAIL_CLASS.commsAppliance,
  telecom_mast: RAIL_CLASS.commsAppliance,
} as const satisfies Record<SignalingAssetCategory, string>;

export interface RailSignalingAssetSpec {
  readonly mark: string;
  readonly category: SignalingAssetCategory;
  readonly aspectOrModel?: string;
  readonly linearPlacement?: RailLinearPlacementSpec;
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailSignalingAssetRecord extends ModelElementBase {
  readonly kind: typeof RAIL_KIND.signalingAsset;
  readonly levelId: string;
  readonly classId: string;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railSignal: RailSignalingAssetSpec;
}

export interface RailClearanceEnvelopeSpec {
  readonly name: string;
  readonly alignmentId: string;
  readonly startDistanceMm: number;
  readonly endDistanceMm: number;
  readonly gaugeStandard: "UIC_GC" | "UK_W12" | "UK_W10" | "HS_GAUGE" | "CUSTOM";
  /** Static kinematic half-width at vehicle body waist (mm). */
  readonly halfWidthMm: number;
  /** Maximum vehicle height above rail level (mm). */
  readonly heightMm: number;
  /** Vehicle bogie-center wheelbase (mm) used to compute curve versine throw `v = L^2 / (8 R)`. */
  readonly bogieCentersMm: number;
  /** Extra dynamic lateral sway & pantograph/structure margin (mm). */
  readonly lateralMarginMm: number;
  /** Extra vertical clearance margin above static envelope (mm). */
  readonly verticalMarginMm: number;
  /** Sample interval along alignment for swept envelope and clash checks (mm). */
  readonly stepMm?: number;
  readonly mesh?: RailStoredMesh;
  readonly meta?: RailAssetMetadata;
}

export interface RailClearanceEnvelopeRecord extends ModelElementBase {
  readonly kind: typeof RAIL_KIND.clearanceEnvelope;
  readonly levelId: string;
  readonly classId: typeof RAIL_CLASS.clearanceEnvelope;
  readonly values: Readonly<Record<string, number | string | boolean>>;
  readonly railEnvelope: RailClearanceEnvelopeSpec;
}

export const RAIL_MASS_KG_PER_M: Readonly<Record<RailProfileCode, number>> = {
  UIC60: 60.21,
  "60E2": 60.03,
  "54E1": 54.77,
  "115RE": 56.9,
  "136RE": 67.6,
  BS113A: 56.39,
};

/** Shared by native authoring and schedule readback. Steel uses the displayed
 * two-decimal length of the pair. Sleeper spacing uses the unrounded span. */
export function trackQuantities(spanMm: number, profile: RailProfileCode, form: TrackFormKind, spacingMm: number) {
  const trackLengthM = Math.round((spanMm / 1000) * 100) / 100;
  return {
    trackLengthM,
    railSteelKg: Math.round(trackLengthM * 2 * RAIL_MASS_KG_PER_M[profile] * 10) / 10,
    sleeperCount: form === "ballasted" ? Math.ceil(spanMm / spacingMm) : 0,
  };
}

/** Resolve the same registered alignment the provider exports, independent of record layout. */
export function findAlignmentSpec(
  elements: Readonly<Record<string, BimElement>>,
  alignmentId: string | undefined,
): Alignment3dSpec | null {
  if (!alignmentId) return null;
  const el = elements[alignmentId];
  if (!el) return null;
  const spec = kindRowOf(el.kind)?.ifcAlignment?.(el)?.alignment;
  return spec?.horizontal.length ? spec : null;
}

export function decodeRailTrackCorridor(el: object | undefined): RailTrackCorridorRecord | null {
  const r = el as Partial<RailTrackCorridorRecord> | undefined;
  return r && r.kind === RAIL_KIND.trackCorridor && r.railTrack ? (r as RailTrackCorridorRecord) : null;
}

export function decodeRailTurnout(el: object | undefined): RailTurnoutRecord | null {
  const r = el as Partial<RailTurnoutRecord> | undefined;
  return r && r.kind === RAIL_KIND.turnout && r.railTurnout ? (r as RailTurnoutRecord) : null;
}

export function decodeRailOleStructure(el: object | undefined): RailOleStructureRecord | null {
  const r = el as Partial<RailOleStructureRecord> | undefined;
  return r && r.kind === RAIL_KIND.oleStructure && r.railOle ? (r as RailOleStructureRecord) : null;
}

export function decodeRailOleWire(el: object | undefined): RailOleWireRecord | null {
  const r = el as Partial<RailOleWireRecord> | undefined;
  return r && r.kind === RAIL_KIND.oleWire && r.railWire ? (r as RailOleWireRecord) : null;
}

export function decodeRailSignalingAsset(el: object | undefined): RailSignalingAssetRecord | null {
  const r = el as Partial<RailSignalingAssetRecord> | undefined;
  return r && r.kind === RAIL_KIND.signalingAsset && r.railSignal ? (r as RailSignalingAssetRecord) : null;
}

export function decodeRailClearanceEnvelope(el: object | undefined): RailClearanceEnvelopeRecord | null {
  const r = el as Partial<RailClearanceEnvelopeRecord> | undefined;
  return r && r.kind === RAIL_KIND.clearanceEnvelope && r.railEnvelope ? (r as RailClearanceEnvelopeRecord) : null;
}

/** Computes dynamic curve versine throw `v = L^2 / (8 |R|)` in mm for a given wheelbase and radius. */
export function computeCurveVersineMm(bogieCentersMm: number, radiusMm: number): number {
  if (!Number.isFinite(radiusMm) || Math.abs(radiusMm) < 1) return 0;
  return (bogieCentersMm * bogieCentersMm) / (8 * Math.abs(radiusMm));
}

/** Local track dimensions in mm, shared by the swept geometry and the clearance rule. */
export function kinematicGaugeSection(
  spec: RailClearanceEnvelopeSpec,
  alignment: Alignment3dSpec,
  distanceAlongMm: number,
) {
  const h = evaluateHorizontal2d(alignment.horizontal, distanceAlongMm);
  const absK = Math.abs(h.curvaturePerMm);
  const radiusMm = absK > 1e-11 ? 1 / absK : Infinity;
  const versineMm = Number.isFinite(radiusMm) ? computeCurveVersineMm(spec.bogieCentersMm, radiusMm) : 0;
  const hw = spec.halfWidthMm + versineMm + spec.lateralMarginMm;
  const topZ = spec.heightMm + spec.verticalMarginMm;
  return { hw, topZ, versineMm, roofChamferW: hw * 0.72, shoulderZ: topZ * 0.78, baseZ: 100 };
}

/** Builds a kinematic cross-section polygon in local track `(lateral, vertical)` mm at station `s`. */
export function buildKinematicGaugePolygon(
  spec: RailClearanceEnvelopeSpec,
  alignment: Alignment3dSpec,
  distanceAlongMm: number,
): readonly Vec2[] {
  const { hw, topZ, roofChamferW, shoulderZ, baseZ } = kinematicGaugeSection(spec, alignment, distanceAlongMm);
  return [
    { x: -hw, y: baseZ },
    { x: hw, y: baseZ },
    { x: hw, y: shoulderZ },
    { x: roofChamferW, y: topZ },
    { x: -roofChamferW, y: topZ },
    { x: -hw, y: shoulderZ },
  ];
}

export const clearanceSettings = z.object({
  gaugeStandard: z.enum(["UIC_GC", "UK_W12", "UK_W10", "HS_GAUGE", "CUSTOM"]),
  halfWidthMm: z.number().finite().min(1000).max(2500),
  heightMm: z.number().finite().min(3000).max(6000),
  bogieCentersMm: z.number().finite().min(8000).max(26_000),
  lateralMarginMm: z.number().finite().min(0).max(500),
  verticalMarginMm: z.number().finite().min(0).max(500),
  stepMm: z.number().finite().min(1000).max(15_000),
});

export function buildClearanceMesh(spec: RailClearanceEnvelopeSpec, alignment: Alignment3dSpec) {
  const stepMm = spec.stepMm ?? 5000;
  const count = Math.max(2, Math.ceil((spec.endDistanceMm - spec.startDistanceMm) / stepMm) + 1);
  if (!Number.isFinite(count) || count > 100_000) return null;
  const stations = Array.from({ length: count }, (_, i) => {
    const s = spec.startDistanceMm + ((spec.endDistanceMm - spec.startDistanceMm) * i) / (count - 1);
    return { distanceAlongMm: s, outer: buildKinematicGaugePolygon(spec, alignment, s) };
  });
  return sweepSectionAlongAlignment(alignment, stations, { stepMm, cantMode: "follow" });
}

function appendMesh(
  accPos: number[],
  accIdx: number[],
  positionsMm: readonly number[],
  indices: readonly number[],
): void {
  const base = accPos.length / 3;
  for (let i = 0; i < positionsMm.length; i++) accPos.push(geometryAt(positionsMm, i));
  for (let i = 0; i < indices.length; i++) accIdx.push(geometryAt(indices, i) + base);
}

type TrackDimensions = Required<Pick<RailTrackCorridorSpec, "trackForm" | "gaugeMm" | "startDistanceMm" | "endDistanceMm" |
  "ballastDepthMm" | "ballastTopWidthMm" | "ballastSlopeRatio" | "stepMm">>;

export function ballastQuantity(d: TrackDimensions, trackLengthM: number) {
  const section = (d.ballastTopWidthMm + d.ballastDepthMm * d.ballastSlopeRatio) * d.ballastDepthMm / 1e6;
  return d.trackForm === "ballasted" ? Math.round(section * trackLengthM * 100) / 100 : 0;
}

export function trackBody(d: TrackDimensions, alignment: Alignment3dSpec) {
  if (!(d.stepMm >= 1000 && d.stepMm <= 20_000)) return null;
  // Sweep the track bed and both rail heads as one indivisible body.
  const halfTop = d.ballastTopWidthMm / 2;
  const bedDepth = d.trackForm === "slab" ? 300 : d.ballastDepthMm;
  const halfBot = d.trackForm === "slab" ? halfTop : halfTop + bedDepth * d.ballastSlopeRatio;
  const bedTopY = d.trackForm === "slab" ? -180 : -220;
  const bedBotY = bedTopY - bedDepth;
  const bedOutline: Vec2[] = [
    { x: -halfBot, y: bedBotY },
    { x: halfBot, y: bedBotY },
    { x: halfTop, y: bedTopY },
    { x: -halfTop, y: bedTopY },
  ];
  const profileStations = [
    { distanceAlongMm: d.startDistanceMm, outer: bedOutline },
    { distanceAlongMm: d.endDistanceMm, outer: bedOutline },
  ];

  // Sweep ballast/slab prism + left & right canted rail bars in one unified corridor mesh.
  const accPos: number[] = [];
  const accIdx: number[] = [];
  const parts = [profileStations];
  const halfGauge = d.gaugeMm / 2 + 35; // rail centerline offset from track CL
  const railW = 72;
  const railH = 172;
  for (const side of [-1, 1]) {
    const cx = side * halfGauge;
    const railProfile: Vec2[] = [
      { x: cx - railW / 2, y: -railH },
      { x: cx + railW / 2, y: -railH },
      { x: cx + railW / 2, y: 0 },
      { x: cx - railW / 2, y: 0 },
    ];
    parts.push([
      { distanceAlongMm: d.startDistanceMm, outer: railProfile },
      { distanceAlongMm: d.endDistanceMm, outer: railProfile },
    ]);
  }
  for (const stations of parts) {
    const part = sweepSectionAlongAlignment(alignment, stations, { stepMm: d.stepMm, cantMode: "follow" });
    if (!part) return null;
    appendMesh(accPos, accIdx, part.positionsMm, part.indices);
  }
  return { profileStations, mesh: { positionsMm: accPos, indices: accIdx } };
}

function trackCorridorSolidShape(rec: RailTrackCorridorRecord, elements: Readonly<Record<string, BimElement>>): KindSolidShape | null {
  const t = rec.railTrack;
  if (t.mesh && t.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: t.mesh.positionsMm, indices: t.mesh.indices, category: "structure", role: "architecture" };
  }
  const alignment = findAlignmentSpec(elements, t.alignmentId);
  // Legacy profileStations describe only the bed. Never substitute them for both rails.
  if (!alignment || t.ballastDepthMm === undefined || t.ballastTopWidthMm === undefined || t.ballastSlopeRatio === undefined) return null;
  const body = trackBody({ ...t, ballastDepthMm: t.ballastDepthMm, ballastTopWidthMm: t.ballastTopWidthMm,
    ballastSlopeRatio: t.ballastSlopeRatio, stepMm: t.stepMm ?? 5000 }, alignment);
  return body ? { form: "mesh", ...body.mesh, category: "structure", role: "architecture" } : null;
}

function turnoutSolidShape(rec: RailTurnoutRecord): KindSolidShape {
  const t = rec.railTurnout;
  if (t.mesh && t.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: t.mesh.positionsMm, indices: t.mesh.indices, category: "structure", role: "equipment" };
  }
  const cos = Math.cos(t.headingRad ?? 0);
  const sin = Math.sin(t.headingRad ?? 0);
  const hw = 1800;
  const len = Math.max(4000, t.lengthMm);
  const pts: Vec2[] = [
    { x: t.xMm - sin * hw, y: t.yMm + cos * hw },
    { x: t.xMm + cos * len - sin * (hw * 1.4), y: t.yMm + sin * len + cos * (hw * 1.4) },
    { x: t.xMm + cos * len + sin * (hw * 1.4), y: t.yMm + sin * len - cos * (hw * 1.4) },
    { x: t.xMm + sin * hw, y: t.yMm - cos * hw },
  ];
  return { form: "prism", outline: pts, z0: t.zMm - 250, z1: t.zMm + 175, category: "structure", role: "equipment" };
}

function oleStructureSolidShape(rec: RailOleStructureRecord): KindSolidShape {
  const o = rec.railOle;
  if (o.mesh && o.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: o.mesh.positionsMm, indices: o.mesh.indices, category: "structure", role: "equipment" };
  }
  const hw = (o.mastWidthMm ?? 320) / 2;
  return {
    form: "prism",
    outline: [
      { x: o.xMm - hw, y: o.yMm - hw },
      { x: o.xMm + hw, y: o.yMm - hw },
      { x: o.xMm + hw, y: o.yMm + hw },
      { x: o.xMm - hw, y: o.yMm + hw },
    ],
    z0: o.baseZMm,
    z1: o.baseZMm + Math.max(2000, o.mastHeightMm),
    category: "structure",
    role: "equipment",
  };
}

function oleWireSolidShape(rec: RailOleWireRecord): KindSolidShape | null {
  const w = rec.railWire;
  if (w.paths.length > 0) {
    return { form: "swept_disk", paths: w.paths, radialSegments: 8, category: "structure", role: "mep" };
  }
  if (w.mesh && w.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: w.mesh.positionsMm, indices: w.mesh.indices, category: "structure", role: "mep" };
  }
  return null;
}

function signalingSolidShape(rec: RailSignalingAssetRecord): KindSolidShape {
  const s = rec.railSignal;
  if (s.mesh && s.mesh.indices.length >= 3) {
    return { form: "mesh", positionsMm: s.mesh.positionsMm, indices: s.mesh.indices, category: "structure", role: "equipment" };
  }
  const hw = s.widthMm / 2;
  const hd = s.depthMm / 2;
  return {
    form: "prism",
    outline: [
      { x: s.xMm - hw, y: s.yMm - hd },
      { x: s.xMm + hw, y: s.yMm - hd },
      { x: s.xMm + hw, y: s.yMm + hd },
      { x: s.xMm - hw, y: s.yMm + hd },
    ],
    z0: s.zMm,
    z1: s.zMm + s.heightMm,
    category: "structure",
    role: "equipment",
  };
}

function clearanceEnvelopeSolidShape(rec: RailClearanceEnvelopeRecord): KindSolidShape | null {
  const m = rec.railEnvelope.mesh;
  if (m && m.indices.length >= 3) {
    return { form: "mesh", positionsMm: m.positionsMm, indices: m.indices, category: "structure", role: "mep" };
  }
  return null;
}

function byKindClass(kind: string, classId: string) {
  return { elementKinds: [kind], where: [{ path: "classId", op: "equals" as const, value: classId }] };
}

export const RAIL_CLASSES: readonly PackClass[] = [
  { id: RAIL_CLASS.trackCorridor, label: "Railway track corridor", discipline: "civil", ifc: { entity: "IfcRail", import: { rule: RAIL_CLASS.trackCorridor } }, recognize: byKindClass(RAIL_KIND.trackCorridor, RAIL_CLASS.trackCorridor), description: "Canted railway track superstructure (rails, sleepers, ballast/slab) swept along a 3D alignment" },
  { id: RAIL_CLASS.trackElement, label: "Railway track element", discipline: "civil", ifc: { entity: "IfcTrackElement", import: { rule: RAIL_CLASS.trackElement } }, recognize: { ...byKindClass(RAIL_KIND.trackCorridor, RAIL_CLASS.trackElement), elementKinds: [RAIL_KIND.trackCorridor, RAIL_KIND.sleeper] }, description: "Sleepers, frogs, derailers, and railway track elements" },
  { id: RAIL_CLASS.turnout, label: "Railway turnout", discipline: "civil", ifc: { entity: "IfcElementAssembly", predefinedType: "TURNOUTPANEL" }, recognize: byKindClass(RAIL_KIND.turnout, RAIL_CLASS.turnout), description: "Switch and crossing turnout, crossover, or diamond assembly" },
  { id: RAIL_CLASS.oleStructure, label: "OLE mast / portal", discipline: "electrical", ifc: { entity: "IfcElementAssembly", predefinedType: "MAST" }, recognize: byKindClass(RAIL_KIND.oleStructure, RAIL_CLASS.oleStructure), description: "Overhead line equipment mast, cantilever, or portal structure" },
  { id: RAIL_CLASS.oleContactWire, label: "OLE contact wire", discipline: "electrical", ifc: { entity: "IfcCableSegment", predefinedType: "CONTACTWIRESEGMENT", requiresPredefinedType: true }, recognize: byKindClass(RAIL_KIND.oleWire, RAIL_CLASS.oleContactWire), description: "Staggered overhead contact wire and catenary span" },
  { id: RAIL_CLASS.oleCatenaryWire, label: "OLE catenary wire", discipline: "electrical", ifc: { entity: "IfcCableCarrierSegment", predefinedType: "CATENARYWIRE", requiresPredefinedType: true }, recognize: byKindClass(RAIL_KIND.oleWire, RAIL_CLASS.oleCatenaryWire), description: "Overhead catenary messenger wire and droppers" },
  { id: RAIL_CLASS.signal, label: "Railway signal", discipline: "electrical", ifc: { entity: "IfcSignal", import: { rule: RAIL_CLASS.signal } }, recognize: byKindClass(RAIL_KIND.signalingAsset, RAIL_CLASS.signal), description: "Lineside optical or audible railway signal" },
  { id: RAIL_CLASS.sensor, label: "Trackside sensor / balise", discipline: "electrical", ifc: { entity: "IfcSensor", predefinedType: "TRAINSENSOR", requiresPredefinedType: true, import: { rule: RAIL_CLASS.sensor } }, recognize: byKindClass(RAIL_KIND.signalingAsset, RAIL_CLASS.sensor), description: "ETCS Eurobalise, axle counter, wheel sensor, or trackside detector" },
  { id: RAIL_CLASS.commsAppliance, label: "Railway telecom / cabinet", discipline: "electrical", ifc: { entity: "IfcCommunicationsAppliance", predefinedType: "LINESIDEELECTRONICUNIT", requiresPredefinedType: true, import: { rule: RAIL_CLASS.commsAppliance } }, recognize: byKindClass(RAIL_KIND.signalingAsset, RAIL_CLASS.commsAppliance), description: "Lineside electronic unit, radio block center, or signaling cabinet" },
  { id: RAIL_CLASS.clearanceEnvelope, label: "Kinematic clearance envelope", discipline: "civil", ifc: { entity: "IfcVirtualElement", predefinedType: "CLEARANCE" }, recognize: byKindClass(RAIL_KIND.clearanceEnvelope, RAIL_CLASS.clearanceEnvelope), description: "Swept kinematic train structure-gauge clearance volume" },
];

export const RAIL_ELEMENT_KINDS: readonly ElementKindItem[] = [
  {
    kind: RAIL_KIND.sleeper,
    classId: RAIL_CLASS.trackElement,
    label: "Railway sleeper",
    viewCategory: "structure",
    nature: "physical",
    anchor: el => {
      const sleeper = decodeRailSleeper(el)?.railSleeper;
      return sleeper ? { x: sleeper.xMm, y: sleeper.yMm } : null;
    },
    solid: el => {
      const mesh = decodeRailSleeper(el)?.railSleeper.mesh;
      return mesh ? { form: "mesh", ...mesh, category: "structure", role: "architecture" } : null;
    },
    tagText: el => decodeRailSleeper(el)?.railSleeper.name ?? null,
    ifcPredefinedType: () => ({ entity: "IfcTrackElement", predefinedType: "SLEEPER" }),
  },
  {
    kind: RAIL_KIND.trackCorridor,
    label: "Railway track corridor",
    viewCategory: "structure",
    nature: "physical",
    anchor: () => ({ x: 0, y: 0 }),
    solid: (el, ctx) => {
      const r = decodeRailTrackCorridor(el);
      return r ? trackCorridorSolidShape(r, ctx.elements) : null;
    },
    ifcAlignment: el => {
      const positionedBy = decodeRailTrackCorridor(el)?.railTrack.alignmentId;
      return positionedBy ? { positionedBy } : null;
    },
    tagText: (el) => decodeRailTrackCorridor(el)?.railTrack.name ?? null,
  },
  {
    kind: RAIL_KIND.turnout,
    label: "Railway turnout",
    viewCategory: "structure",
    nature: "physical",
    ifcAlignment: (el) => {
      const placement = decodeRailTurnout(el)?.railTurnout.linearPlacement;
      return placement ? { placement, positionedBy: placement.alignmentId } : null;
    },
    anchor: (el) => {
      const r = decodeRailTurnout(el);
      return r ? { x: r.railTurnout.xMm, y: r.railTurnout.yMm } : { x: 0, y: 0 };
    },
    solid: (el) => {
      const r = decodeRailTurnout(el);
      return r ? turnoutSolidShape(r) : null;
    },
    tagText: (el) => decodeRailTurnout(el)?.railTurnout.mark ?? null,
  },
  {
    kind: RAIL_KIND.oleStructure,
    label: "OLE mast / portal",
    viewCategory: "structure",
    nature: "physical",
    ifcAlignment: (el) => {
      const placement = decodeRailOleStructure(el)?.railOle.linearPlacement;
      return placement ? { placement, positionedBy: placement.alignmentId } : null;
    },
    anchor: (el) => {
      const r = decodeRailOleStructure(el);
      return r ? { x: r.railOle.xMm, y: r.railOle.yMm } : { x: 0, y: 0 };
    },
    solid: (el) => {
      const r = decodeRailOleStructure(el);
      return r ? oleStructureSolidShape(r) : null;
    },
    tagText: (el) => decodeRailOleStructure(el)?.railOle.mark ?? null,
  },
  {
    kind: RAIL_KIND.oleWire,
    label: "OLE contact / catenary wire",
    viewCategory: "structure",
    nature: "physical",
    anchor: (el) => {
      const r = decodeRailOleWire(el);
      const p = r?.railWire.paths[0]?.pointsMm[0];
      return p ? { x: p.x, y: p.y } : { x: 0, y: 0 };
    },
    solid: (el, ctx) => {
      if (ctx.detail === "coarse" && !ctx.whole) return null;
      const r = decodeRailOleWire(el);
      return r ? oleWireSolidShape(r) : null;
    },
    tagText: (el) => decodeRailOleWire(el)?.railWire.name ?? null,
    ifcAlignment: (el) => {
      const positionedBy = decodeRailOleWire(el)?.railWire.alignmentId;
      return positionedBy ? { positionedBy } : null;
    },
    ifcParameters: (el) => {
      const wire = decodeRailOleWire(el)?.railWire;
      return wire ? wireParameters(wire) : null;
    },
  },
  {
    kind: RAIL_KIND.signalingAsset,
    label: "Signaling / trackside asset",
    viewCategory: "structure",
    nature: "physical",
    ifcAlignment: (el) => {
      const placement = decodeRailSignalingAsset(el)?.railSignal.linearPlacement;
      return placement ? { placement, positionedBy: placement.alignmentId } : null;
    },
    anchor: (el) => {
      const r = decodeRailSignalingAsset(el);
      return r ? { x: r.railSignal.xMm, y: r.railSignal.yMm } : { x: 0, y: 0 };
    },
    solid: (el, ctx) => {
      if (ctx.detail === "coarse" && !ctx.whole) return null;
      const r = decodeRailSignalingAsset(el);
      return r ? signalingSolidShape(r) : null;
    },
    tagText: (el) => decodeRailSignalingAsset(el)?.railSignal.mark ?? null,
    ifcParameters: (el) => {
      const asset = decodeRailSignalingAsset(el);
      return asset ? { [RAIL_PARAM.signalingCategory]: asset.railSignal.category } : null;
    },
  },
  {
    kind: RAIL_KIND.clearanceEnvelope,
    label: "Kinematic clearance envelope",
    viewCategory: "structure",
    nature: "physical",
    anchor: () => ({ x: 0, y: 0 }),
    solid: (el) => {
      const r = decodeRailClearanceEnvelope(el);
      return r ? clearanceEnvelopeSolidShape(r) : null;
    },
    tagText: (el) => decodeRailClearanceEnvelope(el)?.railEnvelope.name ?? null,
    ifcAlignment: el => {
      const env = decodeRailClearanceEnvelope(el)?.railEnvelope;
      return env ? { positionedBy: env.alignmentId } : null;
    },
    ifcParameters: el => {
      const env = decodeRailClearanceEnvelope(el)?.railEnvelope;
      return env ? {
        [RAIL_PARAM.envelopeName]: env.name,
        [RAIL_PARAM.startDistanceMm]: env.startDistanceMm,
        [RAIL_PARAM.endDistanceMm]: env.endDistanceMm,
        [RAIL_PARAM.gaugeStandard]: env.gaugeStandard,
        [RAIL_PARAM.halfWidthMm]: env.halfWidthMm,
        [RAIL_PARAM.heightMm]: env.heightMm,
        [RAIL_PARAM.bogieCentersMm]: env.bogieCentersMm,
        [RAIL_PARAM.lateralMarginMm]: env.lateralMarginMm,
        [RAIL_PARAM.verticalMarginMm]: env.verticalMarginMm,
        [RAIL_PARAM.stepMm]: env.stepMm ?? 5000,
      } : null;
    },
  },
];

export const RAIL_CLASS_SOLIDS: readonly ClassSolidsRow[] = [];

function boundsCenterAndSize(product: ImportProduct) {
  const b = product.geometry.bounds;
  if (!b) return null;
  const w = b.max.x - b.min.x, d = b.max.y - b.min.y, h = b.max.z - b.min.z;
  if (![w, d, h].every(v => Number.isFinite(v) && v > 0)) return null;
  return { cx: b.min.x + w / 2, cy: b.min.y + d / 2, cz: b.min.z, w, d, h };
}

// Neither a placement nor a bounding box can substitute for the body.
function assetMesh(product: ImportProduct) {
  return isMeshOnlyBody(product) ? mergeImportMeshes(product.geometry.meshes, "record") : singlePrismMesh(product);
}

// Quantities are authored along the alignment. An axis-aligned box cannot
// recover station lengths, type or gauge. Keep incomplete sources linked.
const trackProperties = z.object({
  [RAIL_PARAM.assetId]: z.string().trim().min(1).max(120).optional(),
  [RAIL_PARAM.uniclassCode]: z.string().trim().min(1).max(60).optional(),
  [RAIL_PARAM.startDistanceMm]: z.number().finite(),
  [RAIL_PARAM.endDistanceMm]: z.number().finite(),
  [RAIL_PARAM.trackLengthM]: z.number().finite().positive(),
  [RAIL_PARAM.gaugeMm]: z.number().finite().positive(),
  [RAIL_PARAM.trackForm]: z.enum(["ballasted", "slab", "embedded"]),
  [RAIL_PARAM.railProfile]: z.enum(["UIC60", "54E1", "115RE", "136RE", "BS113A", "60E2"]),
  [RAIL_PARAM.designSpeedKmh]: z.number().finite().positive(),
  [RAIL_PARAM.railSteelKg]: z.number().finite().nonnegative(),
  [RAIL_PARAM.sleeperSpacingMm]: z.number().finite().positive(),
  [RAIL_PARAM.sleeperCount]: z.number().int().nonnegative(),
  [RAIL_PARAM.ballastVolumeM3]: z.number().finite().nonnegative(),
  [RAIL_PARAM.ballastDepthMm]: z.number().finite().min(150).max(800).optional(),
  [RAIL_PARAM.ballastTopWidthMm]: z.number().finite().min(2500).max(6000).optional(),
  [RAIL_PARAM.ballastSlopeRatio]: z.number().finite().min(1).max(3).optional(),
  [RAIL_PARAM.maxCantDeficiencyMm]: z.number().finite().min(20).max(250).optional(),
  [RAIL_PARAM.stepMm]: z.number().finite().min(1000).max(20_000).optional(),
});

function importedElement(record: RailRecord, product: ImportProduct, ctx: ImportRuleContext, level: Level): BimElement {
  return { ...storedRailElement(record), partition: ctx.partition(level), provenance: ctx.provenance(product) } as BimElement;
}

function makeTrackImportRule(classId: string, label: string): ImportRuleDef {
  return {
    id: classId,
    label,
    forKinds: classId === RAIL_CLASS.trackElement ? [RAIL_KIND.trackCorridor, RAIL_KIND.sleeper] : [RAIL_KIND.trackCorridor],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const isSleeper = classId === RAIL_CLASS.trackElement && product.entity === "IfcTrackElement" && product.predefinedType === "SLEEPER";
      const mesh = isMeshOnlyBody(product) ? mergeImportMeshes(product.geometry.meshes, "record") : isSleeper ? singlePrismMesh(product) : undefined;
      if (!mesh) return { ok: false, reason: "the track mesh does not describe the complete body" };
      const box = boundsCenterAndSize(product);
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      if (isSleeper) {
        if (product.ambiguousPredefinedType || !box) return { ok: false, reason: "unverified sleeper type or body" };
        const sleeper: RailSleeperRecord = {
          id: asElementId(ctx.idFor(product.sourceId)), kind: RAIL_KIND.sleeper,
          version: 1, authoredRev: {}, levelId: level.id, classId,
          railSleeper: { name: product.name ?? "Sleeper", xMm: box.cx, yMm: box.cy, mesh },
        };
        return { ok: true, records: [importedElement(sleeper, product, ctx, level)] };
      }
      const properties = trackProperties.safeParse(product.properties.MutinyBIM_Parameters);
      if (!properties.success) return { ok: false, reason: "track geometry or schedule properties are incomplete" };
      const { [RAIL_PARAM.assetId]: assetId, [RAIL_PARAM.uniclassCode]: uniclassCode, ...values } = properties.data;
      const span = values[RAIL_PARAM.endDistanceMm] - values[RAIL_PARAM.startDistanceMm];
      const form = values[RAIL_PARAM.trackForm];
      const expected = trackQuantities(span, values[RAIL_PARAM.railProfile], form, values[RAIL_PARAM.sleeperSpacingMm]);
      if (span <= 0 || expected.trackLengthM !== values[RAIL_PARAM.trackLengthM]) {
        return { ok: false, reason: "track length disagrees with station limits" };
      }
      if (expected.railSteelKg !== values[RAIL_PARAM.railSteelKg] ||
          expected.sleeperCount !== values[RAIL_PARAM.sleeperCount] ||
          (form !== "ballasted" && values[RAIL_PARAM.ballastVolumeM3] !== 0)) {
        return { ok: false, reason: "track quantities disagree with the rail profile, spacing or track form" };
      }
      const depth = values[RAIL_PARAM.ballastDepthMm], width = values[RAIL_PARAM.ballastTopWidthMm];
      const slope = values[RAIL_PARAM.ballastSlopeRatio], step = values[RAIL_PARAM.stepMm];
      const limit = values[RAIL_PARAM.maxCantDeficiencyMm];
      const basis = product.positioningAlignmentId;
      const alignment = basis && ctx.product?.(basis)?.alignment;
      let settings = {};
      // Earlier exports carry no bed dimensions. New files must corroborate
      // their schedule against the actual alignment, both rails and the bed.
      if ([depth,width,slope,step,limit].some(v=>v !== undefined)) {
        if (!basis || !alignment || depth === undefined || width === undefined || slope === undefined || step === undefined || limit === undefined) {
          return { ok:false, reason:"the track alignment or section was only partially specified" };
        }
        const dimensions = { trackForm:form, gaugeMm:values[RAIL_PARAM.gaugeMm], startDistanceMm:values[RAIL_PARAM.startDistanceMm],
          endDistanceMm:values[RAIL_PARAM.endDistanceMm], ballastDepthMm:depth, ballastTopWidthMm:width, ballastSlopeRatio:slope, stepMm:step };
        if (dimensions.startDistanceMm < 0 || dimensions.endDistanceMm > alignment3dLengthMm(alignment) + 0.001 ||
          ballastQuantity(dimensions, expected.trackLengthM) !== values[RAIL_PARAM.ballastVolumeM3]) {
          return { ok:false, reason:"track limits or ballast quantities disagree with the section" };
        }
        const body = trackBody(dimensions,alignment);
        if (!body || !matchesMesh(mesh,body.mesh)) return { ok:false, reason:"the track body disagrees with the section or alignment" };
        settings = { alignmentId:ctx.idFor(basis), ballastDepthMm:depth, ballastTopWidthMm:width, ballastSlopeRatio:slope,
          stepMm:step, maxCantDeficiencyMm:limit, profileStations:body.profileStations };
      }
      const rec: RailTrackCorridorRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.trackCorridor,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId,
        values: {
          ...values,
          ...(assetId ? { [RAIL_PARAM.assetId]: assetId } : {}),
          ...(uniclassCode ? { [RAIL_PARAM.uniclassCode]: uniclassCode } : {}),
        },
        railTrack: {
          ...settings,
          ...(assetId || uniclassCode ? { meta: { ...(assetId ? { assetId } : {}), ...(uniclassCode ? { uniclassCode } : {}) } } : {}),
          name: product.name ?? product.entity,
          startDistanceMm: values[RAIL_PARAM.startDistanceMm],
          endDistanceMm: values[RAIL_PARAM.endDistanceMm],
          gaugeMm: values[RAIL_PARAM.gaugeMm],
          railProfile: values[RAIL_PARAM.railProfile],
          trackForm: values[RAIL_PARAM.trackForm],
          designSpeedKmh: values[RAIL_PARAM.designSpeedKmh],
          trackLengthM: values[RAIL_PARAM.trackLengthM],
          railSteelKg: values[RAIL_PARAM.railSteelKg],
          sleeperSpacingMm: values[RAIL_PARAM.sleeperSpacingMm],
          sleeperCount: values[RAIL_PARAM.sleeperCount],
          ballastVolumeM3: values[RAIL_PARAM.ballastVolumeM3],
          mesh,
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  };
}

/** Never infer a chainage from proximity. A station needs a matching IFC
 * axis, a semantic alignment and agreement with the resolved placement. */
function assetStation(product: ImportProduct, ctx: ImportRuleContext): RailLinearPlacementSpec | undefined {
  const basis = product.positioningAlignmentId;
  const station = product.positioningStation;
  const origin = product.placement?.origin;
  if (!basis || !station || !origin) return;
  const spec = ctx.product?.(basis)?.alignment;
  if (!spec || station.distanceAlongMm > alignment3dLengthMm(spec)) return;
  const { origin: expected } = evaluateAlignmentFrame(spec, station.distanceAlongMm, {
    lateralOffsetMm: station.offsetLateralMm, verticalOffsetMm: station.offsetVerticalMm,
  });
  const drift = Math.hypot(expected.x - origin.x, expected.y - origin.y, expected.z - origin.z);
  return drift <= 0.1 ? { alignmentId: ctx.idFor(basis), ...station } : undefined;
}

function makeSignalingImportRule(fallback: SignalingAssetCategory): ImportRuleDef {
  const classId = signalingClass[fallback];
  return {
    id: classId,
    label: classId,
    forKinds: [RAIL_KIND.signalingAsset],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      if (product.ambiguousPredefinedType) return { ok: false, reason: "its signaling classification is ambiguous" };
      const box = boundsCenterAndSize(product);
      if (!box) return { ok: false, reason: "it has no readable placement or bounds" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = assetMesh(product);
      if (!mesh) return { ok: false, reason: "an incomplete asset body" };
      // The IFC entity and predefined type select this rule first. An explicit
      // subtype may narrow that class, never turn a building product into rail.
      const supplied = product.properties.MutinyBIM_Parameters?.[RAIL_PARAM.signalingCategory];
      const category = signalingCategorySchema.safeParse(supplied === undefined ? fallback : supplied);
      if (!category.success || signalingClass[category.data] !== classId) {
        return { ok: false, reason: "its signaling category disagrees with its IFC class" };
      }
      const asset = readAsset(signalDetails, product.properties.MutinyBIM_Parameters);
      if (!asset) return { ok: false, reason: "incomplete or invalid rail asset settings" };
      const mark = product.tag ?? product.name ?? product.sourceId;
      const linearPlacement = assetStation(product, ctx);
      const rec: RailSignalingAssetRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.signalingAsset,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId,
        values: { mark, ...asset.values },
        railSignal: {
          mark,
          ...(asset.meta ? { meta: asset.meta } : {}),
          ...(linearPlacement ? { linearPlacement } : {}),
          category: category.data,
          ...asset.details,
          xMm: box.cx,
          yMm: box.cy,
          zMm: box.cz,
          widthMm: box.w,
          depthMm: box.d,
          heightMm: box.h,
          mesh,
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  };
}

// Railway containment alone cannot distinguish a contact wire from a conduit or a feeder.
function makeOleWireImportRule(classId: string, label: string): ImportRuleDef {
  return {
    id: classId,
    label,
    forKinds: [RAIL_KIND.oleWire],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      if (product.ambiguousPredefinedType) return { ok: false, reason: "its wire classification is ambiguous" };
      // A native wire stores solid paths. A partial or hollow run would lose its section on export.
      const paths = completeSolidSweeps(product);
      if (!paths) {
        return { ok: false, reason: "it has no complete solid wire path to measure" };
      }
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const settings = readWireSettings(product.properties.MutinyBIM_Parameters);
      if (!settings) return { ok: false, reason: "its contact wire settings are incomplete or inconsistent" };
      const basis = product.positioningAlignmentId;
      const alignmentId = basis && ctx.product?.(basis)?.alignment ? ctx.idFor(basis) : undefined;
      const runs = importedWireRuns(paths);
      // Without alignment stations, estimate the span in plan. Sag adds wire, not station length.
      const spanMm = runs.reduce((max, path) => {
        const plan = path.pointsMm.map(({ x, y }) => ({ x, y, z: 0 }));
        return Math.max(max, sweptDiskPathLengthMm({ ...path, pointsMm: plan }));
      }, 0);
      const lenM = oleWireLengthM(runs);
      const rec: RailOleWireRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.oleWire,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: ctx.cls.id,
        values: {
          [RAIL_PARAM.wireLengthM]: lenM,
        },
        railWire: {
          name: product.name ?? product.entity,
          startDistanceMm: 0,
          endDistanceMm: spanMm,
          ...settings,
          ...(alignmentId ? { alignmentId } : {}),
          wireLengthM: lenM,
          paths,
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  };
}

const clearanceProperties = clearanceSettings.extend({
  name: z.string().trim().min(1).max(160),
  startDistanceMm: z.number().finite().nonnegative(),
  endDistanceMm: z.number().finite().positive(),
});

// Only restore an editable clearance when the actual IFC body corroborates
// the declared gauge and the positioning alignment. No bounding-box defaults.
function matchesMesh(actual: RailStoredMesh, expected: RailStoredMesh): boolean {
  if (actual.indices.length !== expected.indices.length) return false;
  for (let i = 0; i < actual.indices.length; i++) {
    for (let axis = 0; axis < 3; axis++) {
      const a = geometryAt(actual.positionsMm, 3 * geometryAt(actual.indices, i) + axis);
      const b = geometryAt(expected.positionsMm, 3 * geometryAt(expected.indices, i) + axis);
      if (Math.abs(a - b) > 0.1) return false;
    }
  }
  return true;
}

export const RAIL_IFC_IMPORT_RULES: readonly ImportRuleDef[] = [
  {
    id: RAIL_CLASS.clearanceEnvelope,
    label: "Railway clearance envelopes",
    forKinds: [RAIL_KIND.clearanceEnvelope],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const basis = product.positioningAlignmentId;
      const alignment = basis && ctx.product?.(basis)?.alignment;
      if (product.entity !== "IfcVirtualElement" || product.predefinedType !== "CLEARANCE" ||
          product.ambiguousPredefinedType || !basis || !alignment || !isMeshOnlyBody(product)) {
        return { ok: false, reason: "a clearance needs a complete mesh and one positioning alignment" };
      }
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "the clearance has no matching level" };
      const props = product.properties.MutinyBIM_Parameters;
      const params = clearanceProperties.safeParse({
        name: props?.[RAIL_PARAM.envelopeName],
        startDistanceMm: props?.[RAIL_PARAM.startDistanceMm],
        endDistanceMm: props?.[RAIL_PARAM.endDistanceMm],
        gaugeStandard: props?.[RAIL_PARAM.gaugeStandard],
        halfWidthMm: props?.[RAIL_PARAM.halfWidthMm],
        heightMm: props?.[RAIL_PARAM.heightMm],
        bogieCentersMm: props?.[RAIL_PARAM.bogieCentersMm],
        lateralMarginMm: props?.[RAIL_PARAM.lateralMarginMm],
        verticalMarginMm: props?.[RAIL_PARAM.verticalMarginMm],
        stepMm: props?.[RAIL_PARAM.stepMm],
      });
      if (!params.success || params.data.startDistanceMm >= params.data.endDistanceMm ||
          params.data.endDistanceMm > alignment3dLengthMm(alignment) + 0.001) {
        return { ok: false, reason: "clearance gauge or station limits are incomplete or invalid" };
      }
      const spec = { ...params.data, alignmentId: ctx.idFor(basis) };
      const mesh = mergeImportMeshes(product.geometry.meshes, "record");
      const expected = buildClearanceMesh(spec, alignment);
      if (!mesh || !expected || !matchesMesh(mesh, expected)) {
        return { ok: false, reason: "the clearance shape disagrees with its alignment or gauge" };
      }
      const assetId = props?.[RAIL_PARAM.assetId], uniclassCode = props?.[RAIL_PARAM.uniclassCode];
      const rec: RailClearanceEnvelopeRecord = {
        id: asElementId(ctx.idFor(product.sourceId)), kind: RAIL_KIND.clearanceEnvelope,
        version: 1, authoredRev: {}, levelId: level.id, classId: RAIL_CLASS.clearanceEnvelope,
        values: {
          ...(typeof assetId === "string" ? { [RAIL_PARAM.assetId]: assetId } : {}),
          ...(typeof uniclassCode === "string" ? { [RAIL_PARAM.uniclassCode]: uniclassCode } : {}),
        },
        railEnvelope: { ...spec, mesh, meta: {
          ...(typeof assetId === "string" ? { assetId } : {}),
          ...(typeof uniclassCode === "string" ? { uniclassCode } : {}),
        } },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  makeTrackImportRule(RAIL_CLASS.trackCorridor, "Railway rails"),
  makeTrackImportRule(RAIL_CLASS.trackElement, "Railway track elements"),
  makeOleWireImportRule(RAIL_CLASS.oleContactWire, "OLE contact wires"),
  makeOleWireImportRule(RAIL_CLASS.oleCatenaryWire, "OLE catenary wires"),
  {
    id: RAIL_CLASS.turnout,
    label: "Railway turnouts",
    forKinds: [RAIL_KIND.turnout],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const box = boundsCenterAndSize(product);
      if (!box) return { ok: false, reason: "it has no readable turnout placement or bounds" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = assetMesh(product);
      if (!mesh) return { ok: false, reason: "an incomplete asset body" };
      const asset = readAsset(turnoutDetails, product.properties.MutinyBIM_Parameters);
      if (!asset?.details) return { ok: false, reason: "incomplete or invalid rail asset settings" };
      const mark = product.tag ?? product.name ?? product.sourceId;
      const linearPlacement = assetStation(product, ctx);
      const origin = linearPlacement && product.placement?.origin;
      if (linearPlacement && !origin) return { ok: false, reason: "a turnout station needs a placement" };
      const rec: RailTurnoutRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.turnout,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: RAIL_CLASS.turnout,
        values: { mark, ...asset.values },
        railTurnout: {
          mark,
          ...(asset.meta ? { meta: asset.meta } : {}),
          ...(linearPlacement ? { linearPlacement } : {}),
          ...asset.details,
          xMm: origin?.x ?? box.cx,
          yMm: origin?.y ?? box.cy,
          zMm: origin?.z ?? box.cz,
          mesh,
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  {
    id: RAIL_CLASS.oleStructure,
    label: "OLE masts / portals",
    forKinds: [RAIL_KIND.oleStructure],
    convert(product: ImportProduct, ctx: ImportRuleContext) {
      const box = boundsCenterAndSize(product);
      if (!box) return { ok: false, reason: "it has no readable OLE placement or bounds" };
      const level = ctx.level(product);
      if (!level) return { ok: false, reason: "it isn't on a storey this model has a level for" };
      const mesh = assetMesh(product);
      if (!mesh) return { ok: false, reason: "an incomplete asset body" };
      const asset = readAsset(mastDetails, product.properties.MutinyBIM_Parameters);
      if (!asset?.details) return { ok: false, reason: "incomplete or invalid rail asset settings" };
      const mark = product.tag ?? product.name ?? product.sourceId;
      const linearPlacement = assetStation(product, ctx);
      if (Math.abs(asset.details.mastHeightMm - box.h) > 0.1) {
        return { ok: false, reason: "mast height disagrees with the body" };
      }
      const rec: RailOleStructureRecord = {
        id: asElementId(ctx.idFor(product.sourceId)),
        kind: RAIL_KIND.oleStructure,
        version: 1,
        authoredRev: {},
        levelId: level.id,
        classId: RAIL_CLASS.oleStructure,
        values: { mark, ...asset.values },
        railOle: {
          mark,
          ...(asset.meta ? { meta: asset.meta } : {}),
          ...(linearPlacement ? { linearPlacement } : {}),
          ...asset.details,
          mastWidthMm: box.w,
          xMm: box.cx,
          yMm: box.cy,
          baseZMm: box.cz,
          mesh,
        },
      };
      return { ok: true, records: [importedElement(rec, product, ctx, level)] };
    },
  },
  makeSignalingImportRule("signal"),
  makeSignalingImportRule("etcs_balise"),
  makeSignalingImportRule("lineside_cabinet"),
];
