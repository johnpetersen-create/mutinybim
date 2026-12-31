// SPDX-License-Identifier: Apache-2.0
import type { BasisRollup, ValueBasis } from "@permitzip/bim-kernel/basis";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { lengthOptionIn, refuseExtraUnit } from "./length-option";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import type { ValueBasisInput } from "./kit-value-basis";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `civil.zoningEnvelope` and `civil.checkZoning`: derive a parcel's buildable
 * footprint and 3D envelope from per-edge setbacks and typed zoning controls,
 * and check real modeled buildings (or a massing option group) against that
 * derived envelope.
 */

export type CivilEdgeRole = "front" | "side" | "rear";

/** Explicit height measurement datum or basis (e.g. "grade", "datum", or ordinance text). */
export type CivilHeightBasis = "grade" | "datum" | (string & {});

/**
 * One setback: a length Measure (metric or imperial) with its source, or
 * `fromParcel: true` for the setback stored on the parcel. Only `verified: true`
 * counts as checked against the code.
 */
export type CivilSetbackControl =
  | { readonly value: Measure; readonly source: string; readonly verified?: boolean; readonly valueBasis?: ValueBasisInput }
  | { readonly fromParcel: true; readonly source?: string; readonly verified?: boolean };

/**
 * Maximum height cap with an explicit measurement basis/datum (e.g. "grade",
 * "datum", or custom ordinance text), `fromParcel: true`, or `{ none: true }`.
 */
export type CivilHeightCapControl =
  | { readonly value: Measure; readonly basis: CivilHeightBasis; readonly source: string; readonly verified?: boolean; readonly valueBasis?: ValueBasisInput }
  | { readonly fromParcel: true; readonly basis?: CivilHeightBasis; readonly source?: string; readonly verified?: boolean }
  | { readonly none: true; readonly source: string; readonly verified?: boolean; readonly valueBasis?: ValueBasisInput };

/** Maximum Floor Area Ratio (numeric ratio > 0), `fromParcel: true`, or `{ none: true }`. */
export type CivilRatioControl =
  | { readonly value: number; readonly source: string; readonly verified?: boolean; readonly valueBasis?: ValueBasisInput }
  | { readonly fromParcel: true; readonly source?: string; readonly verified?: boolean }
  | { readonly none: true; readonly source: string; readonly verified?: boolean; readonly valueBasis?: ValueBasisInput };

/** Maximum lot coverage percentage (0 < value <= 100), `fromParcel: true`, or `{ none: true }`. */
export type CivilCoverageControl =
  | { readonly value: number; readonly source: string; readonly verified?: boolean; readonly valueBasis?: ValueBasisInput }
  | { readonly fromParcel: true; readonly source?: string; readonly verified?: boolean }
  | { readonly none: true; readonly source: string; readonly verified?: boolean; readonly valueBasis?: ValueBasisInput };

export type CivilZoningControlStatus = "verified" | "unverified" | "not_set" | "none";
export type CivilZoningCheckResultCode = "pass" | "fail" | "not_checked" | "not_set";

export interface CivilZoningEnvelopePoint3 {
  readonly x: Measure;
  readonly y: Measure;
  readonly z: Measure;
}

export interface CivilZoningEnvelope3D {
  readonly baseElevation: Measure;
  readonly topElevation: Measure;
  readonly heightCap: Measure;
  readonly heightBasis: string;
  readonly baseElevationSource: string;
  readonly maxEnvelopeVolume: Measure;
  readonly maxEnvelopeVolumeM3: number;
  readonly approximate: boolean;
  readonly prism: {
    readonly bottomRing: readonly CivilZoningEnvelopePoint3[];
    readonly topRing: readonly CivilZoningEnvelopePoint3[];
    readonly sideFaces: readonly (readonly [CivilZoningEnvelopePoint3, CivilZoningEnvelopePoint3, CivilZoningEnvelopePoint3, CivilZoningEnvelopePoint3])[];
  };
}

