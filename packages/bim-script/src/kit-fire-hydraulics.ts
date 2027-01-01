// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `plumbing.fireHydraulics` and `plumbing.fireHydraulicsBlock`:
 * NFPA 13 (2022) Hazen-Williams fire sprinkler remote branch-line and feed-main
 * hydraulic demand calculator (`plumbing.fire_hydraulics`) and its live calc
 * sheet block. The kit imports no plumbing add-on: it validates options upfront,
 * runs `ctx.calc({ calc: "plumbing.fire_hydraulics", inputs })`, and places the
 * live block via `documents.placeCalcBlock`.
 */

export type FirePipeSchedule =
  | "sch40_steel"
  | "sch10_steel"
  | "cpvc"
  | "copper_l"
  | "copper_k"
  | "ductile_iron_cl52";

export type FireHazardClass =
  | "light"
  | "ordinary_1"
  | "ordinary_2"
  | "extra_1"
  | "extra_2"
  | "custom";

export type FireSystemType = "wet" | "dry";

export type FireFittingKind =
  | "elbow_45"
  | "elbow_90"
  | "elbow_90_long"
  | "tee_90"
  | "butterfly_valve"
  | "gate_valve"
  | "swing_check"
  | "alarm_valve"
  | "custom";

export interface FireFittingSpec {
  readonly kind: FireFittingKind;
  readonly count: number;
  /** Required only when `kind: "custom"` (manufacturer equivalent length in ft). */
  readonly equivalent_length_ft?: number;
}

export interface FireBranchHeadSpec {
  readonly id?: string;
  readonly k_factor: number;
  readonly coverage_area_sqft: number;
  readonly length_to_next_ft: number;
  readonly nominal_size_in?: number;
  readonly pipe_schedule?: FirePipeSchedule;
  readonly internal_diameter_in?: number;
  readonly c_factor?: number;
  /** Upstream/head elevation minus downstream/supply elevation (ft); positive adds +0.433 psi/ft. */
  readonly elevation_rise_ft?: number;
  readonly fittings?: readonly FireFittingSpec[];
}

export interface FireMainSegmentSpec {
  readonly name: string;
  readonly nominal_size_in?: number;
  readonly pipe_schedule?: FirePipeSchedule;
  readonly internal_diameter_in?: number;
  readonly c_factor?: number;
  readonly length_ft: number;
  /** Upstream elevation minus downstream/supply elevation (ft); positive adds +0.433 psi/ft. */
  readonly elevation_rise_ft?: number;
  readonly fittings?: readonly FireFittingSpec[];
  /** Explicit additional flow (gpm) entering at the start of this segment. */
  readonly added_flow_gpm?: number;
  /** Equivalent branch lines solved head by head at the pressure at this junction. */
  readonly add_equivalent_branch_lines?: number;
  /** Mark the riser segment to inject `inside_hose_gpm` so inside hose friction flows through riser and underground. */
  readonly add_inside_hose?: boolean;
  /** Explicit fixed pressure loss (psi) for an inline device such as a backflow preventer. */
  readonly device_loss_psi?: number;
  readonly device_label?: string;
}

export interface FireWaterSupplySpec {
  readonly static_psi: number;
  readonly residual_psi: number;
  readonly test_flow_gpm: number;
  readonly safety_margin_psi?: number;
  readonly source?: string;
}

export interface FireHydraulicsSpec {
  readonly hazard_class?: FireHazardClass;
  readonly design_density_gpm_sqft: number;
  /** Minimum sprinkler operating pressure (psi); defaults to 7.0 psi per NFPA 13 §28.2.4.11. */
  readonly min_operating_psi?: number;
  readonly system_type?: FireSystemType;
  readonly pipe_schedule?: FirePipeSchedule;
  readonly c_factor?: number;
  readonly active_branch_lines?: number;
  /** Remote sprinkler heads ordered from most remote end head #1 back to the cross main. */
  readonly branch_heads: readonly FireBranchHeadSpec[];
  /** Cross main, feed main, riser, and underground segments ordered from remote cross-main junction to POC. */
  readonly main_segments?: readonly FireMainSegmentSpec[];
  readonly inside_hose_gpm?: number;
  readonly outside_hose_gpm?: number;
  readonly device_loss_psi?: number;
  readonly device_label?: string;
  readonly water_supply: FireWaterSupplySpec;
}

