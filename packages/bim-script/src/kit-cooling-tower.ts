// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type CoolingTowerType = "open_axial" | "open_centrifugal" | "closed_axial";
export type CoolingTowerRedundancy = "none" | "n_plus_1";

/** Inputs for `mechanical.coolingTowerSizing` (`mech.cooling_tower_sizing`). */
export interface CoolingTowerSizingSpec {
  readonly chiller_tons?: number;
  readonly heat_rejection_btuh_per_ton?: number;
  readonly heat_rejection_btuh?: number;
  readonly heat_rejection_mbtuh?: number;
  readonly ewt_f: number;
  readonly lwt_f: number;
  readonly wet_bulb_f: number;
  readonly flow_gpm?: number;
  readonly cells?: number;
  readonly redundancy?: CoolingTowerRedundancy;
  readonly evap_latent_fraction?: number;
  readonly drift_rate_pct?: number;
  readonly cycles_of_concentration?: number;
  readonly makeup_tds_ppm?: number;
  readonly max_basin_tds_ppm?: number;
  readonly peak_hours_per_day?: number;
  readonly tower_type?: CoolingTowerType;
  readonly fan_hp_total?: number;
  readonly piping_draindown_gal?: number;
  readonly basin_volume_gal?: number;
  readonly basin_surge_minutes?: number;
}

/** Structured detail returned by `mechanical.coolingTowerSizing`. */
export interface CoolingTowerSizingDetail {
  readonly capacityMode: "chiller_tons" | "heat_rejection_btuh" | "heat_rejection_mbtuh";
  readonly chillerTons: number | null;
  readonly heatRejectionBtuhPerTon: number | null;
  readonly heatRejectionBtuh: number;
  readonly heatRejectionMbtuh: number;
  readonly ctiNominalTons: number;
  readonly ewtF: number;
  readonly lwtF: number;
  readonly wetBulbF: number;
  readonly rangeF: number;
  readonly approachF: number;
  readonly effectivenessPct: number;
  readonly thermalFlowGpm: number;
  readonly designFlowGpm: number;
  readonly flowDeviationPct: number | null;
  readonly dutyCells: number;
  readonly standbyCells: number;
  readonly installedCells: number;
  readonly redundancy: CoolingTowerRedundancy;
  readonly flowPerCellGpm: number;
  readonly heatRejectionPerCellBtuh: number;
  readonly evapLatentFraction: number;
  readonly evaporationGpm: number;
  readonly evaporationConservativeGpm: number;
  readonly driftRatePct: number;
  readonly driftGpm: number;
  readonly targetCoc: number;
  readonly effectiveCoc: number;
  readonly maxDriftLimitedCoc: number | null;
  readonly driftLimited: boolean;
  readonly blowdownGpm: number;
  readonly makeupGpm: number;
  readonly makeupGph: number;
  readonly peakHoursPerDay: number;
  readonly makeupGpd: number;
  readonly recommendedMakeupPipeIn: number;
  readonly makeupPipeVelocityFps: number;
  readonly makeupTdsPpm: number | null;
  readonly maxBasinTdsPpm: number | null;
  readonly maxTdsCoc: number | null;
  readonly basinTdsPpm: number | null;
  readonly waterChemistryPass: boolean | null;
  readonly towerType: CoolingTowerType;
  readonly fanHpTotal: number | null;
  readonly fanGpmPerHp: number | null;
  readonly ashrae901MinGpmPerHp: number;
  readonly fanPowerPass: boolean | null;
  readonly basinSurgeMinutes: number;
  readonly basinOperatingReserveGal: number;
  readonly pipingDraindownGal: number | null;
  readonly requiredBasinVolumeGal: number;
  readonly basinVolumeGal: number | null;
  readonly basinMarginGal: number | null;
  readonly basinPass: boolean | null;
  readonly passes: boolean;
}

/** Return value of `mechanical.coolingTowerSizing`. */
export interface CoolingTowerSizingResult {
  readonly calc: "mech.cooling_tower_sizing";
  readonly passes: boolean;
  readonly detail: CoolingTowerSizingDetail;
  readonly calculation: RunResult;
}

/** Inputs for `mechanical.coolingTowerBlock`, ready for `documents.placeCalcBlock`. */
export interface CoolingTowerBlockSpec extends CoolingTowerSizingSpec {
  readonly mark?: string;
  readonly title?: string;
}