export interface CivilZoningLotArea {
  readonly drawn: Measure | null;
  readonly recorded: Measure | null;
  readonly used: Measure | null;
  readonly basis: "recorded" | "drawn";
  readonly basisNote: string;
}

export interface CivilZoningControlSummary {
  readonly control: "setbacks" | "height" | "coverage" | "far";
  readonly label: string;
  readonly limit: string;
  readonly numericLimit: number | null;
  readonly basis: string | null;
  readonly source: string | null;
  readonly verified: boolean;
  readonly status: CivilZoningControlStatus;
  readonly valueBasis: ValueBasis | null;
  readonly valueBasisWords: string;
}

export interface CivilZoningEnvelopeSpec {
  /** "imperial" (ft, sf) or "metric" (m, m²) for the words in messages and sheets. Figures come back as measures either way. */
  readonly display: "imperial" | "metric";
  /** One role per parcel edge, in outline order: edge 0 runs from the parcel's first point to its second. */
  readonly edges?: readonly CivilEdgeRole[];
  /** The setback for each role the edges use, with its source. A role with none stated gives `not_checked` naming it. */
  readonly setbacks?: { readonly front?: CivilSetbackControl; readonly side?: CivilSetbackControl; readonly rear?: CivilSetbackControl };
  /** Optional height cap Measure (metric or imperial) with explicit measurement basis/datum (e.g. "grade", "datum"). */
  readonly heightCap?: CivilHeightCapControl;
  /** Optional base elevation Measure for the 3D envelope. Defaults to the parcel's level elevation or 0. */
  readonly baseElevation?: Measure;
  /** Optional maximum FAR control. Unset reports "not_set" (never a silent default). */
  readonly maxFar?: CivilRatioControl;
  /** Optional maximum lot coverage percentage (0–100). Unset reports "not_set" (never a silent default). */
  readonly maxLotCoverage?: CivilCoverageControl;
  /** Optional deed/plat recorded lot area Measure. If omitted, reads `civil.recorded_lot_area_mm2` from the parcel if stored. */
  readonly recordedLotArea?: Measure;
  /** Explicitly choose whether ratio checks use "recorded" or "drawn" lot area. Defaults to "recorded" when available, else "drawn". */
  readonly lotAreaBasis?: "recorded" | "drawn";
  /** The drawn setback zone to check. Left out: the one `civil.setback` zone inside the parcel, if there is exactly one. */
  readonly drawnZone?: string;
}

export interface CivilZoningCheckSpec extends CivilZoningEnvelopeSpec {
  /** Optional massing option group id to check instead of the parcel's whole modeled building(s). */
  readonly group?: string;
}

export interface CivilZoningEnvelope {
  readonly schema: "civil-zoning-envelope/1";
  readonly parcelId: string;
  readonly parcelName: string | null;
  /** derived: every edge has a role and every supplied control is verified. not_checked: missing or unverified control. blocked: no parcel outline, or the offset can't be worked. */
  readonly state: "derived" | "not_checked" | "blocked";
  /** exact for a convex parcel; approximate for a concave one (edges moved in, corners mitred). Null with no footprint. */
  readonly geometry: "exact" | "approximate" | null;
  /** True whenever the derived footprint/envelope is approximate (concave parcel). */
  readonly approximate: boolean;
  readonly reasons: readonly string[];
  readonly missing: readonly string[];
  readonly unverified: readonly string[];
  readonly display: "imperial" | "metric";
  readonly parcelArea: Measure | null;
  readonly lotArea: CivilZoningLotArea;
  /** Counter-clockwise plan points. Empty when the setbacks leave nothing; null when not worked. */
  readonly footprint: readonly PlanPoint[] | null;
  readonly footprintArea: Measure | null;
  /** 3D buildable envelope prism when `heightCap` is supplied and `footprint` is non-empty; null otherwise. */
  readonly envelope3d: CivilZoningEnvelope3D | null;
  readonly edges: readonly {
    readonly index: number; readonly role: CivilEdgeRole | null; readonly from: PlanPoint; readonly to: PlanPoint; readonly length: Measure;
    readonly setback: Measure | null; readonly source: string | null; readonly verified: boolean;
    readonly valueBasis: ValueBasis | null; readonly valueBasisWords: string;
  }[];
  readonly controls: readonly CivilZoningControlSummary[];
  /** Shared `ValueBasis` rollup across all resolved zoning controls used in this envelope. */
  readonly basisSummary: BasisRollup;
  /** The drawn setback zone, checked against the footprint. matches / inside: it fits. outside: it reaches past a setback. */
  readonly drawn: {
    readonly zoneId: string; readonly zoneName: string | null; readonly area: Measure;
    readonly fit: "matches" | "inside" | "outside"; readonly message: string;
    /** Exact footprints only: each edge the drawn zone comes too close to, and by how much. */
    readonly breaches: readonly { readonly edge: number; readonly role: CivilEdgeRole; readonly over: Measure }[];
  } | null;
}

