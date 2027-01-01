// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `plumbing.oilInterceptor` and `plumbing.oilInterceptorBlock`:
 * IPC §1003.4, ASPE PEDH Vol. 2, and API Publication 421 sand & oil separator /
 * interceptor sizing (`plumbing.oil_interceptor`) and its live calc sheet block.
 * The kit imports no plumbing add-on: it validates options upfront, runs
 * `ctx.calc({ calc: "plumbing.oil_interceptor", inputs })`, and places the live
 * block via `documents.placeCalcBlock`.
 */

export type OilInterceptorServiceMode =
  | "parking_garage"
  | "repair_garage"
  | "car_wash"
  | "hydraulic_elevator"
  | "industrial_wash_bay"
  | "custom";

export interface OilInterceptorSpec {
  readonly service_mode?: OilInterceptorServiceMode;
  readonly drained_area_sqft?: number;
  readonly design_flow_gpm?: number;
  readonly floor_drain_count?: number;
  readonly floor_drain_gpm_each?: number;
  readonly hose_station_count?: number;
  readonly hose_station_gpm_each?: number;
  readonly additional_flow_gpm?: number;
  readonly elevator_oil_reservoir_gal?: number;
  readonly oil_sg?: number;
  readonly water_temp_f?: number;
  readonly droplet_diameter_microns?: number;
  readonly turbulence_factor?: number;
  readonly min_retention_min?: number;
  readonly sediment_storage_pct?: number;
  readonly min_oil_storage_pct?: number;
  readonly provided_volume_gal?: number;
  readonly provided_oil_storage_gal?: number;
  readonly liquid_depth_in?: number;
  readonly water_seal_in?: number;
  readonly vent_diameter_in?: number;
  readonly length_ft?: number;
  readonly width_ft?: number;
  readonly surface_area_ft2?: number;
  readonly aspect_ratio_l_to_w?: number;
  readonly coalescing_plate_pack?: boolean;
  readonly coalescing_area_factor?: number;
}

export interface OilInterceptorCheckRow {
  readonly key: string;
  readonly label: string;
  readonly provided: string;
  readonly required: string;
  readonly pass: boolean;
  readonly basis: string;
}

export interface OilInterceptorChecks {
  readonly volumeOk: boolean;
  readonly depthOk: boolean;
  readonly waterSealOk: boolean;
  readonly retentionOk: boolean;
  readonly stokesSurfaceOk: boolean;
  readonly horizontalVelocityOk: boolean;
  readonly oilStorageOk: boolean;
  readonly ventOk: boolean;
  readonly overallPass: boolean;
}

