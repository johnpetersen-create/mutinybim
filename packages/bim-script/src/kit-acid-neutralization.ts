// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `plumbing.acidNeutralization` and `plumbing.acidNeutralizationBlock`:
 * IPC §803.2 / ASPE Vol. 2 / NFPA 45 laboratory acid waste neutralization basin,
 * limestone chip bed volume, hydraulic retention time (HRT), effluent pH
 * compliance, and maintenance recharge calculator (`plumbing.acid_neutralization`)
 * and its live calc sheet block. The kit imports no plumbing add-on: it validates
 * options upfront, runs `ctx.calc({ calc: "plumbing.acid_neutralization", inputs })`,
 * and places the live block via `documents.placeCalcBlock`.
 */

export type AcidNeutralizationMode = "central_basin" | "point_of_use";

export interface AcidNeutralizationSpec {
  /** "central_basin" (multi-lab HDPE/PP/FRP basin) or "point_of_use" (under-sink trap for 1–2 sinks). */
  readonly system_mode?: AcidNeutralizationMode;
  /** Explicit peak design acid waste flow (gpm). If omitted, derived from fixture counts × diversity_factor. */
  readonly design_flow_gpm?: number;
  /** Number of lab bench sinks (default 1.5 gpm / 2 DFU each). */
  readonly lab_sink_count?: number;
  /** Design flow per lab sink (gpm; default 1.5 gpm). */
  readonly lab_sink_flow_gpm?: number;
  /** Number of lab cup sinks (0.5 gpm / 1 DFU each). */
  readonly cup_sink_count?: number;
  /** Number of fume hood sinks (1.5 gpm / 2 DFU each). */
  readonly fume_hood_sink_count?: number;
  /** Number of lab glassware washers (4.0 gpm / 3 DFU each). */
  readonly glassware_washer_count?: number;
  /** ASPE simultaneous-use diversity factor applied to connected fixture flow (default 0.35). */
  readonly diversity_factor?: number;
  /** Alias for diversity_factor (0.05..1.0). */
  readonly simultaneous_use_factor?: number;
  /** Influent acid waste pH (0.5..6.5; default 2.5). */
  readonly influent_ph?: number;
  /** Measured acidity titrated to the project endpoint, in mg/L as CaCO3. Overrides free H+ for bed demand. */
  readonly titratable_acidity_mg_l_as_caco3?: number;
  /** Field sample compared separately with the project minimum. */
  readonly measured_effluent_ph?: number;
  /** Project minimum pH (default 5.5). Verify local limits. */
  readonly target_min_effluent_ph?: number;
  /** Optional override for minimum hydraulic retention time (minutes). */
  readonly min_contact_time_min?: number;
  /** Explicit daily acid waste volume (gal/day). Defaults to design_flow_gpm × operating_hours_per_day × 60 × duty_cycle. */
  readonly daily_acid_waste_gal?: number;
  /** Daily lab operating hours when daily_acid_waste_gal is omitted (default 8 hr/day). */
  readonly operating_hours_per_day?: number;
  /** Average-to-peak flow duty cycle when daily_acid_waste_gal is omitted (default 0.25). */
  readonly duty_cycle?: number;
  /** Annual operating days for annual limestone usage and recharge interval (default 260 days/yr). */
  readonly operating_days_per_year?: number;
  /** Crushed limestone/marble CaCO3 purity (%; ASPE minimum >= 90%). */
  readonly limestone_purity_pct?: number;
  /** Nominal limestone chip size (in.; ASPE standard 1.0–3.0 in.). */
  readonly chip_size_in?: number;
  /** Interstitial void fraction inside the limestone chip bed (default 0.45). */
  readonly limestone_bed_void_fraction?: number;
  /** Fraction of gross liquid basin volume filled with limestone chips (default 0.65). */
  readonly limestone_fill_fraction?: number;
  /** Bulk density of crushed limestone chips (lb/ft³; default 95 lb/ft³). */
  readonly limestone_bulk_density_lb_per_ft3?: number;
  /** Provided tank capacity (gal) to verify. Omit to auto-select standard commercial tank size. */
  readonly provided_tank_gal?: number;
  /** Provided acid-resistant vent diameter (in.; min 2.0 in. central basin, 1.5 in. point-of-use). */
  readonly vent_diameter_in?: number;
}