export interface CivilZoningCheckControlRow {
  readonly control: "setbacks" | "height" | "coverage" | "far";
  readonly label: string;
  readonly value: string;
  readonly limit: string;
  readonly source: string | null;
  readonly verified: boolean;
  readonly result: CivilZoningCheckResultCode;
  readonly detail: string;
  readonly valueBasis: ValueBasis | null;
  readonly valueBasisWords: string;
}

export interface CivilZoningEncroachment {
  readonly elementId: string;
  readonly area: Measure;
  readonly vertices: readonly { readonly at: PlanPoint; readonly over: Measure | null }[];
  readonly regions: readonly { readonly outline: readonly PlanPoint[]; readonly area: Measure }[];
}

export interface CivilZoningCheckBuildingSummary {
  readonly floorIds: readonly string[];
  readonly roofIds: readonly string[];
  readonly highestElementId: string | null;
  readonly unreadable: readonly { readonly id: string; readonly reason: string }[];
  readonly footprint: Measure | null;
  readonly grossFloorArea: Measure | null;
  readonly baseElevation: Measure | null;
  readonly topElevation: Measure | null;
  readonly height: Measure | null;
  readonly heightBasis: string | null;
  readonly coveragePct: number | null;
  readonly far: number | null;
}

export interface CivilZoningCheck {
  readonly schema: "civil-zoning-check/1";
  readonly parcelId: string;
  readonly parcelName: string | null;
  readonly groupId: string | null;
  readonly display: "imperial" | "metric";
  readonly overall: "pass" | "fail" | "not_checked" | "blocked";
  readonly envelope: CivilZoningEnvelope;
  readonly lotArea: CivilZoningLotArea;
  readonly building: CivilZoningCheckBuildingSummary;
  readonly controls: readonly CivilZoningCheckControlRow[];
  /** Shared `ValueBasis` rollup across all resolved zoning controls used in this check. */
  readonly basisSummary: BasisRollup;
  readonly encroachments: readonly CivilZoningEncroachment[];
  readonly reasons: readonly string[];
}

