// SPDX-License-Identifier: Apache-2.0
import {
  SOLAR_PV_CALC_ID,
  SOLAR_PV_SHEET_ID,
  solarPvSheetOptions,
  type SolarPvInterconnectionMethod,
  type SolarPvInterconnectionStatus,
  type SolarPvResult,
  type SolarPvStatus,
} from "@permitzip/bim-pack-electrical";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type {
  SolarPvInterconnectionMethod,
  SolarPvInterconnectionStatus,
  SolarPvResult,
  SolarPvStatus,
};

export interface SolarPvSizingSpec {
  readonly mark?: string;
  readonly module_pmax_w: number;
  readonly module_voc_v: number;
  readonly module_vmp_v: number;
  readonly module_isc_a: number;
  readonly module_imp_a: number;
  readonly voc_temp_coeff_pct_per_c: number;
  readonly vmp_temp_coeff_pct_per_c?: number;
  readonly module_max_series_fuse_a?: number;
  readonly min_ambient_temp_c: number;
  readonly max_ambient_temp_c: number;
  readonly cell_temp_rise_c?: number;
  readonly inverter_max_dc_v: number;
  readonly mppt_min_v: number;
  readonly mppt_max_v: number;
  readonly inverter_ac_kw: number;
  readonly inverter_ac_voltage_v: number;
  readonly inverter_phases: 1 | 3;
  readonly inverter_max_ac_output_a?: number;
  readonly inverter_count?: number;
  readonly modules_per_string: number;
  readonly parallel_strings_per_inverter: number;
  readonly panel_busbar_rating_a?: number;
  readonly main_breaker_rating_a?: number;
  readonly service_rating_a?: number;
  readonly interconnection_method?: SolarPvInterconnectionMethod;
}

export interface SolarPvSizingResult {
  readonly calc: "electrical.solar_pv_nec690";
  readonly status: SolarPvStatus;
  readonly detail: SolarPvResult;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface SolarPvSizingBlockResult {
  readonly template: "electrical.solar_pv_nec690";
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<SolarPvSizingSpec>({
  mark: true,
  module_pmax_w: true,
  module_voc_v: true,
  module_vmp_v: true,
  module_isc_a: true,
  module_imp_a: true,
  voc_temp_coeff_pct_per_c: true,
  vmp_temp_coeff_pct_per_c: true,
  module_max_series_fuse_a: true,
  min_ambient_temp_c: true,
  max_ambient_temp_c: true,
  cell_temp_rise_c: true,
  inverter_max_dc_v: true,
  mppt_min_v: true,
  mppt_max_v: true,
  inverter_ac_kw: true,
  inverter_ac_voltage_v: true,
  inverter_phases: true,
  inverter_max_ac_output_a: true,
  inverter_count: true,
  modules_per_string: true,
  parallel_strings_per_inverter: true,
  panel_busbar_rating_a: true,
  main_breaker_rating_a: true,
  service_rating_a: true,
  interconnection_method: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSolarPvSpec(spec: SolarPvSizingSpec, label: string): void {
  if (!isRecord(spec)) throw new ScriptRunError(`${label} requires a specification object.`);
  assertKnownOptions(spec, ALLOWED_OPTIONS, label);
}

/**
 * Size and verify a commercial solar PV array under NEC 2023 Articles 690 & 705
 * (`electrical.solar_pv_nec690`): cold Voc string ceiling (690.7(A)(1)), hot/cold MPPT
 * window, DC/AC inverter loading ratio, DC source & combined circuit sizing (690.8/690.9
 * with 3+ parallel string fusing check), inverter AC output circuit (705.28), and
 * load-side 120% opposite-end / sum-of-breakers or supply-side tap compliance (705.12(B)(3)
 * / 705.11). Read-only.
 */
function solarPvSizing(ctx: ScriptContext, spec: SolarPvSizingSpec): SolarPvSizingResult {
  assertSolarPvSpec(spec, "electrical.solarPvSizing");
  const calculation = ctx.calc({ calc: SOLAR_PV_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`electrical.solar_pv_nec690 did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as SolarPvResult;
  return { calc: SOLAR_PV_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `electrical.solar_pv_nec690` calculation sheet block spec (`{ template, options }`)
 * to pass directly into `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
function solarPvSizingBlock(spec: SolarPvSizingSpec): SolarPvSizingBlockResult {
  assertSolarPvSpec(spec, "electrical.solarPvSizingBlock");
  const built = solarPvSheetOptions(spec);
  if ("refused" in built) throw new ScriptRunError(`electrical.solarPvSizingBlock: ${built.refused}`);
  return { template: SOLAR_PV_SHEET_ID, options: built.options };
}

export const solarPv = Object.freeze({ solarPvSizing, solarPvSizingBlock });
