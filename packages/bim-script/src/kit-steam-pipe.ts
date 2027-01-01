// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.steamPipeSizing` and `mechanical.steamPipeSizingBlock`:
 * ASHRAE Handbook—Fundamentals Ch. 22 saturated steam supply and condensate
 * return pipe sizing (`mech.steam_pipe_sizing`) on the script kit.
 *
 * Keeps `@permitzip/bim-script` free of `@permitzip/bim-pack-mechanical`
 * imports by delegating calculation to `ctx.calc({ calc: "mech.steam_pipe_sizing", ... })`
 * and constructing validated flat `CALC_SHEET_POINT` block options.
 */

export type SteamPipeSchedule = "sch40" | "sch80";
export type SteamPressureRegime = "low_pressure" | "medium_pressure" | "high_pressure";
export type SteamServiceType = "main" | "branch" | "riser_upflow" | "riser_counterflow";
export type CondensateReturnType = "dry_gravity" | "wet_gravity" | "vacuum" | "pumped_condensate";
export type SteamReturnDpGrade = 0.0625 | 0.125 | 0.25 | 0.5;

export interface SteamPipeSizingSpec {
  readonly inlet_psig: number;
  readonly barometric_psia?: number;
  readonly steam_lb_hr?: number;
  readonly load_mbh?: number;
  readonly schedule?: SteamPipeSchedule;
  readonly service?: SteamServiceType;
  readonly nominal_pipe_in?: number;
  readonly equiv_length_ft?: number;
  readonly fittings_pct?: number;
  readonly max_velocity_fpm?: number;
  readonly max_dp_psi_per_100ft?: number;
  readonly max_total_dp_psi?: number;
  readonly return_type?: CondensateReturnType;
  readonly return_schedule?: SteamPipeSchedule;
  readonly trap_downstream_psig?: number;
  readonly return_dp_grade_psi_per_100ft?: SteamReturnDpGrade;
  readonly return_nominal_pipe_in?: number;
  readonly max_return_velocity_fps?: number;
}

export interface SaturatedSteamProperties {
  readonly pressurePsig: number;
  readonly pressurePsia: number;
  readonly saturationTempF: number;
  readonly specificVolumeVgFt3Lb: number;
  readonly densityVaporLbFt3: number;
  readonly specificVolumeVfFt3Lb: number;
  readonly densityLiquidLbFt3: number;
  readonly enthalpyLiquidHfBtuLb: number;
  readonly latentHeatHfgBtuLb: number;
  readonly enthalpyVaporHgBtuLb: number;
  readonly viscosityVaporLbFtS: number;
  readonly viscosityLiquidLbFtS: number;
}

export interface FlashSteamResult {
  readonly downstreamPsig: number;
  readonly downstreamPsia: number;
  readonly downstreamSaturationTempF: number;
  readonly flashFractionPct: number;
  readonly flashSteamLbHr: number;
  readonly flashSteamCfm: number;
  readonly liquidCondensateLbHr: number;
  readonly liquidCondensateGpm: number;
}

export interface CondensateReturnResult {
  readonly returnType: CondensateReturnType;
  readonly schedule: SteamPipeSchedule;
  readonly mode: "auto_size" | "check";
  readonly nominalPipeIn: number;
  readonly nominalPipeLabel: string;
  readonly internalDiameterIn: number;
  readonly condensateMassLbHr: number;
  readonly condensateGpm: number;
  readonly dpGradePsiPer100Ft: SteamReturnDpGrade | null;
  readonly tableCapacityLbHr: number | null;
  readonly tableUtilization: number | null;
  readonly liquidVelocityFps: number | null;
  readonly maxLiquidVelocityFps: number | null;
  readonly dpPsiPer100Ft: number | null;
  readonly flashVelocityFpm: number | null;
  readonly maxFlashVelocityFpm: number | null;
  readonly passes: boolean;
}