interface Mm { readonly x: number; readonly y: number }
interface Mm3 { readonly x: number; readonly y: number; readonly z: number }
interface Envelope3dRaw {
  readonly baseElevationMm: number;
  readonly topElevationMm: number;
  readonly heightCapMm: number;
  readonly heightBasis: string;
  readonly baseElevationSource: string;
  readonly maxEnvelopeVolumeMm3: number;
  readonly maxEnvelopeVolumeM3: number;
  readonly approximate: boolean;
  readonly prism: {
    readonly bottomRing: readonly Mm3[];
    readonly topRing: readonly Mm3[];
    readonly sideFaces: readonly (readonly [Mm3, Mm3, Mm3, Mm3])[];
  };
}
interface LotAreaRaw {
  readonly drawnMm2: number | null;
  readonly recordedMm2: number | null;
  readonly usedMm2: number | null;
  readonly basis: "recorded" | "drawn";
  readonly basisNote: string;
}
interface ZoningEnvelopeRead {
  readonly schema: "civil-zoning-envelope/1"; readonly parcelId: string; readonly parcelName: string | null;
  readonly state: CivilZoningEnvelope["state"]; readonly geometry: CivilZoningEnvelope["geometry"];
  readonly approximate: boolean;
  readonly reasons: readonly string[]; readonly missing: readonly string[]; readonly unverified: readonly string[];
  readonly display: "imperial" | "metric"; readonly parcelAreaMm2: number | null;
  readonly lotArea: LotAreaRaw;
  readonly footprint: readonly Mm[] | null; readonly footprintAreaMm2: number | null;
  readonly envelope3d: Envelope3dRaw | null;
  readonly edges: readonly { readonly index: number; readonly role: CivilEdgeRole | null; readonly from: Mm; readonly to: Mm; readonly lengthMm: number; readonly setbackMm: number | null; readonly source: string | null; readonly verified: boolean; readonly valueBasis: ValueBasis | null; readonly valueBasisWords: string }[];
  readonly controls: readonly CivilZoningControlSummary[];
  readonly basisSummary: BasisRollup;
  readonly drawn: {
    readonly zoneId: string; readonly zoneName: string | null; readonly areaMm2: number; readonly fit: "matches" | "inside" | "outside"; readonly message: string;
    readonly breaches: readonly { readonly edge: number; readonly role: CivilEdgeRole; readonly overMm: number }[];
  } | null;
}
interface ZoningCheckRead {
  readonly schema: "civil-zoning-check/1";
  readonly parcelId: string; readonly parcelName: string | null; readonly groupId: string | null;
  readonly display: "imperial" | "metric";
  readonly overall: CivilZoningCheck["overall"];
  readonly envelope: ZoningEnvelopeRead;
  readonly lotArea: LotAreaRaw;
  readonly building: {
    readonly floorIds: readonly string[]; readonly roofIds: readonly string[]; readonly highestElementId: string | null;
    readonly unreadable: readonly { readonly id: string; readonly reason: string }[];
    readonly footprintMm2: number | null; readonly grossFloorAreaMm2: number | null;
    readonly baseElevationMm: number | null; readonly topElevationMm: number | null;
    readonly heightMm: number | null; readonly heightBasis: string | null;
    readonly coveragePct: number | null; readonly far: number | null;
  };
  readonly controls: readonly CivilZoningCheckControlRow[];
  readonly basisSummary: BasisRollup;
  readonly encroachments: readonly {
    readonly elementId: string; readonly areaMm2: number;
    readonly vertices: readonly { readonly at: Mm; readonly overMm: number | null }[];
    readonly regions: readonly { readonly outline: readonly Mm[]; readonly areaMm2: number }[];
  }[];
  readonly reasons: readonly string[];
}

export const ZONING_ENVELOPE_OPTIONS = knownOptionKeys<CivilZoningEnvelopeSpec>({
  display: true, edges: true, setbacks: true, heightCap: true, baseElevation: true,
  maxFar: true, maxLotCoverage: true, recordedLotArea: true, lotAreaBasis: true, drawnZone: true,
});
export const ZONING_CHECK_OPTIONS = knownOptionKeys<CivilZoningCheckSpec>({
  display: true, edges: true, setbacks: true, heightCap: true, baseElevation: true,
  maxFar: true, maxLotCoverage: true, recordedLotArea: true, lotAreaBasis: true, drawnZone: true, group: true,
});
const SETBACK_ROLES = knownOptionKeys<NonNullable<CivilZoningEnvelopeSpec["setbacks"]>>({ front: true, side: true, rear: true });
const SETBACK_VALUE_KEYS = knownOptionKeys<{ value: Measure; source: string; verified?: boolean; valueBasis?: ValueBasisInput }>({ value: true, source: true, verified: true, valueBasis: true });
const SETBACK_PARCEL_KEYS = knownOptionKeys<{ fromParcel: true; source?: string; verified?: boolean }>({ fromParcel: true, source: true, verified: true });
const HEIGHT_VALUE_KEYS = knownOptionKeys<{ value: Measure; basis: CivilHeightBasis; source: string; verified?: boolean; valueBasis?: ValueBasisInput }>({ value: true, basis: true, source: true, verified: true, valueBasis: true });
const HEIGHT_PARCEL_KEYS = knownOptionKeys<{ fromParcel: true; basis?: CivilHeightBasis; source?: string; verified?: boolean }>({ fromParcel: true, basis: true, source: true, verified: true });
const NONE_CONTROL_KEYS = knownOptionKeys<{ none: true; source: string; verified?: boolean; valueBasis?: ValueBasisInput }>({ none: true, source: true, verified: true, valueBasis: true });
const RATIO_VALUE_KEYS = knownOptionKeys<{ value: number; source: string; verified?: boolean; valueBasis?: ValueBasisInput }>({ value: true, source: true, verified: true, valueBasis: true });

