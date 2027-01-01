// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `electrical.cableTrayNec392` and `electrical.cableTrayNec392Block`:
 * NFPA 70 (NEC 2023) Article 392 cable tray fill (Table 392.22(A) & (B)),
 * §392.20 voltage separation barrier check, §392.80 ampacity adjustment, and
 * NEMA VE 1 structural load class calculator (`electrical.cable_tray_nec392`)
 * and its live calc sheet block. Pack-decoupled: imports nothing from
 * `@permitzip/bim-pack-electrical`.
 */

export type CableTrayType =
  | "ladder"
  | "ventilated_trough"
  | "solid_bottom"
  | "ventilated_channel";

export type CableTrayCategory =
  | "multiconductor_4_0_and_larger"
  | "multiconductor_smaller_than_4_0"
  | "control_signal"
  | "single_conductor_1_0_to_4_0"
  | "single_conductor_250_to_900_kcmil"
  | "single_conductor_1000_kcmil_and_larger";

export type CableVoltageClass =
  | "power_600v"
  | "mv_over_2000v"
  | "control_signal";

export type NemaLoadClass =
  | "8A" | "8B" | "8C"
  | "12A" | "12B" | "12C"
  | "16A" | "16B" | "16C"
  | "20A" | "20B" | "20C";

export interface CableTrayCableEntrySpec {
  readonly label: string;
  readonly cable_category: CableTrayCategory;
  readonly count: number;
  /** Cable outer diameter in inches (provide outer_diameter_in or cross_section_in2). */
  readonly outer_diameter_in?: number;
  /** Cable cross-sectional area in square inches (provide outer_diameter_in or cross_section_in2). */
  readonly cross_section_in2?: number;
  readonly weight_lb_per_ft: number;
  readonly voltage_class?: CableVoltageClass;
}

export interface CableTrayNec392Spec {
  readonly mark?: string;
  readonly tray_type: CableTrayType;
  /** Inside tray width in inches (6..36 for ladder/trough/solid bottom; 3, 4, 6 for ventilated channel). Omit to auto-size. */
  readonly tray_width_in?: number;
  /** Inside load depth in inches (default 4 in; capped at 6 in per NEC 392.22(A)(5)). */
  readonly tray_depth_in?: number;
  /** True if continuously covered > 6 ft with solid unventilated cover (NEC 392.80 0.95 derating). */
  readonly covered_unventilated?: boolean;
  /** True if single-layer with >= 1 cable diameter maintained spacing (NEC 392.80(A)(1)(b)/(2)(c)). */
  readonly maintained_spacing?: boolean;
  /** Whether a solid fixed barrier is installed when mixing voltage classes per NEC 392.20(A)/(B). */
  readonly barrier_installed?: boolean;
  /** Future spare capacity reserve percentage (default 20%). */
  readonly future_spare_pct?: number;
  /** Support span in feet (default 12 ft; standard NEMA VE 1 spans: 8, 12, 16, 20 ft). */
  readonly support_span_ft?: number;
  /** Optional specified NEMA VE 1 load class to check against (e.g. "12B"). */
  readonly specified_nema_load_class?: NemaLoadClass;
  readonly cables: readonly CableTrayCableEntrySpec[];
}

export interface CableTrayCableOutput {
  readonly label: string;
  readonly cableCategory: CableTrayCategory;
  readonly categoryLabel: string;
  readonly voltageClass: CableVoltageClass;
  readonly count: number;
  readonly outerDiameterIn: number;
  readonly areaPerCableIn2: number;
  readonly totalDiameterIn: number;
  readonly totalAreaIn2: number;
  readonly weightPerCableLbPerFt: number;
  readonly totalWeightLbPerFt: number;
}

export interface CableTrayFillOutput {
  readonly trayWidthIn: number;
  readonly ruleId: string;
  readonly ruleLabel: string;
  readonly ruleClause: string;
  readonly formulaSummary: string;
  readonly trayTypePermitted: boolean;
  readonly sumLargeDiametersIn: number;
  readonly allowableDiameterLimitIn: number | null;
  readonly sumSmallAreaIn2: number;
  readonly totalCableAreaIn2: number;
  readonly allowableAreaIn2: number | null;
  readonly remainingAllowableAreaIn2: number | null;
  readonly effectiveCombinedAreaIn2: number | null;
  readonly diameterDeductionFactor: number | null;
  readonly diameterFillRatio: number;
  readonly areaFillRatio: number;
  readonly fillRatio: number;
  readonly fillUtilizationPct: number;
  readonly spareCapacityPct: number;
  readonly fillOk: boolean;
  readonly spareCapacityOk: boolean;
}

export interface CableTrayAmpacityOutput {
  readonly baseFactor: number;
  readonly coverDeratingFactor: number;
  readonly adjustmentFactor: number;
  readonly coveredUnventilated: boolean;
  readonly maintainedSpacing: boolean;
  readonly basis: string;
  readonly clause: string;
}