export interface SteamPipeSizingDetail {
  readonly mode: "auto_size" | "check";
  readonly regime: SteamPressureRegime;
  readonly service: SteamServiceType;
  readonly schedule: SteamPipeSchedule;
  readonly steam: SaturatedSteamProperties;
  readonly loadSource: "steam_lb_hr" | "load_mbh";
  readonly steamLbHr: number;
  readonly loadMbh: number;
  readonly steamVolumetricFlowCfm: number;
  readonly baseEquivLengthFt: number;
  readonly fittingsPct: number;
  readonly totalEquivLengthFt: number;
  readonly maxVelocityFpm: number;
  readonly maxDpPsiPer100Ft: number;
  readonly maxTotalDpPsi: number | null;
  readonly supply: {
    readonly nominalPipeIn: number;
    readonly nominalPipeLabel: string;
    readonly internalDiameterIn: number;
    readonly velocityFpm: number;
    readonly velocityFps: number;
    readonly dpBabcockPsiPer100Ft: number;
    readonly dpDarcyPsiPer100Ft: number;
    readonly reynoldsNumber: number;
    readonly darcyFrictionFactor: number;
    readonly totalDpPsi: number;
    readonly totalDpDarcyPsi: number;
    readonly outletPsig: number;
    readonly velocityUtilization: number;
    readonly dpUtilization: number;
    readonly velocityPasses: boolean;
    readonly dpRatePasses: boolean;
    readonly totalDpPasses: boolean;
    readonly outletPressurePasses: boolean;
    readonly passes: boolean;
  };
  readonly flash: FlashSteamResult | null;
  readonly condensateReturn: CondensateReturnResult | null;
  readonly passes: boolean;
}

export interface SteamPipeSizingResult {
  readonly calc: "mech.steam_pipe_sizing";
  readonly passes: boolean;
  readonly nominalPipeIn: number;
  readonly returnNominalPipeIn: number | null;
  readonly detail: SteamPipeSizingDetail;
  readonly calculation: RunResult;
}

export interface SteamPipeSizingBlockSpec extends SteamPipeSizingSpec {
  readonly mark?: string;
  readonly title?: string;
}