function areaMm2Option(value: Measure, what: string): number {
  refuseExtraUnit(value, what);
  if (value?.kind !== "area") throw new ScriptRunError(`${what} must be an area measure such as units.of("area", 42000, "ft2").`);
  const mm2 = measureIn(value, "mm2");
  if (!Number.isFinite(mm2) || mm2 <= 0) throw new ScriptRunError(`${what} must be a positive area measure.`);
  return mm2;
}

export function serializeSetbackControls(
  setbacks: CivilZoningEnvelopeSpec["setbacks"],
  fn: string,
): Record<string, unknown> {
  if (!setbacks) return {};
  assertKnownOptions(setbacks, SETBACK_ROLES, `${fn} setbacks`);
  const out: Record<string, unknown> = {};
  for (const [role, s] of Object.entries(setbacks) as [CivilEdgeRole, CivilSetbackControl | undefined][]) {
    if (s === undefined) continue;
    if ("fromParcel" in s) {
      assertKnownOptions(s, SETBACK_PARCEL_KEYS, `${fn} setbacks.${role}`);
      out[role] = s;
      continue;
    }
    assertKnownOptions(s, SETBACK_VALUE_KEYS, `${fn} setbacks.${role}`);
    if (s?.value?.kind !== "length") throw new ScriptRunError(`${fn}: setbacks.${role}.value must be a length measure such as units.ft(15).`);
    const { value, ...rest } = s;
    out[role] = { ...rest, valueMm: lengthOptionIn(value, "mm", `${fn}: setbacks.${role}.value`) };
  }
  return out;
}

export function serializeHeightCapControl(
  heightCap: CivilHeightCapControl | undefined,
  fn: string,
): Record<string, unknown> | undefined {
  if (heightCap === undefined) return undefined;
  if ("none" in heightCap) {
    assertKnownOptions(heightCap, NONE_CONTROL_KEYS, `${fn} heightCap`);
    return heightCap;
  }
  if ("fromParcel" in heightCap) {
    assertKnownOptions(heightCap, HEIGHT_PARCEL_KEYS, `${fn} heightCap`);
    return heightCap;
  }
  assertKnownOptions(heightCap, HEIGHT_VALUE_KEYS, `${fn} heightCap`);
  if (heightCap?.value?.kind !== "length") throw new ScriptRunError(`${fn}: heightCap.value must be a length measure such as units.ft(35) or units.m(12).`);
  const { value, ...rest } = heightCap;
  return { ...rest, valueMm: lengthOptionIn(value, "mm", `${fn}: heightCap.value`) };
}

function serializeRatioControl(
  ctrl: CivilRatioControl | CivilCoverageControl | undefined,
  field: string,
  fn: string,
): Record<string, unknown> | undefined {
  if (ctrl === undefined) return undefined;
  if ("none" in ctrl) {
    assertKnownOptions(ctrl, NONE_CONTROL_KEYS, `${fn} ${field}`);
    return ctrl;
  }
  if ("fromParcel" in ctrl) {
    assertKnownOptions(ctrl, SETBACK_PARCEL_KEYS, `${fn} ${field}`);
    return ctrl;
  }
  assertKnownOptions(ctrl, RATIO_VALUE_KEYS, `${fn} ${field}`);
  return ctrl;
}

