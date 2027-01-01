// SPDX-License-Identifier: Apache-2.0
/**
 * Pack-decoupled script-kit helpers for ASHRAE / REHVA Guidebook No. 5 active
 * and passive chilled beam cooling/heating sizing, induced air balance,
 * primary air latent decoupling, and dew-point condensation margin
 * (`mech.chilled_beam_sizing`).
 *
 * Keeps `@permitzip/bim-script` free of `@permitzip/bim-pack-mechanical`
 * imports by invoking `ctx.calc({ calc: "mech.chilled_beam_sizing", inputs })`
 * and emitting flat scalar block options for `documents.placeCalcBlock`.
 */
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type ChilledBeamMode = "active" | "passive";
export type ChilledBeamCondensationRisk = "safe" | "below_margin" | "condensing";
export type ChilledBeamStatus = "PASS" | "FAIL";

/** Inputs for `mechanical.chilledBeamSizing` and `mechanical.chilledBeamBlock`. */
export interface ChilledBeamSizingSpec {
  /** Optional zone or chilled beam schedule mark (e.g. `"ACB-1"`, `"PCB-1"`). */
  readonly mark?: string;
  /** `"active"` (primary air induction + chilled-water coil) or `"passive"` (buoyancy-driven coil). */
  readonly mode: ChilledBeamMode;
  /** Room design dry-bulb temperature, °F (e.g. `75`). */
  readonly room_db_f: number;
  /** Room design relative humidity, % (e.g. `50`). */
  readonly room_rh_pct: number;
  /** Site elevation above sea level, ft (default `0`). */
  readonly elevation_ft?: number;
  /** Space design sensible cooling load, Btu/h (`> 0`). */
  readonly space_sensible_btuh: number;
  /** Space design latent cooling load, Btu/h (`>= 0`). */
  readonly space_latent_btuh: number;
  /** Primary (DOAS) supply airflow, cfm. Required (`> 0`) for active beams; optional for passive beams. */
  readonly primary_air_cfm?: number;
  /** Primary (DOAS) supply dry-bulb temperature, °F (required when `primary_air_cfm > 0`). */
  readonly primary_air_db_f?: number;
  /** Primary (DOAS) supply dew-point temperature, °F (give one of dp, wb, or w_gr_lb when `primary_air_cfm > 0`). */
  readonly primary_air_dp_f?: number;
  /** Primary (DOAS) supply wet-bulb temperature, °F (give one of dp, wb, or w_gr_lb when `primary_air_cfm > 0`). */
  readonly primary_air_wb_f?: number;
  /** Primary (DOAS) supply humidity ratio, gr/lb dry air (give one of dp, wb, or w_gr_lb when `primary_air_cfm > 0`). */
  readonly primary_air_w_gr_lb?: number;
  /** Active beam induction ratio (induced/primary airflow; typical `3.0`–`5.0` active, `0` passive). */
  readonly induction_ratio?: number;
  /** Active beam nozzle static pressure, in. w.g. (typical `0.3`–`0.8`; warns above `1.0`). */
  readonly nozzle_static_in_wg?: number;
  /** Chilled-water entering water temperature (EWT), °F (must exceed room dew point + safety margin). */
  readonly ewt_f: number;
  /** Chilled-water temperature rise (LWT − EWT), °F (typical `4`–`6`; default `4`). */
  readonly water_delta_t_f?: number;
  /** Minimum condensation safety margin (EWT − room dew point), °F (default `2.0`). */
  readonly min_condensation_margin_f?: number;
  /** Catalog sensible cooling rating per linear foot at ΔT_mean = 15 °F (default `220` active, `120` passive). */
  readonly beam_rated_sensible_btuh_per_ft?: number;
  /** Active/passive length per chilled beam, ft (default `8`). */
  readonly beam_length_ft?: number;
  /** Provided beam count; omit to auto-size to `requiredBeamCount`, or pass to verify utilization. */
  readonly beam_count?: number;
  /** Optional space sensible heating load for 4-pipe or changeover heating verification, Btu/h. */
  readonly space_heating_btuh?: number;
  /** Optional heating entering water temperature, °F (default `110`; warns above `120`). */
  readonly heating_ewt_f?: number;
  /** Optional heating water temperature drop, °F (default `15`). */
  readonly heating_water_delta_t_f?: number;
  /** Optional winter room design dry-bulb temperature, °F (default `70`). */
  readonly heating_room_db_f?: number;
  /** Optional catalog heating rating per foot at ΔT_mean = 30 °F (default `300` active, `180` passive). */
  readonly beam_rated_heating_btuh_per_ft?: number;
}