/** Template, title, and flat options returned by `mechanical.coolingTowerBlock`. */
export interface CoolingTowerBlockOptions {
  readonly template: "mech.cooling_tower_sizing";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

const COOLING_TOWER_CALC_ID = "mech.cooling_tower_sizing" as const;

const SIZING_KEYS = knownOptionKeys<CoolingTowerSizingSpec>({
  chiller_tons: true,
  heat_rejection_btuh_per_ton: true,
  heat_rejection_btuh: true,
  heat_rejection_mbtuh: true,
  ewt_f: true,
  lwt_f: true,
  wet_bulb_f: true,
  flow_gpm: true,
  cells: true,
  redundancy: true,
  evap_latent_fraction: true,
  drift_rate_pct: true,
  cycles_of_concentration: true,
  makeup_tds_ppm: true,
  max_basin_tds_ppm: true,
  peak_hours_per_day: true,
  tower_type: true,
  fan_hp_total: true,
  piping_draindown_gal: true,
  basin_volume_gal: true,
  basin_surge_minutes: true,
});

const BLOCK_KEYS = knownOptionKeys<CoolingTowerBlockSpec>({
  chiller_tons: true,
  heat_rejection_btuh_per_ton: true,
  heat_rejection_btuh: true,
  heat_rejection_mbtuh: true,
  ewt_f: true,
  lwt_f: true,
  wet_bulb_f: true,
  flow_gpm: true,
  cells: true,
  redundancy: true,
  evap_latent_fraction: true,
  drift_rate_pct: true,
  cycles_of_concentration: true,
  makeup_tds_ppm: true,
  max_basin_tds_ppm: true,
  peak_hours_per_day: true,
  tower_type: true,
  fan_hp_total: true,
  piping_draindown_gal: true,
  basin_volume_gal: true,
  basin_surge_minutes: true,
  mark: true,
  title: true,
});

const OPTION_FIELD_NAMES = [
  "chiller_tons",
  "heat_rejection_btuh_per_ton",
  "heat_rejection_btuh",
  "heat_rejection_mbtuh",
  "ewt_f",
  "lwt_f",
  "wet_bulb_f",
  "flow_gpm",
  "cells",
  "redundancy",
  "evap_latent_fraction",
  "drift_rate_pct",
  "cycles_of_concentration",
  "makeup_tds_ppm",
  "max_basin_tds_ppm",
  "peak_hours_per_day",
  "tower_type",
  "fan_hp_total",
  "piping_draindown_gal",
  "basin_volume_gal",
  "basin_surge_minutes",
] as const;

export function coolingTowerSizing(ctx: ScriptContext, spec: CoolingTowerSizingSpec): CoolingTowerSizingResult {
  assertKnownOptions(spec, SIZING_KEYS, "mechanical.coolingTowerSizing");
  const calculation = ctx.calc({ calc: COOLING_TOWER_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`${COOLING_TOWER_CALC_ID} did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as CoolingTowerSizingDetail;
  return {
    calc: COOLING_TOWER_CALC_ID,
    passes: detail.passes,
    detail,
    calculation,
  };
}

export function coolingTowerBlock(spec: CoolingTowerBlockSpec): CoolingTowerBlockOptions {
  assertKnownOptions(spec, BLOCK_KEYS, "mechanical.coolingTowerBlock");
  const modeCount =
    (spec.chiller_tons !== undefined ? 1 : 0) +
    (spec.heat_rejection_btuh !== undefined ? 1 : 0) +
    (spec.heat_rejection_mbtuh !== undefined ? 1 : 0);
  if (modeCount !== 1) {
    throw new ScriptRunError("mechanical.coolingTowerBlock: provide exactly one of chiller_tons, heat_rejection_btuh, or heat_rejection_mbtuh.");
  }
  if (!Number.isFinite(spec.ewt_f) || !Number.isFinite(spec.lwt_f) || !Number.isFinite(spec.wet_bulb_f)) {
    throw new ScriptRunError("mechanical.coolingTowerBlock: ewt_f, lwt_f, and wet_bulb_f must be finite numbers.");
  }
  if (spec.ewt_f <= spec.lwt_f) {
    throw new ScriptRunError("mechanical.coolingTowerBlock: ewt_f must be greater than lwt_f.");
  }
  if (spec.lwt_f <= spec.wet_bulb_f) {
    throw new ScriptRunError("mechanical.coolingTowerBlock: lwt_f must be greater than wet_bulb_f.");
  }
  const options: Record<string, string | number> = {};
  for (const key of OPTION_FIELD_NAMES) {
    const val = spec[key];
    if (val !== undefined) options[key] = val;
  }
  const cleanMark = typeof spec.mark === "string" && spec.mark.trim() ? spec.mark.trim() : undefined;
  if (cleanMark) options.mark = cleanMark;
  const resolvedTitle =
    typeof spec.title === "string" && spec.title.trim()
      ? spec.title.trim()
      : cleanMark
        ? `COOLING TOWER SIZING & WATER BALANCE - ${cleanMark.toUpperCase()}`
        : "COOLING TOWER SIZING & WATER BALANCE (ASHRAE CH. 40 / 90.1)";
  return {
    template: COOLING_TOWER_CALC_ID,
    title: resolvedTitle,
    options,
  };
}
