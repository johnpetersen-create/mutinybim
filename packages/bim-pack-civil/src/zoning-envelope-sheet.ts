import { asElementId, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { isZoneOfCivilClass } from "./site-zoning";
import { formatter } from "./site-yield";
import {
  EDGE_ROLES,
  evaluateUncheckedZoningEnvelope,
  type UncheckedZoningEnvelopeInput,
  type ZoningEnvelopeInput,
  type ZoningEnvelopeResult,
} from "./zoning-envelope";
import { evaluateUncheckedZoningCheck, type ZoningCheckResult } from "./zoning-check";

/**
 * The zoning envelope as a live calculation sheet (`CALC_SHEET_POINT`). The
 * block's subject is the parcel; its options are the edge roles, stated
 * setbacks, and optional bulk controls (height cap with measurement basis,
 * max lot coverage, max FAR, and optional live massing check), flat. Each
 * time the sheet draws or prints, the template derives the footprint (and
 * 3D envelope / massing check when requested) again from the parcel and
 * building geometry as they are now. Nothing is cached.
 */

export const ZONING_ENVELOPE_SHEET_ID = "civil.zoning_envelope";

const MM2_PER_FT2 = 304.8 * 304.8;
const FT3_PER_M3 = 35.31466672148859;

export interface ZoningEnvelopeSheetInput extends ZoningEnvelopeInput {
  /** When true, also evaluates real modeled building footprint, height, coverage, and FAR against the derived envelope. */
  readonly checkMassing?: boolean;
  /** Optional massing option group id to check when `checkMassing` is true. */
  readonly groupId?: string;
}

/** An envelope input as a sheet block's subject and flat options. Roles are one comma-separated string. */
export function zoningEnvelopeSheetOptions(input: ZoningEnvelopeSheetInput): { readonly subjectId: string; readonly options: Readonly<Record<string, string | number | boolean>> } {
  const o: Record<string, string | number | boolean> = { display: input.display };
  if (input.edges !== undefined) o.edges = input.edges.join(",");
  if (input.drawnZoneId !== undefined) o.drawnZoneId = input.drawnZoneId;
  if (input.baseElevationMm !== undefined) o.baseElevationMm = input.baseElevationMm;
  if (input.recordedLotAreaMm2 !== undefined) o.recordedLotAreaMm2 = input.recordedLotAreaMm2;
  if (input.lotAreaBasis !== undefined) o.lotAreaBasis = input.lotAreaBasis;
  if (input.checkMassing !== undefined) o.checkMassing = input.checkMassing;
  if (input.groupId !== undefined) o.groupId = input.groupId;
  for (const role of EDGE_ROLES) {
    const s = input.setbacks?.[role];
    if (!s) continue;
    o[role] = "fromParcel" in s ? "parcel" : s.valueMm;
    if (s.source !== undefined) o[`${role}Source`] = s.source;
    if (s.verified !== undefined) o[`${role}Verified`] = s.verified;
  }
  if (input.heightCap) {
    const hc = input.heightCap;
    o.heightCap = "fromParcel" in hc ? "parcel" : "none" in hc ? "none" : hc.valueMm;
    if ("basis" in hc && hc.basis !== undefined) o.heightCapBasis = hc.basis;
    if (hc.source !== undefined) o.heightCapSource = hc.source;
    if (hc.verified !== undefined) o.heightCapVerified = hc.verified;
  }
  if (input.maxLotCoverage) {
    const cov = input.maxLotCoverage;
    o.maxLotCoverage = "fromParcel" in cov ? "parcel" : "none" in cov ? "none" : cov.value;
    if (cov.source !== undefined) o.maxLotCoverageSource = cov.source;
    if (cov.verified !== undefined) o.maxLotCoverageVerified = cov.verified;
  }
  if (input.maxFar) {
    const far = input.maxFar;
    o.maxFar = "fromParcel" in far ? "parcel" : "none" in far ? "none" : far.value;
    if (far.source !== undefined) o.maxFarSource = far.source;
    if (far.verified !== undefined) o.maxFarVerified = far.verified;
  }
  return { subjectId: input.parcelId, options: o };
}

/** The envelope input back from a block's subject and options. A wrong type is passed on, so the read refuses it by name. */
export function zoningEnvelopeInputFromSheet(subjectId: string, options: Readonly<Record<string, unknown>> = {}): UncheckedZoningEnvelopeInput & { readonly groupId?: unknown } {
  const has = (key: string) => options[key] !== undefined;
  const setbacks: Record<string, unknown> = {};
  for (const role of EDGE_ROLES) {
    if (!has(role)) continue;
    const verified = has(`${role}Verified`) ? { verified: options[`${role}Verified`] } : {};
    const source = has(`${role}Source`) ? { source: options[`${role}Source`] } : {};
    setbacks[role] = options[role] === "parcel" ? { fromParcel: true, ...source, ...verified } : { valueMm: options[role], ...source, ...verified };
  }
  const edges = options.edges;
  let heightCap: unknown;
  if (has("heightCap")) {
    const verified = has("heightCapVerified") ? { verified: options.heightCapVerified } : {};
    const source = has("heightCapSource") ? { source: options.heightCapSource } : {};
    const basis = has("heightCapBasis") ? { basis: options.heightCapBasis } : {};
    heightCap = options.heightCap === "parcel"
      ? { fromParcel: true, ...basis, ...source, ...verified }
      : options.heightCap === "none"
        ? { none: true, ...source, ...verified }
        : { valueMm: options.heightCap, ...basis, ...source, ...verified };
  }
  let maxLotCoverage: unknown;
  if (has("maxLotCoverage")) {
    const verified = has("maxLotCoverageVerified") ? { verified: options.maxLotCoverageVerified } : {};
    const source = has("maxLotCoverageSource") ? { source: options.maxLotCoverageSource } : {};
    maxLotCoverage = options.maxLotCoverage === "parcel"
      ? { fromParcel: true, ...source, ...verified }
      : options.maxLotCoverage === "none"
        ? { none: true, ...source, ...verified }
        : { value: options.maxLotCoverage, ...source, ...verified };
  }
  let maxFar: unknown;
  if (has("maxFar")) {
    const verified = has("maxFarVerified") ? { verified: options.maxFarVerified } : {};
    const source = has("maxFarSource") ? { source: options.maxFarSource } : {};
    maxFar = options.maxFar === "parcel"
      ? { fromParcel: true, ...source, ...verified }
      : options.maxFar === "none"
        ? { none: true, ...source, ...verified }
        : { value: options.maxFar, ...source, ...verified };
  }
  return {
    parcelId: subjectId,
    display: options.display,
    ...(edges === undefined ? {} : { edges: typeof edges === "string" ? edges.split(",").map((r) => r.trim()) : edges }),
    setbacks,
    ...(heightCap !== undefined ? { heightCap } : {}),
    ...(has("baseElevationMm") ? { baseElevationMm: options.baseElevationMm } : {}),
    ...(maxLotCoverage !== undefined ? { maxLotCoverage } : {}),
    ...(maxFar !== undefined ? { maxFar } : {}),
    ...(has("recordedLotAreaMm2") ? { recordedLotAreaMm2: options.recordedLotAreaMm2 } : {}),
    ...(has("lotAreaBasis") ? { lotAreaBasis: options.lotAreaBasis } : {}),
    ...(has("drawnZoneId") ? { drawnZoneId: options.drawnZoneId } : {}),
    ...(has("groupId") ? { groupId: options.groupId } : {}),
  };
}

/** The words the sheet prints for an envelope's state. */
export function zoningEnvelopeStateWords(env: Pick<ZoningEnvelopeResult, "state" | "missing" | "geometry">): string {
  if (env.state === "derived") return env.geometry === "approximate" ? "DERIVED (APPROXIMATE)" : "DERIVED";
  if (env.state === "blocked") return "NOT DERIVED";
  return env.missing.length > 0 ? "NOT CHECKED (MISSING INPUT)" : "NOT CHECKED (UNVERIFIED)";
}

function controlResultWords(result: "pass" | "fail" | "not_checked" | "not_set"): string {
  if (result === "pass") return "PASS";
  if (result === "fail") return "FAIL";
  if (result === "not_set") return "NOT SET";
  return "NOT CHECKED";
}

/** The sheet spec for a worked envelope (optionally accompanied by a live massing check). */
export function zoningEnvelopeSheetSpec(env: ZoningEnvelopeResult, check?: ZoningCheckResult): CalcSheetSpec {
  const metric = env.display === "metric";
  const fmt = formatter(env.display);
  const areaUnit = metric ? "m²" : "sf";
  const area = (mm2: number | null) => (mm2 === null ? Number.NaN : Math.round(mm2 / (metric ? 1e6 : MM2_PER_FT2)));
  const env3d = env.envelope3d;
  const volUnit = metric ? "m³" : "ft³";
  const volValue = env3d === null ? Number.NaN : Math.round(metric ? env3d.maxEnvelopeVolumeM3 : env3d.maxEnvelopeVolumeM3 * FT3_PER_M3);

  const inputs: CalcSheetInput[] = [
    { key: "parcel_area", label: "Parcel area", unit: areaUnit, bind: { from: "typed", value: area(env.parcelAreaMm2) }, basis: env.lotArea.basisNote },
    {
      key: "footprint_area", label: "Buildable footprint", unit: areaUnit, bind: { from: "typed", value: area(env.footprintAreaMm2) },
      basis: env.footprint === null ? "not derived" : env.geometry === "approximate" ? "Each edge moved in by its setback, corners mitred (approximate)" : "Parcel cut by each edge's setback line",
    },
    ...(env3d ? [{
      key: "envelope_volume",
      label: "Max 3D envelope volume",
      unit: volUnit,
      bind: { from: "typed" as const, value: volValue },
      basis: `Footprint extruded ${fmt.length(env3d.heightCapMm)} (${env3d.heightBasis}) from ${fmt.length(env3d.baseElevationMm)} to ${fmt.length(env3d.topElevationMm)}${env3d.approximate ? " (approximate)" : ""}`,
    }] : []),
  ];

  const hasRecordedControlBasis = env.basisSummary.inputs.some((i) => i.basis !== null);
  const resultRows: string[][] = [
    ["Result", zoningEnvelopeStateWords(env)],
    ...(check ? [["Massing check", check.overall === "pass" ? "PASS" : check.overall === "fail" ? "FAIL" : check.overall === "blocked" ? "BLOCKED" : "NOT CHECKED"]] : []),
    ...(hasRecordedControlBasis ? [["Control basis", env.basisSummary.summary]] : []),
    ...(env.drawn ? [["Drawn setback zone", env.drawn.message]] : []),
    ...env.reasons.map((r) => ["Why", r]),
  ];

  const hasTypedControls = check !== undefined || env.controls.some((c) => c.control !== "setbacks" && c.status !== "not_set");
  const controlsSection = check
    ? [{
      title: "Zoning controls & massing check",
      headers: ["Control", "Provided", "Limit", "Source", "Checked", "Result"],
      rows: check.controls.map((c) => [
        c.label,
        c.value,
        c.limit,
        c.source ?? "not set",
        c.result === "not_set" ? "—" : c.verified ? "verified" : "UNVERIFIED",
        controlResultWords(c.result),
      ]),
    }]
    : hasTypedControls
      ? [{
        title: "Zoning controls",
        headers: ["Control", "Limit", "Source", "Checked", "Status"],
        rows: env.controls.map((c) => [
          c.label,
          c.limit,
          c.source ?? "not set",
          c.status === "not_set" ? "—" : c.verified ? "verified" : "UNVERIFIED",
          c.status === "not_set" ? "NOT SET" : c.status === "verified" ? "VERIFIED" : c.status === "none" ? "NONE APPLIES" : "UNVERIFIED",
        ]),
      }]
      : [];

  const readIds = new Set<string>([env.parcelId]);
  if (env.drawn) readIds.add(env.drawn.zoneId);
  if (check) {
    for (const id of check.building.floorIds) readIds.add(id);
    for (const id of check.building.roofIds) readIds.add(id);
    if (check.building.highestElementId) readIds.add(check.building.highestElementId);
  }

  return {
    template: ZONING_ENVELOPE_SHEET_ID,
    title: `Zoning envelope: ${env.parcelName ?? env.parcelId}`,
    inputs,
    lookups: [],
    steps: [],
    checks: [],
    citations: [],
    sections: [
      {
        title: "Setback per edge",
        headers: ["Edge", "Role", "Length", "Setback", "Source", "Checked"],
        rows: env.edges.map((e) => [
          String(e.index), e.role ?? "—", fmt.length(e.lengthMm), e.setbackMm === null ? "—" : fmt.length(e.setbackMm),
          e.source ?? "not stated", e.setbackMm === null ? "—" : e.verified ? "verified" : "UNVERIFIED",
        ]),
      },
      ...controlsSection,
      { title: "Result", headers: ["Line", "Detail"], rows: resultRows },
    ],
    result: { key: "footprint_area", label: "Buildable footprint" },
    reads: [...readIds].map(asElementId),
  };
}

export const ZONING_ENVELOPE_SHEET: CalcSheetTemplateRow = {
  id: ZONING_ENVELOPE_SHEET_ID,
  label: "Zoning envelope",
  discipline: "civil",
  subjectKinds: ["zone"],
  additionalReads(_model, request) {
    // A setback drawn after a report was cached can become the parcel's match;
    // when checking massing, floor/roof/wall/level edits must also refresh the sheet.
    const id = request.options?.drawnZoneId;
    const checksMassing = request.options?.checkMassing === true;
    return (el) => {
      if (id !== undefined ? el.id === id : el.kind === "zone" && isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.setback)) return true;
      if (checksMassing && (el.kind === "slab" || el.kind === "wall" || el.kind === "level" || el.kind === "architecture.roof")) return true;
      return false;
    };
  },
  build(model: ModelState, request) {
    if (!request.subjectId) return { refused: "Pick the parcel (a civil.parcel zone) this envelope is for." };
    const options = request.options?.display === "model" ? { ...request.options, display: unitSystemOf(model) } : request.options;
    const parsedInput = zoningEnvelopeInputFromSheet(request.subjectId, options);
    if (options?.checkMassing === true) {
      const check = evaluateUncheckedZoningCheck(model, parsedInput, { complete: true, holdsAll: () => true });
      if ("refused" in check) return { refused: `Zoning envelope: ${check.refused}` };
      if (check.envelope.state === "blocked" && check.envelope.edges.length === 0) return { refused: `Zoning envelope: ${check.reasons.join(" ")}` };
      return zoningEnvelopeSheetSpec(check.envelope, check);
    }
    const { groupId: _ignored, ...envOnly } = parsedInput;
    const env = evaluateUncheckedZoningEnvelope(model, envOnly, { complete: true, holdsAll: () => true });
    if ("refused" in env) return { refused: `Zoning envelope: ${env.refused}` };
    if (env.state === "blocked" && env.edges.length === 0) return { refused: `Zoning envelope: ${env.reasons.join(" ")}` };
    return zoningEnvelopeSheetSpec(env);
  },
};