export interface CableTrayVoltageSeparationOutput {
  readonly voltageClassesPresent: readonly CableVoltageClass[];
  readonly barrierRequired: boolean;
  readonly barrierInstalled: boolean | null;
  readonly voltageSeparationOk: boolean;
  readonly advisory: string;
  readonly clause: string;
}

export interface CableTrayStructuralOutput {
  readonly supportSpanFt: number;
  readonly totalCableWeightLbPerFt: number;
  readonly requiredSpanClassFt: number | null;
  readonly requiredNemaLoadClass: NemaLoadClass | null;
  readonly requiredWorkingLoadLbPerFt: number | null;
  readonly requiredDestructionLoadLbPerFt: number | null;
  readonly specifiedNemaLoadClass: NemaLoadClass | null;
  readonly specifiedWorkingLoadLbPerFt: number | null;
  readonly safetyFactor: number;
  readonly loadUtilizationPct: number | null;
  readonly structuralLoadOk: boolean;
  readonly advisory: string;
}

export interface CableTrayNec392Result {
  readonly runKey: string;
  readonly status: "PASS" | "FAIL";
  readonly mark: string | null;
  readonly trayType: CableTrayType;
  readonly trayTypeLabel: string;
  readonly trayWidthIn: number;
  readonly trayWidthAutoSized: boolean;
  readonly trayDepthIn: number;
  readonly effectiveDepthIn: number;
  readonly futureSparePct: number;
  readonly totalCableCount: number;
  readonly recommendedTrayWidthIn: number | null;
  readonly fillUtilizationPct: number;
  readonly spareCapacityPct: number;
  readonly ampacityAdjustmentFactor: number;
  readonly totalCableWeightLbPerFt: number;
  readonly requiredNemaLoadClass: NemaLoadClass | null;
  readonly barrierRequired: boolean;
  readonly compliance: {
    readonly fillOk: boolean;
    readonly spareCapacityOk: boolean;
    readonly voltageSeparationOk: boolean;
    readonly structuralLoadOk: boolean;
    readonly overallPass: boolean;
  };
  readonly cables: readonly CableTrayCableOutput[];
  readonly fill: CableTrayFillOutput;
  readonly ampacity: CableTrayAmpacityOutput;
  readonly voltageSeparation: CableTrayVoltageSeparationOutput;
  readonly structural: CableTrayStructuralOutput;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export interface CableTrayNec392BlockSpec {
  /** Target sheet id or number (e.g. "E-710"). */
  readonly sheet: string;
  /** Top-left placement corner on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** NEC 392 cable tray sizing inputs. */
  readonly inputs: CableTrayNec392Spec;
  /** Optional title heading above the live calc block. */
  readonly title?: string;
  /** Optional tray mark appended to the block heading (e.g. "CT-1"). */
  readonly mark?: string;
  /** Optional drawing item id. */
  readonly id?: string;
  /** Optional text size for the placed table. */
  readonly textSize?: Measure;
}

export interface CableTrayNec392BlockResult {
  readonly itemId: string;
  readonly template: "electrical.cable_tray_nec392";
  readonly options: Readonly<Record<string, string>>;
  readonly result: CableTrayNec392Result;
}

const CABLE_TRAY_SPEC_OPTIONS = knownOptionKeys<CableTrayNec392Spec>({
  mark: true,
  tray_type: true,
  tray_width_in: true,
  tray_depth_in: true,
  covered_unventilated: true,
  maintained_spacing: true,
  barrier_installed: true,
  future_spare_pct: true,
  support_span_ft: true,
  specified_nema_load_class: true,
  cables: true,
});

const CABLE_ENTRY_OPTIONS = knownOptionKeys<CableTrayCableEntrySpec>({
  label: true,
  cable_category: true,
  count: true,
  outer_diameter_in: true,
  cross_section_in2: true,
  weight_lb_per_ft: true,
  voltage_class: true,
});

const CABLE_TRAY_BLOCK_OPTIONS = knownOptionKeys<CableTrayNec392BlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

function validateCableTrayOptions(spec: CableTrayNec392Spec, helper: string): void {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(`${helper}: pass an NEC 392 cable tray object with tray_type and cables.`);
  }
  assertKnownOptions(spec, CABLE_TRAY_SPEC_OPTIONS, helper);
  const cables: readonly unknown[] = Array.isArray(spec.cables) ? spec.cables : [];
  for (let i = 0; i < cables.length; i++) {
    const c = cables[i];
    if (c !== null && typeof c === "object" && !Array.isArray(c)) {
      assertKnownOptions(c, CABLE_ENTRY_OPTIONS, `${helper} cables[${i}]`);
    }
  }
}