export interface ChilledBeamHeatingDetail {
  readonly spaceHeatingBtuh: number;
  readonly heatingRoomDbF: number;
  readonly heatingEwtF: number;
  readonly heatingLwtF: number;
  readonly heatingMwtF: number;
  readonly heatingWaterDeltaTF: number;
  readonly dtHeatingWaterRoomF: number;
  readonly ratedHeatingBtuhPerFt: number;
  readonly effectiveHeatingBtuhPerFt: number;
  readonly installedHeatingCapacityBtuh: number;
  readonly heatingUtilizationPct: number | null;
  readonly heatingHwGpm: number;
  readonly heatingBeamGpm: number;
  readonly heatingPass: boolean;
  readonly stratificationWarning: boolean;
}

export interface ChilledBeamDetail {
  readonly mark: string | null;
  readonly mode: ChilledBeamMode;
  readonly status: ChilledBeamStatus;
  readonly elevationFt: number;
  readonly barometricPressurePa: number;
  readonly altitudeFactor: number;
  readonly sensibleFactorIp: number;
  readonly latentFactorGrIp: number;
  readonly latentFactorKlbIp: number;
  readonly roomDbF: number;
  readonly roomRhPct: number;
  readonly roomWbF: number;
  readonly roomDpF: number;
  readonly wRoomGrLb: number;
  readonly primaryAirCfm: number;
  readonly primaryAirDbF: number | null;
  readonly primaryAirDpF: number | null;
  readonly primaryAirWbF: number | null;
  readonly wPaGrLb: number | null;
  readonly spaceLatentBtuh: number;
  readonly qLatentPaBtuh: number;
  readonly latentSurplusBtuh: number;
  readonly latentBalancePass: boolean;
  readonly resultingRoomWGrLb: number | null;
  readonly resultingRoomDpF: number | null;
  readonly resultingRoomRhPct: number | null;
  readonly secondaryCondensationRisk: boolean;
  readonly ewtF: number;
  readonly minCondensationMarginF: number;
  readonly condensationMarginF: number;
  readonly condensationRisk: ChilledBeamCondensationRisk;
  readonly condensationPass: boolean;
  readonly spaceSensibleBtuh: number;
  readonly qSensiblePaBtuh: number;
  readonly qCoilReqBtuh: number;
  readonly inductionRatio: number;
  readonly inducedAirCfm: number;
  readonly totalSupplyCfm: number;
  readonly dischargeDbF: number | null;
  readonly dischargeComfortOk: boolean;
  readonly nozzleStaticInWg: number | null;
  readonly waterDeltaTF: number;
  readonly lwtF: number;
  readonly mwtF: number;
  readonly dtRoomWaterF: number;
  readonly ratedSensibleBtuhPerFt: number;
  readonly effectiveSensibleBtuhPerFt: number;
  readonly requiredBeamFt: number;
  readonly beamLengthFt: number;
  readonly requiredBeamCount: number;
  readonly providedBeamCount: number;
  readonly beamCountAutoSized: boolean;
  readonly providedBeamFt: number;
  readonly installedCoilCapacityBtuh: number;
  readonly beamUtilizationPct: number | null;
  readonly beamSizingPass: boolean;
  readonly totalChwGpm: number;
  readonly beamChwGpm: number;
  readonly heating: ChilledBeamHeatingDetail | null;
  readonly failedChecks: readonly string[];
  readonly advisories: readonly string[];
}

export interface ChilledBeamSizingResult {
  readonly calc: "mech.chilled_beam_sizing";
  readonly status: ChilledBeamStatus;
  readonly detail: ChilledBeamDetail;
  readonly calculation: RunResult;
}