export interface FireHydraulicsHeadOutput {
  readonly id: string;
  readonly kFactor: number;
  readonly coverageAreaSqft: number;
  readonly requiredDensityFlowGpm: number;
  readonly pressurePsi: number;
  readonly dischargeGpm: number;
  readonly cumulativeFlowGpm: number;
  readonly minPressureFloorGoverned: boolean;
  readonly densityMet: boolean;
  readonly basis: string;
}

export interface FireHydraulicsSegmentOutput {
  readonly scope: "branch" | "main";
  readonly name: string;
  readonly nominalSizeIn: number | null;
  readonly pipeSchedule: FirePipeSchedule | null;
  readonly internalDiameterIn: number;
  readonly cFactor: number;
  readonly cBasis: string;
  readonly flowGpm: number;
  readonly addedFlowGpm: number;
  readonly addedBranchFlowGpm: number;
  readonly addedInsideHoseGpm: number;
  readonly lengthFt: number;
  readonly fittingEquivalentLengthFt: number;
  readonly fittingSummary: string;
  readonly totalLengthFt: number;
  readonly frictionPsiPerFt: number;
  readonly frictionLossPsi: number;
  readonly elevationRiseFt: number;
  readonly elevationLossPsi: number;
  readonly deviceLossPsi: number;
  readonly deviceLabel: string | null;
  readonly velocityFps: number;
  readonly startPressurePsi: number;
  readonly endPressurePsi: number;
  readonly basis: string;
}

export interface FireHydraulicsSupplyOutput {
  readonly staticPsi: number;
  readonly residualPsi: number;
  readonly testFlowGpm: number;
  readonly sprinklerAndInsideFlowGpm: number;
  readonly outsideHoseGpm: number;
  readonly totalFlowGpm: number;
  readonly demandPsi: number;
  readonly availablePsi: number;
  readonly availablePsiRaw: number;
  readonly marginPsi: number;
  readonly safetyMarginPsi: number;
  readonly utilization: number | null;
  readonly status: "PASS" | "FAIL";
  readonly extrapolated: boolean;
  readonly source: string;
}