/** The `civil.zoning_envelope` read's input (lengths in mm, areas in mm²). */
function readEnvelopeInput(parcelId: string, spec: CivilZoningEnvelopeSpec, fn: string) {
  const setbacks = spec.setbacks !== undefined ? serializeSetbackControls(spec.setbacks, fn) : undefined;
  const heightCap = serializeHeightCapControl(spec.heightCap, fn);
  const maxFar = serializeRatioControl(spec.maxFar, "maxFar", fn);
  const maxLotCoverage = serializeRatioControl(spec.maxLotCoverage, "maxLotCoverage", fn);
  const baseElevationMm = spec.baseElevation !== undefined
    ? (() => {
      if (spec.baseElevation?.kind !== "length") throw new ScriptRunError(`${fn}: baseElevation must be a length measure such as units.ft(0).`);
      return lengthOptionIn(spec.baseElevation, "mm", `${fn}: baseElevation`);
    })()
    : undefined;
  const recordedLotAreaMm2 = spec.recordedLotArea !== undefined ? areaMm2Option(spec.recordedLotArea, `${fn}: recordedLotArea`) : undefined;
  return {
    parcelId,
    display: spec.display,
    ...(spec.edges !== undefined ? { edges: spec.edges } : {}),
    ...(setbacks !== undefined ? { setbacks } : {}),
    ...(heightCap !== undefined ? { heightCap } : {}),
    ...(baseElevationMm !== undefined ? { baseElevationMm } : {}),
    ...(maxFar !== undefined ? { maxFar } : {}),
    ...(maxLotCoverage !== undefined ? { maxLotCoverage } : {}),
    ...(recordedLotAreaMm2 !== undefined ? { recordedLotAreaMm2 } : {}),
    ...(spec.lotAreaBasis !== undefined ? { lotAreaBasis: spec.lotAreaBasis } : {}),
    ...(spec.drawnZone !== undefined ? { drawnZoneId: spec.drawnZone } : {}),
  };
}

const len = (mm: number) => measure("length", mm, "mm");
const lenOrNull = (mm: number | null) => (mm === null ? null : len(mm));
const area = (mm2: number) => measure("area", mm2, "mm2");
const areaOrNull = (mm2: number | null) => (mm2 === null ? null : area(mm2));
const at2 = (p: Mm): PlanPoint => ({ x: len(p.x), y: len(p.y) });
const at3 = (p: Mm3): CivilZoningEnvelopePoint3 => ({ x: len(p.x), y: len(p.y), z: len(p.z) });

function mapLotArea(raw: LotAreaRaw): CivilZoningLotArea {
  return {
    drawn: areaOrNull(raw.drawnMm2),
    recorded: areaOrNull(raw.recordedMm2),
    used: areaOrNull(raw.usedMm2),
    basis: raw.basis,
    basisNote: raw.basisNote,
  };
}