export interface ChilledBeamBlockResult {
  readonly template: "mech.chilled_beam_sizing";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const CHILLED_BEAM_CALC_ID = "mech.chilled_beam_sizing" as const;

const ALLOWED_OPTIONS = knownOptionKeys<ChilledBeamSizingSpec>({
  mark: true,
  mode: true,
  room_db_f: true,
  room_rh_pct: true,
  elevation_ft: true,
  space_sensible_btuh: true,
  space_latent_btuh: true,
  primary_air_cfm: true,
  primary_air_db_f: true,
  primary_air_dp_f: true,
  primary_air_wb_f: true,
  primary_air_w_gr_lb: true,
  induction_ratio: true,
  nozzle_static_in_wg: true,
  ewt_f: true,
  water_delta_t_f: true,
  min_condensation_margin_f: true,
  beam_rated_sensible_btuh_per_ft: true,
  beam_length_ft: true,
  beam_count: true,
  space_heating_btuh: true,
  heating_ewt_f: true,
  heating_water_delta_t_f: true,
  heating_room_db_f: true,
  beam_rated_heating_btuh_per_ft: true,
});

const NUMERIC_OPTION_KEYS = [
  "room_db_f",
  "room_rh_pct",
  "elevation_ft",
  "space_sensible_btuh",
  "space_latent_btuh",
  "primary_air_cfm",
  "primary_air_db_f",
  "primary_air_dp_f",
  "primary_air_wb_f",
  "primary_air_w_gr_lb",
  "induction_ratio",
  "nozzle_static_in_wg",
  "ewt_f",
  "water_delta_t_f",
  "min_condensation_margin_f",
  "beam_rated_sensible_btuh_per_ft",
  "beam_length_ft",
  "beam_count",
  "space_heating_btuh",
  "heating_ewt_f",
  "heating_water_delta_t_f",
  "heating_room_db_f",
  "beam_rated_heating_btuh_per_ft",
] as const;

function validateBlockFields(spec: ChilledBeamSizingSpec, label: string): Record<string, string | number> {
  if (spec.mode !== "active" && spec.mode !== "passive") {
    throw new ScriptRunError(`${label}: mode must be "active" or "passive".`);
  }
  const options: Record<string, string | number> = { mode: spec.mode };
  if (spec.mark !== undefined) {
    const trimmed = spec.mark.trim();
    if (!trimmed) throw new ScriptRunError(`${label}: mark must be a non-empty string.`);
    options.mark = trimmed;
  }
  for (const key of NUMERIC_OPTION_KEYS) {
    const val = spec[key];
    if (val === undefined) continue;
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new ScriptRunError(`${label}: ${key} must be a finite number.`);
    }
    options[key] = val;
  }
  if (typeof spec.room_db_f !== "number" || !Number.isFinite(spec.room_db_f)) {
    throw new ScriptRunError(`${label}: room_db_f is required.`);
  }
  if (typeof spec.room_rh_pct !== "number" || !Number.isFinite(spec.room_rh_pct) || spec.room_rh_pct <= 0 || spec.room_rh_pct > 100) {
    throw new ScriptRunError(`${label}: room_rh_pct must be in (0, 100].`);
  }
  if (typeof spec.space_sensible_btuh !== "number" || !Number.isFinite(spec.space_sensible_btuh) || spec.space_sensible_btuh <= 0) {
    throw new ScriptRunError(`${label}: space_sensible_btuh must be > 0.`);
  }
  if (typeof spec.space_latent_btuh !== "number" || !Number.isFinite(spec.space_latent_btuh) || spec.space_latent_btuh < 0) {
    throw new ScriptRunError(`${label}: space_latent_btuh must be >= 0.`);
  }
  if (typeof spec.ewt_f !== "number" || !Number.isFinite(spec.ewt_f)) {
    throw new ScriptRunError(`${label}: ewt_f is required.`);
  }
  const paCfm = spec.primary_air_cfm ?? 0;
  if (spec.mode === "active" && paCfm <= 0) {
    throw new ScriptRunError(`${label}: active chilled beams require primary_air_cfm > 0.`);
  }
  if (spec.mode === "passive" && spec.induction_ratio !== undefined && spec.induction_ratio > 0) {
    throw new ScriptRunError(`${label}: passive chilled beams must have induction_ratio = 0.`);
  }
  if (paCfm > 0) {
    if (spec.primary_air_db_f === undefined) {
      throw new ScriptRunError(`${label}: primary_air_db_f is required when primary_air_cfm > 0.`);
    }
    const moistureCount = [spec.primary_air_dp_f, spec.primary_air_wb_f, spec.primary_air_w_gr_lb].filter((v) => v !== undefined).length;
    if (moistureCount !== 1) {
      throw new ScriptRunError(`${label}: give exactly one of primary_air_dp_f, primary_air_wb_f, or primary_air_w_gr_lb when primary_air_cfm > 0.`);
    }
  }
  return options;
}

/**
 * Evaluate active or passive chilled beam cooling/heating sizing, DOAS latent
 * balance, condensation safety margin, induced air balance, and hydronic flow
 * via `mech.chilled_beam_sizing`. Read-only.
 */
export function chilledBeamSizing(ctx: ScriptContext, spec: ChilledBeamSizingSpec): ChilledBeamSizingResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "mechanical.chilledBeamSizing");
  const calculation = ctx.calc({ calc: CHILLED_BEAM_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`mech.chilled_beam_sizing did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as ChilledBeamDetail;
  return { calc: CHILLED_BEAM_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Validate chilled beam sizing inputs and build a live `mech.chilled_beam_sizing`
 * calculation sheet block (`{ template, title, options }`) ready to pass to
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { title: block.title, options: block.options })`.
 */
export function chilledBeamBlock(spec: ChilledBeamSizingSpec): ChilledBeamBlockResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "mechanical.chilledBeamBlock");
  const options = validateBlockFields(spec, "mechanical.chilledBeamBlock");
  const mark = typeof options.mark === "string" ? options.mark : null;
  const title = mark ? `CHILLED BEAM SIZING - ${mark} (ASHRAE / REHVA)` : "CHILLED BEAM SIZING (ASHRAE / REHVA)";
  return { template: CHILLED_BEAM_CALC_ID, title, options };
}

export const chilledBeam = Object.freeze({ chilledBeamSizing, chilledBeamBlock });