export interface FireHydraulicsResult {
  readonly runKey: string;
  /** PASS only when the supply margin passes and every head, on the remote branch and on added equivalent branch lines, gets its design density and minimum pressure; `supply.status` is the supply margin alone. */
  readonly status: "PASS" | "FAIL";
  readonly remoteHeadPressurePsi: number;
  readonly remoteHeadFlowGpm: number;
  readonly branchFlowGpm: number;
  readonly crossMainPressurePsi: number;
  readonly branchKFactor: number;
  readonly sprinklerAndInsideFlowGpm: number;
  readonly totalFlowGpm: number;
  readonly totalFrictionLossPsi: number;
  readonly totalElevationPsi: number;
  readonly totalDeviceLossPsi: number;
  readonly demandPressurePsi: number;
  readonly availableSupplyPsi: number;
  readonly pressureMarginPsi: number;
  readonly utilization: number | null;
  readonly maxVelocityFps: number;
  readonly heads: readonly FireHydraulicsHeadOutput[];
  readonly branchSegments: readonly FireHydraulicsSegmentOutput[];
  readonly mainSegments: readonly FireHydraulicsSegmentOutput[];
  readonly supply: FireHydraulicsSupplyOutput;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export interface FireHydraulicsBlockSpec {
  /** Target sheet id or number (e.g. "FP-101"). */
  readonly sheet: string;
  /** Top-left placement corner on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** NFPA 13 hydraulic demand inputs. */
  readonly inputs: FireHydraulicsSpec;
  /** Optional title heading above the live calc block. */
  readonly title?: string;
  /** Optional riser or zone mark appended to the block heading (e.g. "Riser R-1"). */
  readonly mark?: string;
  /** Optional drawing item id. */
  readonly id?: string;
  /** Optional text size for the placed table. */
  readonly textSize?: Measure;
}

export interface FireHydraulicsBlockResult {
  readonly itemId: string;
  readonly template: "plumbing.fire_hydraulics";
  readonly options: Readonly<Record<string, string>>;
  readonly result: FireHydraulicsResult;
}

const FIRE_HYDRAULICS_OPTIONS = knownOptionKeys<FireHydraulicsSpec>({
  hazard_class: true,
  design_density_gpm_sqft: true,
  min_operating_psi: true,
  system_type: true,
  pipe_schedule: true,
  c_factor: true,
  active_branch_lines: true,
  branch_heads: true,
  main_segments: true,
  inside_hose_gpm: true,
  outside_hose_gpm: true,
  device_loss_psi: true,
  device_label: true,
  water_supply: true,
});

const FIRE_HEAD_OPTIONS = knownOptionKeys<FireBranchHeadSpec>({
  id: true,
  k_factor: true,
  coverage_area_sqft: true,
  length_to_next_ft: true,
  nominal_size_in: true,
  pipe_schedule: true,
  internal_diameter_in: true,
  c_factor: true,
  elevation_rise_ft: true,
  fittings: true,
});

const FIRE_MAIN_OPTIONS = knownOptionKeys<FireMainSegmentSpec>({
  name: true,
  nominal_size_in: true,
  pipe_schedule: true,
  internal_diameter_in: true,
  c_factor: true,
  length_ft: true,
  elevation_rise_ft: true,
  fittings: true,
  added_flow_gpm: true,
  add_equivalent_branch_lines: true,
  add_inside_hose: true,
  device_loss_psi: true,
  device_label: true,
});

const FIRE_FITTING_OPTIONS = knownOptionKeys<FireFittingSpec>({
  kind: true,
  count: true,
  equivalent_length_ft: true,
});

const FIRE_SUPPLY_OPTIONS = knownOptionKeys<FireWaterSupplySpec>({
  static_psi: true,
  residual_psi: true,
  test_flow_gpm: true,
  safety_margin_psi: true,
  source: true,
});

const FIRE_BLOCK_OPTIONS = knownOptionKeys<FireHydraulicsBlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

function validateFireHydraulicsOptions(spec: FireHydraulicsSpec, helper: string): void {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}: pass an NFPA 13 hydraulic demand object with design_density_gpm_sqft, branch_heads, and water_supply.`);
  }
  assertKnownOptions(spec, FIRE_HYDRAULICS_OPTIONS, helper);
  if (spec.water_supply !== undefined) {
    assertKnownOptions(spec.water_supply, FIRE_SUPPLY_OPTIONS, `${helper} water_supply`);
  }
  const heads: readonly unknown[] = Array.isArray(spec.branch_heads) ? spec.branch_heads : [];
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i];
    if (h !== null && typeof h === "object" && !Array.isArray(h)) {
      assertKnownOptions(h, FIRE_HEAD_OPTIONS, `${helper} branch_heads[${i}]`);
      const fittingsField = (h as { readonly fittings?: unknown }).fittings;
      const fittings: readonly unknown[] = Array.isArray(fittingsField) ? fittingsField : [];
      for (let j = 0; j < fittings.length; j++) {
        const f = fittings[j];
        if (f !== null && typeof f === "object" && !Array.isArray(f)) {
          assertKnownOptions(f, FIRE_FITTING_OPTIONS, `${helper} branch_heads[${i}].fittings[${j}]`);
        }
      }
    }
  }
  const mains: readonly unknown[] = Array.isArray(spec.main_segments) ? spec.main_segments : [];
  for (let i = 0; i < mains.length; i++) {
    const m = mains[i];
    if (m !== null && typeof m === "object" && !Array.isArray(m)) {
      assertKnownOptions(m, FIRE_MAIN_OPTIONS, `${helper} main_segments[${i}]`);
      const fittingsField = (m as { readonly fittings?: unknown }).fittings;
      const fittings: readonly unknown[] = Array.isArray(fittingsField) ? fittingsField : [];
      for (let j = 0; j < fittings.length; j++) {
        const f = fittings[j];
        if (f !== null && typeof f === "object" && !Array.isArray(f)) {
          assertKnownOptions(f, FIRE_FITTING_OPTIONS, `${helper} main_segments[${i}].fittings[${j}]`);
        }
      }
    }
  }
}

interface RawFireHydraulicsDetail {
  readonly status: "PASS" | "FAIL";
  readonly remoteHead: { readonly pressurePsi: number; readonly flowGpm: number };
  readonly branchSummary: { readonly branchFlowGpm: number; readonly crossMainPressurePsi: number; readonly branchKFactor: number };
  readonly heads: readonly FireHydraulicsHeadOutput[];
  readonly branchSegments: readonly FireHydraulicsSegmentOutput[];
  readonly mainSegments: readonly FireHydraulicsSegmentOutput[];
  readonly totals: {
    readonly totalFrictionLossPsi: number;
    readonly totalElevationPsi: number;
    readonly totalDeviceLossPsi: number;
    readonly demandPressurePsi: number;
    readonly maxVelocityFps: number;
  };
  readonly supply: FireHydraulicsSupplyOutput;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

/**
 * Runs the registered NFPA 13 (2022) Hazen-Williams fire sprinkler hydraulic demand
 * calculation (`plumbing.fire_hydraulics`) through `ctx.calc`. Refuses unknown
 * options and invalid hydraulic inputs fail-closed.
 */
export function fireHydraulics(ctx: ScriptContext, spec: FireHydraulicsSpec): FireHydraulicsResult {
  validateFireHydraulicsOptions(spec, "plumbing.fireHydraulics");
  const outcome = ctx.calc({ calc: "plumbing.fire_hydraulics", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`plumbing.fireHydraulics: ${outcome.reason}`);
  const errIssue = outcome.run.issues.find((i) => i.severity === "error");
  if (errIssue) throw new ScriptRunError(`plumbing.fireHydraulics: ${errIssue.message}`);
  const detail = outcome.run.detail as RawFireHydraulicsDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("plumbing.fireHydraulics: calculation returned no structured detail.");
  }
  return {
    runKey: outcome.run.runKey,
    status: detail.status,
    remoteHeadPressurePsi: round(detail.remoteHead.pressurePsi, 3),
    remoteHeadFlowGpm: round(detail.remoteHead.flowGpm, 3),
    branchFlowGpm: round(detail.branchSummary.branchFlowGpm, 3),
    crossMainPressurePsi: round(detail.branchSummary.crossMainPressurePsi, 3),
    branchKFactor: round(detail.branchSummary.branchKFactor, 4),
    sprinklerAndInsideFlowGpm: round(detail.supply.sprinklerAndInsideFlowGpm, 3),
    totalFlowGpm: round(detail.supply.totalFlowGpm, 3),
    totalFrictionLossPsi: round(detail.totals.totalFrictionLossPsi, 3),
    totalElevationPsi: round(detail.totals.totalElevationPsi, 3),
    totalDeviceLossPsi: round(detail.totals.totalDeviceLossPsi, 3),
    demandPressurePsi: round(detail.totals.demandPressurePsi, 3),
    availableSupplyPsi: round(detail.supply.availablePsi, 3),
    pressureMarginPsi: round(detail.supply.marginPsi, 3),
    utilization: detail.supply.utilization === null ? null : round(detail.supply.utilization, 4),
    maxVelocityFps: round(detail.totals.maxVelocityFps, 3),
    heads: detail.heads,
    branchSegments: detail.branchSegments,
    mainSegments: detail.mainSegments,
    supply: detail.supply,
    warnings: detail.warnings,
    assumptions: detail.assumptions,
  };
}

/**
 * Validates and runs the NFPA 13 (2022) fire sprinkler hydraulic demand calc,
 * encodes chunked calc-block options (`fh0`, `fh1`, ...), and places the live
 * `plumbing.fire_hydraulics` calc sheet block on `spec.sheet` at `spec.at`.
 */
export function fireHydraulicsBlock(ctx: ScriptContext, spec: FireHydraulicsBlockSpec): FireHydraulicsBlockResult {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("plumbing.fireHydraulicsBlock: pass { sheet, at, inputs, title?, mark?, id?, textSize? }.");
  }
  assertKnownOptions(spec, FIRE_BLOCK_OPTIONS, "plumbing.fireHydraulicsBlock");
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("plumbing.fireHydraulicsBlock: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("plumbing.fireHydraulicsBlock: at must be a sheet coordinate { x, y }.");
  }
  validateFireHydraulicsOptions(spec.inputs, "plumbing.fireHydraulicsBlock inputs");

  const result = fireHydraulics(ctx, spec.inputs);
  const options: Record<string, string> = optionPieces("fh", JSON.stringify(spec.inputs));
  if (spec.mark !== undefined && spec.mark.trim().length > 0) {
    options.mark = spec.mark.trim();
  }
  const title =
    spec.title ??
    `NFPA 13 FIRE SPRINKLER HYDRAULICS${spec.mark && spec.mark.trim() ? ` - ${spec.mark.trim()}` : ""} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "plumbing.fire_hydraulics", spec.at, {
    title,
    caption: "NFPA 13 fire sprinkler hydraulics",
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "plumbing.fire_hydraulics",
    options,
    result,
  };
}