export interface SteamPipeSizingBlockOptions {
  readonly template: "mech.steam_pipe_sizing";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const STEAM_PIPE_CALC_ID = "mech.steam_pipe_sizing";
const VALID_ASME_SIZES = new Set<number>([0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12]);
const VALID_SCHEDULES = new Set<string>(["sch40", "sch80"]);
const VALID_SERVICES = new Set<string>(["main", "branch", "riser_upflow", "riser_counterflow"]);
const VALID_RETURN_TYPES = new Set<string>(["dry_gravity", "wet_gravity", "vacuum", "pumped_condensate"]);
const VALID_RETURN_GRADES = new Set<number>([0.0625, 0.125, 0.25, 0.5]);

const ALLOWED_OPTIONS = knownOptionKeys<SteamPipeSizingSpec>({
  inlet_psig: true,
  barometric_psia: true,
  steam_lb_hr: true,
  load_mbh: true,
  schedule: true,
  service: true,
  nominal_pipe_in: true,
  equiv_length_ft: true,
  fittings_pct: true,
  max_velocity_fpm: true,
  max_dp_psi_per_100ft: true,
  max_total_dp_psi: true,
  return_type: true,
  return_schedule: true,
  trap_downstream_psig: true,
  return_dp_grade_psi_per_100ft: true,
  return_nominal_pipe_in: true,
  max_return_velocity_fps: true,
});

const ALLOWED_BLOCK_OPTIONS = knownOptionKeys<SteamPipeSizingBlockSpec>({
  inlet_psig: true,
  barometric_psia: true,
  steam_lb_hr: true,
  load_mbh: true,
  schedule: true,
  service: true,
  nominal_pipe_in: true,
  equiv_length_ft: true,
  fittings_pct: true,
  max_velocity_fpm: true,
  max_dp_psi_per_100ft: true,
  max_total_dp_psi: true,
  return_type: true,
  return_schedule: true,
  trap_downstream_psig: true,
  return_dp_grade_psi_per_100ft: true,
  return_nominal_pipe_in: true,
  max_return_velocity_fps: true,
  mark: true,
  title: true,
});

function sanitizeText(raw: string): string {
  return raw
    .replace(/\|/g, "/")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function validateBlockSpec(spec: SteamPipeSizingSpec, who: string): void {
  if (typeof spec.inlet_psig !== "number" || !Number.isFinite(spec.inlet_psig) || spec.inlet_psig < 0 || spec.inlet_psig > 250) {
    throw new ScriptRunError(`${who}: inlet_psig must be a finite number between 0 and 250 psig.`);
  }
  const hasMass = spec.steam_lb_hr !== undefined;
  const hasLoad = spec.load_mbh !== undefined;
  if (!hasMass && !hasLoad) {
    throw new ScriptRunError(`${who}: provide either steam_lb_hr or load_mbh.`);
  }
  if (hasMass && hasLoad) {
    throw new ScriptRunError(`${who}: provide either steam_lb_hr or load_mbh, not both.`);
  }
  if (hasMass && (typeof spec.steam_lb_hr !== "number" || !Number.isFinite(spec.steam_lb_hr) || spec.steam_lb_hr <= 0 || spec.steam_lb_hr > 500_000)) {
    throw new ScriptRunError(`${who}: steam_lb_hr must be > 0 and <= 500,000 lb/hr.`);
  }
  if (hasLoad && (typeof spec.load_mbh !== "number" || !Number.isFinite(spec.load_mbh) || spec.load_mbh <= 0 || spec.load_mbh > 500_000)) {
    throw new ScriptRunError(`${who}: load_mbh must be > 0 and <= 500,000 MBH.`);
  }
  if (spec.schedule !== undefined && !VALID_SCHEDULES.has(spec.schedule)) {
    throw new ScriptRunError(`${who}: schedule must be "sch40" or "sch80".`);
  }
  if (spec.service !== undefined && !VALID_SERVICES.has(spec.service)) {
    throw new ScriptRunError(`${who}: service must be "main", "branch", "riser_upflow", or "riser_counterflow".`);
  }
  if (spec.nominal_pipe_in !== undefined && !VALID_ASME_SIZES.has(spec.nominal_pipe_in)) {
    throw new ScriptRunError(`${who}: nominal_pipe_in must be a standard ASME B36.10M size (0.5 to 12 in.).`);
  }
  if (spec.return_type !== undefined && !VALID_RETURN_TYPES.has(spec.return_type)) {
    throw new ScriptRunError(`${who}: return_type must be "dry_gravity", "wet_gravity", "vacuum", or "pumped_condensate".`);
  }
  if (spec.return_schedule !== undefined && !VALID_SCHEDULES.has(spec.return_schedule)) {
    throw new ScriptRunError(`${who}: return_schedule must be "sch40" or "sch80".`);
  }
  if (spec.return_dp_grade_psi_per_100ft !== undefined && !VALID_RETURN_GRADES.has(spec.return_dp_grade_psi_per_100ft)) {
    throw new ScriptRunError(`${who}: return_dp_grade_psi_per_100ft must be 0.0625, 0.125, 0.25, or 0.5.`);
  }
  if (spec.return_nominal_pipe_in !== undefined) {
    if (!spec.return_type) {
      throw new ScriptRunError(`${who}: return_nominal_pipe_in requires return_type.`);
    }
    if (!VALID_ASME_SIZES.has(spec.return_nominal_pipe_in)) {
      throw new ScriptRunError(`${who}: return_nominal_pipe_in must be a standard ASME B36.10M size (0.5 to 12 in.).`);
    }
  }
  const baro = spec.barometric_psia ?? 14.696;
  if (!Number.isFinite(baro) || baro < 10 || baro > 16) {
    throw new ScriptRunError(`${who}: barometric_psia must be between 10 and 16 psia.`);
  }
  if (spec.trap_downstream_psig !== undefined) {
    if (!Number.isFinite(spec.trap_downstream_psig) || spec.trap_downstream_psig > spec.inlet_psig) {
      throw new ScriptRunError(`${who}: trap_downstream_psig cannot exceed inlet_psig.`);
    }
    if (spec.trap_downstream_psig + baro < 1.5) {
      throw new ScriptRunError(`${who}: downstream absolute pressure must be at least 1.5 psia.`);
    }
  }
}

/**
 * Size or check saturated steam supply and optional condensate return piping
 * per ASHRAE Handbook—Fundamentals Ch. 22 and ASME B36.10M (`mech.steam_pipe_sizing`).
 * Read only.
 */
export function steamPipeSizing(ctx: ScriptContext, spec: SteamPipeSizingSpec): SteamPipeSizingResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "mechanical.steamPipeSizing");
  const calculation = ctx.calc({ calc: STEAM_PIPE_CALC_ID, inputs: spec });
  if (!calculation.ok) {
    throw new ScriptRunError(`${STEAM_PIPE_CALC_ID} did not run: ${calculation.reason}`);
  }
  const detail = calculation.run.detail as SteamPipeSizingDetail;
  return {
    calc: STEAM_PIPE_CALC_ID,
    passes: detail.passes,
    nominalPipeIn: detail.supply.nominalPipeIn,
    returnNominalPipeIn: detail.condensateReturn?.nominalPipeIn ?? null,
    detail,
    calculation,
  };
}