function mapEnvelope(out: ZoningEnvelopeRead): CivilZoningEnvelope {
  return {
    schema: out.schema, parcelId: out.parcelId, parcelName: out.parcelName, state: out.state, geometry: out.geometry,
    approximate: out.approximate,
    reasons: out.reasons, missing: out.missing, unverified: out.unverified, display: out.display,
    parcelArea: areaOrNull(out.parcelAreaMm2),
    lotArea: mapLotArea(out.lotArea),
    footprint: out.footprint === null ? null : out.footprint.map(at2),
    footprintArea: areaOrNull(out.footprintAreaMm2),
    envelope3d: out.envelope3d === null ? null : {
      baseElevation: len(out.envelope3d.baseElevationMm),
      topElevation: len(out.envelope3d.topElevationMm),
      heightCap: len(out.envelope3d.heightCapMm),
      heightBasis: out.envelope3d.heightBasis,
      baseElevationSource: out.envelope3d.baseElevationSource,
      maxEnvelopeVolume: measure("volume", out.envelope3d.maxEnvelopeVolumeM3, "m3"),
      maxEnvelopeVolumeM3: out.envelope3d.maxEnvelopeVolumeM3,
      approximate: out.envelope3d.approximate,
      prism: {
        bottomRing: out.envelope3d.prism.bottomRing.map(at3),
        topRing: out.envelope3d.prism.topRing.map(at3),
        sideFaces: out.envelope3d.prism.sideFaces.map(([a, b, c, d]) => [at3(a), at3(b), at3(c), at3(d)] as const),
      },
    },
    edges: out.edges.map((e) => ({
      index: e.index, role: e.role, from: at2(e.from), to: at2(e.to), length: len(e.lengthMm),
      setback: lenOrNull(e.setbackMm), source: e.source, verified: e.verified,
      valueBasis: e.valueBasis, valueBasisWords: e.valueBasisWords,
    })),
    controls: out.controls,
    basisSummary: out.basisSummary,
    drawn: out.drawn === null ? null : {
      zoneId: out.drawn.zoneId, zoneName: out.drawn.zoneName, area: area(out.drawn.areaMm2), fit: out.drawn.fit, message: out.drawn.message,
      breaches: out.drawn.breaches.map((b) => ({ edge: b.edge, role: b.role, over: len(b.overMm) })),
    },
  };
}

export function zoningEnvelope(ctx: ScriptContext, parcelId: string, spec: CivilZoningEnvelopeSpec): CivilZoningEnvelope {
  assertKnownOptions(spec, ZONING_ENVELOPE_OPTIONS, "civil.zoningEnvelope");
  const out = ctx.read<ZoningEnvelopeRead>("civil.zoning_envelope", readEnvelopeInput(parcelId, spec, "civil.zoningEnvelope"));
  return mapEnvelope(out);
}

export function checkZoning(ctx: ScriptContext, parcelId: string, spec: CivilZoningCheckSpec): CivilZoningCheck {
  assertKnownOptions(spec, ZONING_CHECK_OPTIONS, "civil.checkZoning");
  const { group, ...envSpec } = spec;
  const payload = {
    ...readEnvelopeInput(parcelId, envSpec, "civil.checkZoning"),
    ...(group !== undefined ? { groupId: group } : {}),
  };
  const out = ctx.read<ZoningCheckRead>("civil.check_zoning", payload);
  return {
    schema: out.schema,
    parcelId: out.parcelId,
    parcelName: out.parcelName,
    groupId: out.groupId,
    display: out.display,
    overall: out.overall,
    envelope: mapEnvelope(out.envelope),
    lotArea: mapLotArea(out.lotArea),
    building: {
      floorIds: out.building.floorIds,
      roofIds: out.building.roofIds,
      highestElementId: out.building.highestElementId,
      unreadable: out.building.unreadable,
      footprint: areaOrNull(out.building.footprintMm2),
      grossFloorArea: areaOrNull(out.building.grossFloorAreaMm2),
      baseElevation: lenOrNull(out.building.baseElevationMm),
      topElevation: lenOrNull(out.building.topElevationMm),
      height: lenOrNull(out.building.heightMm),
      heightBasis: out.building.heightBasis,
      coveragePct: out.building.coveragePct,
      far: out.building.far,
    },
    controls: out.controls,
    basisSummary: out.basisSummary,
    encroachments: out.encroachments.map((enc) => ({
      elementId: enc.elementId,
      area: area(enc.areaMm2),
      vertices: enc.vertices.map((v) => ({ at: at2(v.at), over: lenOrNull(v.overMm) })),
      regions: enc.regions.map((r) => ({ outline: r.outline.map(at2), area: area(r.areaMm2) })),
    })),
    reasons: out.reasons,
  };
}