export interface AcidNeutralizationFlowOutput {
  readonly flowSource: "explicit" | "fixtures";
  readonly labSinkCount: number;
  readonly labSinkFlowGpm: number;
  readonly cupSinkCount: number;
  readonly fumeHoodSinkCount: number;
  readonly glasswareWasherCount: number;
  readonly totalFixtureCount: number;
  readonly totalDfu: number;
  readonly connectedFlowGpm: number;
  readonly diversityFactor: number;
  readonly designFlowGpm: number;
  readonly dailyAcidWasteGal: number;
  readonly dailyWasteSource: "explicit" | "derived";
  readonly operatingHoursPerDay: number;
  readonly dutyCycle: number;
  readonly operatingDaysPerYear: number;
}

export interface AcidNeutralizationSizingOutput {
  readonly systemMode: AcidNeutralizationMode;
  readonly influentPh: number;
  readonly targetMinEffluentPh: number;
  readonly acidStrengthBand: "strong" | "moderate" | "weak";
  readonly minContactTimeMin: number;
  readonly contactTimeSource: "override" | "aspe_ph_band";
  readonly limestoneFillFraction: number;
  readonly limestoneBedVoidFraction: number;
  readonly effectiveVoidRatio: number;
  readonly requiredVoidVolumeGal: number;
  readonly requiredHrtTankGal: number;
  readonly aspeSinkTableGal: number;
  readonly governingCriterion: "hrt" | "aspe_sink_table";
  readonly requiredGrossTankGal: number;
  readonly recommendedTankGal: number | null;
  readonly providedTankGal: number | null;
  readonly evaluatedTankGal: number;
  readonly actualVoidVolumeGal: number;
  readonly actualContactTimeMin: number;
  readonly estimatedEffluentPh: number;
}

export interface AcidNeutralizationLimestoneOutput {
  readonly purityPct: number;
  readonly chipSizeIn: number;
  readonly bulkDensityLbPerFt3: number;
  readonly bedVolumeGal: number;
  readonly bedVolumeFt3: number;
  readonly initialChargeLb: number;
  readonly effectiveCaco3Lb: number;
  readonly influentHPlusMolPerL: number;
  readonly titratableAcidityMgLAsCaCO3: number | null;
  readonly dailyHEquivalents: number;
  readonly dailyLimestoneLb: number;
  readonly annualLimestoneLb: number;
  readonly depletableChargeLb: number;
  readonly rechargeIntervalMonths: number;
}

export interface AcidNeutralizationComplianceOutput {
  readonly minVentDiameterIn: number;
  readonly ventDiameterIn: number;
  readonly ventAssumedDefault: boolean;
  readonly phMonitoringPortRequired: boolean;
  readonly pipingMaterialNote: string;
  readonly volumeOk: boolean;
  readonly contactTimeOk: boolean;
  readonly limestonePurityOk: boolean;
  readonly ventOk: boolean;
  readonly measuredEffluentPh: number | null;
  readonly sampleMeetsMinimum: boolean | null;
  readonly effluentPhOk: boolean;
  readonly overallPass: boolean;
  readonly status: "PASS" | "FAIL";
}