interface RawCableTrayDetail {
  readonly mark: string | null;
  readonly trayType: CableTrayType;
  readonly trayTypeLabel: string;
  readonly trayWidthIn: number;
  readonly trayWidthAutoSized: boolean;
  readonly trayDepthIn: number;
  readonly effectiveDepthIn: number;
  readonly futureSparePct: number;
  readonly totalCableCount: number;
  readonly cables: readonly CableTrayCableOutput[];
  readonly fill: CableTrayFillOutput;
  readonly recommendedTrayWidthIn: number | null;
  readonly ampacity: CableTrayAmpacityOutput;
  readonly voltageSeparation: CableTrayVoltageSeparationOutput;
  readonly structural: CableTrayStructuralOutput;
  readonly compliance: {
    readonly fillOk: boolean;
    readonly spareCapacityOk: boolean;
    readonly voltageSeparationOk: boolean;
    readonly structuralLoadOk: boolean;
    readonly overallPass: boolean;
  };
  readonly status: "PASS" | "FAIL";
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

/**
 * Runs the registered NFPA 70 (NEC 2023) Article 392 cable tray fill, §392.20
 * voltage separation, §392.80 ampacity adjustment, and NEMA VE 1 load class
 * calculation (`electrical.cable_tray_nec392`) through `ctx.calc`.
 */
export function cableTrayNec392(ctx: ScriptContext, spec: CableTrayNec392Spec): CableTrayNec392Result {
  validateCableTrayOptions(spec, "electrical.cableTrayNec392");
  const outcome = ctx.calc({ calc: "electrical.cable_tray_nec392", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`electrical.cableTrayNec392: ${outcome.reason}`);
  const errIssue = outcome.run.issues.find((i) => i.severity === "error");
  if (errIssue) throw new ScriptRunError(`electrical.cableTrayNec392: ${errIssue.message}`);
  const detail = outcome.run.detail as RawCableTrayDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("electrical.cableTrayNec392: calculation returned no structured detail.");
  }
  return {
    runKey: outcome.run.runKey,
    status: detail.status,
    mark: detail.mark,
    trayType: detail.trayType,
    trayTypeLabel: detail.trayTypeLabel,
    trayWidthIn: detail.trayWidthIn,
    trayWidthAutoSized: detail.trayWidthAutoSized,
    trayDepthIn: detail.trayDepthIn,
    effectiveDepthIn: detail.effectiveDepthIn,
    futureSparePct: detail.futureSparePct,
    totalCableCount: detail.totalCableCount,
    recommendedTrayWidthIn: detail.recommendedTrayWidthIn,
    fillUtilizationPct: round(detail.fill.fillUtilizationPct, 2),
    spareCapacityPct: round(detail.fill.spareCapacityPct, 2),
    ampacityAdjustmentFactor: detail.ampacity.adjustmentFactor,
    totalCableWeightLbPerFt: round(detail.structural.totalCableWeightLbPerFt, 3),
    requiredNemaLoadClass: detail.structural.requiredNemaLoadClass,
    barrierRequired: detail.voltageSeparation.barrierRequired,
    compliance: detail.compliance,
    cables: detail.cables,
    fill: detail.fill,
    ampacity: detail.ampacity,
    voltageSeparation: detail.voltageSeparation,
    structural: detail.structural,
    warnings: detail.warnings,
    assumptions: detail.assumptions,
  };
}

/**
 * Validates and runs `electrical.cable_tray_nec392`, encodes chunked calc-block
 * options (`ct0`, `ct1`, ...), and places the live `electrical.cable_tray_nec392`
 * calc sheet block on `spec.sheet` at `spec.at`.
 */
export function cableTrayNec392Block(ctx: ScriptContext, spec: CableTrayNec392BlockSpec): CableTrayNec392BlockResult {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError("electrical.cableTrayNec392Block: pass { sheet, at, inputs, title?, mark?, id?, textSize? }.");
  }
  assertKnownOptions(spec, CABLE_TRAY_BLOCK_OPTIONS, "electrical.cableTrayNec392Block");
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("electrical.cableTrayNec392Block: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("electrical.cableTrayNec392Block: at must be a sheet coordinate { x, y }.");
  }
  validateCableTrayOptions(spec.inputs, "electrical.cableTrayNec392Block inputs");

  const result = cableTrayNec392(ctx, spec.inputs);
  const options: Record<string, string> = optionPieces("ct", JSON.stringify(spec.inputs));
  const resolvedMark =
    spec.mark !== undefined && spec.mark.trim().length > 0
      ? spec.mark.trim()
      : spec.inputs.mark !== undefined && spec.inputs.mark.trim().length > 0
        ? spec.inputs.mark.trim()
        : undefined;
  if (resolvedMark !== undefined) {
    options.mark = resolvedMark;
  }
  const title =
    spec.title ??
    `NEC 392 CABLE TRAY FILL${resolvedMark ? ` - ${resolvedMark}` : ""} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "electrical.cable_tray_nec392", spec.at, {
    title,
    caption: "NEC 392 cable tray fill & NEMA VE 1 load class",
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "electrical.cable_tray_nec392",
    options,
    result,
  };
}