export interface OilInterceptorResult {
  readonly runKey: string;
  readonly status: "PASS" | "FAIL";
  readonly serviceMode: OilInterceptorServiceMode;
  readonly serviceLabel: string;
  readonly flowSource: "explicit" | "derived";
  readonly designFlowGpm: number;
  readonly designFlowCfm: number;
  readonly drainedAreaSqft: number;
  readonly ipcMinVolumeFt3: number;
  readonly ipcMinVolumeGal: number;
  readonly stokesRiseVelocityFpm: number;
  readonly requiredSurfaceAreaFt2: number;
  readonly providedSurfaceAreaFt2: number;
  readonly horizontalVelocityFpm: number;
  readonly maxHorizontalVelocityFpm: number;
  readonly effectiveLiquidVolumeGal: number;
  readonly actualRetentionMin: number;
  readonly requiredVolumeGal: number;
  readonly governingVolumeBasis: "ipc_area" | "retention_time" | "stokes_surface" | "elevator_oil_reservoir";
  readonly recommendedStandardSizeGal: number;
  readonly volumeAutoSelected: boolean;
  readonly evaluatedVolumeGal: number;
  readonly requiredOilStorageGal: number;
  readonly providedOilStorageGal: number;
  readonly checks: OilInterceptorChecks;
  readonly checkRows: readonly OilInterceptorCheckRow[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export interface OilInterceptorBlockSpec {
  /** Target sheet id or number (e.g. "P-515"). */
  readonly sheet: string;
  /** Top-left placement corner on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** IPC 1003.4 / ASPE Vol. 2 / API 421 sand & oil interceptor sizing inputs. */
  readonly inputs: OilInterceptorSpec;
  /** Optional title heading above the live calc block. */
  readonly title?: string;
  /** Optional equipment mark appended to the block heading (e.g. "OI-1"). */
  readonly mark?: string;
  /** Optional drawing item id. */
  readonly id?: string;
  /** Optional text size for the placed table. */
  readonly textSize?: Measure;
}

export interface OilInterceptorBlockResult {
  readonly itemId: string;
  readonly template: "plumbing.oil_interceptor";
  readonly options: Readonly<Record<string, string>>;
  readonly result: OilInterceptorResult;
}

const OIL_INTERCEPTOR_OPTIONS = knownOptionKeys<OilInterceptorSpec>({
  service_mode: true,
  drained_area_sqft: true,
  design_flow_gpm: true,
  floor_drain_count: true,
  floor_drain_gpm_each: true,
  hose_station_count: true,
  hose_station_gpm_each: true,
  additional_flow_gpm: true,
  elevator_oil_reservoir_gal: true,
  oil_sg: true,
  water_temp_f: true,
  droplet_diameter_microns: true,
  turbulence_factor: true,
  min_retention_min: true,
  sediment_storage_pct: true,
  min_oil_storage_pct: true,
  provided_volume_gal: true,
  provided_oil_storage_gal: true,
  liquid_depth_in: true,
  water_seal_in: true,
  vent_diameter_in: true,
  length_ft: true,
  width_ft: true,
  surface_area_ft2: true,
  aspect_ratio_l_to_w: true,
  coalescing_plate_pack: true,
  coalescing_area_factor: true,
});

const OIL_INTERCEPTOR_BLOCK_OPTIONS = knownOptionKeys<OilInterceptorBlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

function validateOilInterceptorOptions(spec: OilInterceptorSpec, helper: string): void {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}: pass an IPC 1003.4 / API 421 oil interceptor sizing object.`);
  }
  assertKnownOptions(spec, OIL_INTERCEPTOR_OPTIONS, helper);
}

interface RawOilInterceptorDetail {
  readonly serviceMode: OilInterceptorServiceMode;
  readonly serviceLabel: string;
  readonly flowSource: "explicit" | "derived";
  readonly designFlowGpm: number;
  readonly designFlowCfm: number;
  readonly drainedAreaSqft: number;
  readonly ipcMinVolumeFt3: number;
  readonly ipcMinVolumeGal: number;
  readonly stokesRiseVelocityFpm: number;
  readonly requiredSurfaceAreaFt2: number;
  readonly providedSurfaceAreaFt2: number;
  readonly horizontalVelocityFpm: number;
  readonly maxHorizontalVelocityFpm: number;
  readonly effectiveLiquidVolumeGal: number;
  readonly actualRetentionMin: number;
  readonly requiredVolumeGal: number;
  readonly governingVolumeBasis: "ipc_area" | "retention_time" | "stokes_surface" | "elevator_oil_reservoir";
  readonly recommendedStandardSizeGal: number;
  readonly volumeAutoSelected: boolean;
  readonly evaluatedVolumeGal: number;
  readonly requiredOilStorageGal: number;
  readonly providedOilStorageGal: number;
  readonly checks: OilInterceptorChecks;
  readonly checkRows: readonly OilInterceptorCheckRow[];
  readonly status: "PASS" | "FAIL";
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

/**
 * Runs the registered IPC §1003.4 / ASPE Vol. 2 / API 421 sand & oil
 * interceptor sizing calculation (`plumbing.oil_interceptor`) through
 * `ctx.calc`. Refuses unknown options and invalid inputs fail-closed.
 */
export function oilInterceptor(ctx: ScriptContext, spec: OilInterceptorSpec): OilInterceptorResult {
  assertKnownOptions(spec, OIL_INTERCEPTOR_OPTIONS, "plumbing.oilInterceptor");
  validateOilInterceptorOptions(spec, "plumbing.oilInterceptor");
  const outcome = ctx.calc({ calc: "plumbing.oil_interceptor", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`plumbing.oilInterceptor: ${outcome.reason}`);
  const errIssue = outcome.run.issues.find((i) => i.severity === "error");
  if (errIssue) throw new ScriptRunError(`plumbing.oilInterceptor: ${errIssue.message}`);
  const detail = outcome.run.detail as RawOilInterceptorDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("plumbing.oilInterceptor: calculation returned no structured detail.");
  }
  return {
    runKey: outcome.run.runKey,
    status: detail.status,
    serviceMode: detail.serviceMode,
    serviceLabel: detail.serviceLabel,
    flowSource: detail.flowSource,
    designFlowGpm: round(detail.designFlowGpm, 3),
    designFlowCfm: round(detail.designFlowCfm, 4),
    drainedAreaSqft: round(detail.drainedAreaSqft, 2),
    ipcMinVolumeFt3: round(detail.ipcMinVolumeFt3, 2),
    ipcMinVolumeGal: round(detail.ipcMinVolumeGal, 2),
    stokesRiseVelocityFpm: round(detail.stokesRiseVelocityFpm, 4),
    requiredSurfaceAreaFt2: round(detail.requiredSurfaceAreaFt2, 3),
    providedSurfaceAreaFt2: round(detail.providedSurfaceAreaFt2, 3),
    horizontalVelocityFpm: round(detail.horizontalVelocityFpm, 4),
    maxHorizontalVelocityFpm: round(detail.maxHorizontalVelocityFpm, 4),
    effectiveLiquidVolumeGal: round(detail.effectiveLiquidVolumeGal, 2),
    actualRetentionMin: round(detail.actualRetentionMin, 3),
    requiredVolumeGal: round(detail.requiredVolumeGal, 2),
    governingVolumeBasis: detail.governingVolumeBasis,
    recommendedStandardSizeGal: detail.recommendedStandardSizeGal,
    volumeAutoSelected: detail.volumeAutoSelected,
    evaluatedVolumeGal: round(detail.evaluatedVolumeGal, 2),
    requiredOilStorageGal: round(detail.requiredOilStorageGal, 2),
    providedOilStorageGal: round(detail.providedOilStorageGal, 2),
    checks: detail.checks,
    checkRows: detail.checkRows,
    warnings: detail.warnings,
    assumptions: detail.assumptions,
  };
}

/**
 * Validates and runs the IPC §1003.4 / ASPE Vol. 2 / API 421 sand & oil
 * interceptor sizing calculation, encodes chunked calc-block options
 * (`oi0`, `oi1`, ...), and places the live `plumbing.oil_interceptor` calc
 * sheet block on `spec.sheet` at `spec.at`.
 */
export function oilInterceptorBlock(ctx: ScriptContext, spec: OilInterceptorBlockSpec): OilInterceptorBlockResult {
  assertKnownOptions(spec, OIL_INTERCEPTOR_BLOCK_OPTIONS, "plumbing.oilInterceptorBlock");
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("plumbing.oilInterceptorBlock: pass { sheet, at, inputs, title?, mark?, id?, textSize? }.");
  }
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("plumbing.oilInterceptorBlock: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("plumbing.oilInterceptorBlock: at must be a sheet coordinate { x, y }.");
  }
  validateOilInterceptorOptions(spec.inputs, "plumbing.oilInterceptorBlock inputs");

  const result = oilInterceptor(ctx, spec.inputs);
  const options: Record<string, string> = optionPieces("oi", JSON.stringify(spec.inputs));
  if (spec.mark !== undefined && spec.mark.trim().length > 0) {
    options.mark = spec.mark.trim();
  }
  const title =
    spec.title ??
    `SAND & OIL INTERCEPTOR SIZING${spec.mark && spec.mark.trim() ? ` - ${spec.mark.trim()}` : ""} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "plumbing.oil_interceptor", spec.at, {
    title,
    caption: "IPC 1003.4 / API 421 sand and oil interceptor sizing",
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "plumbing.oil_interceptor",
    options,
    result,
  };
}