export interface AcidNeutralizationResult {
  readonly runKey: string;
  readonly status: "PASS" | "FAIL";
  readonly overallPass: boolean;
  readonly designFlowGpm: number;
  readonly minContactTimeMin: number;
  readonly actualContactTimeMin: number;
  readonly requiredGrossTankGal: number;
  readonly recommendedTankGal: number | null;
  readonly evaluatedTankGal: number;
  readonly initialLimestoneChargeLb: number;
  readonly annualLimestoneLb: number;
  readonly rechargeIntervalMonths: number;
  readonly estimatedEffluentPh: number;
  readonly phMonitoringPortRequired: boolean;
  readonly flow: AcidNeutralizationFlowOutput;
  readonly sizing: AcidNeutralizationSizingOutput;
  readonly limestone: AcidNeutralizationLimestoneOutput;
  readonly compliance: AcidNeutralizationComplianceOutput;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

export interface AcidNeutralizationBlockSpec {
  /** Target sheet id or number (e.g. "P-512"). */
  readonly sheet: string;
  /** Top-left placement corner on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** Acid neutralization calculation inputs. */
  readonly inputs: AcidNeutralizationSpec;
  /** Optional title heading above the live calc block. */
  readonly title?: string;
  /** Optional basin mark appended to the heading (e.g. "ANT-1"). */
  readonly mark?: string;
  /** Optional drawing item id. */
  readonly id?: string;
  /** Optional text size for the placed table. */
  readonly textSize?: Measure;
}

export interface AcidNeutralizationBlockResult {
  readonly itemId: string;
  readonly template: "plumbing.acid_neutralization";
  readonly options: Readonly<Record<string, string>>;
  readonly result: AcidNeutralizationResult;
}

const ACID_NEUTRALIZATION_OPTIONS = knownOptionKeys<AcidNeutralizationSpec>({
  system_mode: true,
  design_flow_gpm: true,
  lab_sink_count: true,
  lab_sink_flow_gpm: true,
  cup_sink_count: true,
  fume_hood_sink_count: true,
  glassware_washer_count: true,
  diversity_factor: true,
  simultaneous_use_factor: true,
  influent_ph: true,
  titratable_acidity_mg_l_as_caco3: true,
  measured_effluent_ph: true,
  target_min_effluent_ph: true,
  min_contact_time_min: true,
  daily_acid_waste_gal: true,
  operating_hours_per_day: true,
  duty_cycle: true,
  operating_days_per_year: true,
  limestone_purity_pct: true,
  chip_size_in: true,
  limestone_bed_void_fraction: true,
  limestone_fill_fraction: true,
  limestone_bulk_density_lb_per_ft3: true,
  provided_tank_gal: true,
  vent_diameter_in: true,
});

const ACID_NEUTRALIZATION_BLOCK_OPTIONS = knownOptionKeys<AcidNeutralizationBlockSpec>({
  sheet: true,
  at: true,
  inputs: true,
  title: true,
  mark: true,
  id: true,
  textSize: true,
});

function validateAcidNeutralizationOptions(spec: AcidNeutralizationSpec, helper: string): void {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(
      `${helper}: pass an acid neutralization specification object with design_flow_gpm or lab fixture counts.`,
    );
  }
  assertKnownOptions(spec, ACID_NEUTRALIZATION_OPTIONS, helper);
}