/**
 * Build flat live calculation sheet block options (`template`, `title`,
 * `options`) for `mech.steam_pipe_sizing`. Pass directly to
 * `documents.placeCalcBlock`.
 */
export function steamPipeSizingBlock(spec: SteamPipeSizingBlockSpec): SteamPipeSizingBlockOptions {
  assertKnownOptions(spec, ALLOWED_BLOCK_OPTIONS, "mechanical.steamPipeSizingBlock");
  const { mark, title, ...rawInputs } = spec;
  validateBlockSpec(rawInputs, "mechanical.steamPipeSizingBlock");

  const cleanMark = typeof mark === "string" && mark.trim() !== "" ? sanitizeText(mark) : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim() !== ""
      ? sanitizeText(title)
      : cleanMark
        ? `STEAM & CONDENSATE PIPE SIZING (ASHRAE CH. 22) — ${cleanMark.toUpperCase()}`
        : "STEAM & CONDENSATE PIPE SIZING (ASHRAE CH. 22)";

  const options: Record<string, string | number> = {
    inlet_psig: rawInputs.inlet_psig,
    ...(rawInputs.barometric_psia !== undefined ? { barometric_psia: rawInputs.barometric_psia } : {}),
    ...(rawInputs.steam_lb_hr !== undefined ? { steam_lb_hr: rawInputs.steam_lb_hr } : {}),
    ...(rawInputs.load_mbh !== undefined ? { load_mbh: rawInputs.load_mbh } : {}),
    ...(rawInputs.schedule !== undefined ? { schedule: rawInputs.schedule } : {}),
    ...(rawInputs.service !== undefined ? { service: rawInputs.service } : {}),
    ...(rawInputs.nominal_pipe_in !== undefined ? { nominal_pipe_in: rawInputs.nominal_pipe_in } : {}),
    ...(rawInputs.equiv_length_ft !== undefined ? { equiv_length_ft: rawInputs.equiv_length_ft } : {}),
    ...(rawInputs.fittings_pct !== undefined ? { fittings_pct: rawInputs.fittings_pct } : {}),
    ...(rawInputs.max_velocity_fpm !== undefined ? { max_velocity_fpm: rawInputs.max_velocity_fpm } : {}),
    ...(rawInputs.max_dp_psi_per_100ft !== undefined ? { max_dp_psi_per_100ft: rawInputs.max_dp_psi_per_100ft } : {}),
    ...(rawInputs.max_total_dp_psi !== undefined ? { max_total_dp_psi: rawInputs.max_total_dp_psi } : {}),
    ...(rawInputs.return_type !== undefined ? { return_type: rawInputs.return_type } : {}),
    ...(rawInputs.return_schedule !== undefined ? { return_schedule: rawInputs.return_schedule } : {}),
    ...(rawInputs.trap_downstream_psig !== undefined ? { trap_downstream_psig: rawInputs.trap_downstream_psig } : {}),
    ...(rawInputs.return_dp_grade_psi_per_100ft !== undefined
      ? { return_dp_grade_psi_per_100ft: rawInputs.return_dp_grade_psi_per_100ft }
      : {}),
    ...(rawInputs.return_nominal_pipe_in !== undefined ? { return_nominal_pipe_in: rawInputs.return_nominal_pipe_in } : {}),
    ...(rawInputs.max_return_velocity_fps !== undefined ? { max_return_velocity_fps: rawInputs.max_return_velocity_fps } : {}),
    ...(cleanMark !== undefined ? { mark: cleanMark } : {}),
  };

  return {
    template: STEAM_PIPE_CALC_ID,
    title: resolvedTitle,
    options,
  };
}

export const steamPipeKit = {
  steamPipeSizing,
  steamPipeSizingBlock,
} as const;