interface RawAcidNeutralizationDetail {
  readonly flow: AcidNeutralizationFlowOutput;
  readonly sizing: AcidNeutralizationSizingOutput;
  readonly limestone: AcidNeutralizationLimestoneOutput;
  readonly compliance: AcidNeutralizationComplianceOutput;
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

/**
 * Runs the registered IPC §803.2 / ASPE Vol. 2 / NFPA 45 laboratory acid waste
 * neutralization basin calculation (`plumbing.acid_neutralization`) through
 * `ctx.calc`. Refuses unknown options and invalid inputs fail-closed.
 */
export function acidNeutralization(ctx: ScriptContext, spec: AcidNeutralizationSpec): AcidNeutralizationResult {
  validateAcidNeutralizationOptions(spec, "plumbing.acidNeutralization");
  const outcome = ctx.calc({ calc: "plumbing.acid_neutralization", inputs: spec });
  if (!outcome.ok) throw new ScriptRunError(`plumbing.acidNeutralization: ${outcome.reason}`);
  const errIssue = outcome.run.issues.find((i) => i.severity === "error");
  if (errIssue) throw new ScriptRunError(`plumbing.acidNeutralization: ${errIssue.message}`);
  const detail = outcome.run.detail as RawAcidNeutralizationDetail | null;
  if (!detail || typeof detail !== "object") {
    throw new ScriptRunError("plumbing.acidNeutralization: calculation returned no structured detail.");
  }
  return {
    runKey: outcome.run.runKey,
    status: detail.compliance.status,
    overallPass: detail.compliance.overallPass,
    designFlowGpm: round(detail.flow.designFlowGpm, 3),
    minContactTimeMin: round(detail.sizing.minContactTimeMin, 2),
    actualContactTimeMin: round(detail.sizing.actualContactTimeMin, 3),
    requiredGrossTankGal: round(detail.sizing.requiredGrossTankGal, 3),
    recommendedTankGal: detail.sizing.recommendedTankGal,
    evaluatedTankGal: round(detail.sizing.evaluatedTankGal, 2),
    initialLimestoneChargeLb: round(detail.limestone.initialChargeLb, 2),
    annualLimestoneLb: round(detail.limestone.annualLimestoneLb, 2),
    rechargeIntervalMonths: round(detail.limestone.rechargeIntervalMonths, 2),
    estimatedEffluentPh: round(detail.sizing.estimatedEffluentPh, 2),
    phMonitoringPortRequired: detail.compliance.phMonitoringPortRequired,
    flow: detail.flow,
    sizing: detail.sizing,
    limestone: detail.limestone,
    compliance: detail.compliance,
    warnings: detail.warnings,
    assumptions: detail.assumptions,
  };
}

/**
 * Validates and runs the IPC §803.2 acid waste neutralization calculation,
 * encodes chunked calc-block options (`an0`, `an1`, ...), and places the live
 * `plumbing.acid_neutralization` calc sheet block on `spec.sheet` at `spec.at`.
 */
export function acidNeutralizationBlock(
  ctx: ScriptContext,
  spec: AcidNeutralizationBlockSpec,
): AcidNeutralizationBlockResult {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new ScriptRunError(
      "plumbing.acidNeutralizationBlock: pass { sheet, at, inputs, title?, mark?, id?, textSize? }.",
    );
  }
  assertKnownOptions(spec, ACID_NEUTRALIZATION_BLOCK_OPTIONS, "plumbing.acidNeutralizationBlock");
  if (typeof spec.sheet !== "string" || spec.sheet.trim().length === 0) {
    throw new ScriptRunError("plumbing.acidNeutralizationBlock: sheet must be a non-empty sheet id or sheet number.");
  }
  if (!spec.at || typeof spec.at !== "object") {
    throw new ScriptRunError("plumbing.acidNeutralizationBlock: at must be a sheet coordinate { x, y }.");
  }
  validateAcidNeutralizationOptions(spec.inputs, "plumbing.acidNeutralizationBlock inputs");

  const result = acidNeutralization(ctx, spec.inputs);
  const options: Record<string, string> = optionPieces("an", JSON.stringify(spec.inputs));
  if (spec.mark !== undefined && spec.mark.trim().length > 0) {
    options.mark = spec.mark.trim();
  }
  const title =
    spec.title ??
    `IPC 803.2 ACID NEUTRALIZATION${spec.mark && spec.mark.trim() ? ` - ${spec.mark.trim()}` : ""} (${result.status})`;
  const itemId = documents.placeCalcBlock(ctx, spec.sheet, "plumbing.acid_neutralization", spec.at, {
    title,
    caption: "IPC 803.2 acid waste neutralization",
    options,
    ...(spec.id !== undefined ? { id: spec.id } : {}),
    ...(spec.textSize !== undefined ? { textSize: spec.textSize } : {}),
  });
  return {
    itemId,
    template: "plumbing.acid_neutralization",
    options,
    result,
  };
}
