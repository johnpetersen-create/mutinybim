// SPDX-License-Identifier: Apache-2.0
import type { RunResult } from "@permitzip/bim-calc";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * `mechanical.plateHeatExchanger` and `mechanical.plateHeatExchangerBlock`:
 * AHRI Standard 400 / ASHRAE HVAC Systems & Equipment Ch. 44
 * plate-and-frame liquid-to-liquid heat exchanger thermal and
 * hydraulic sizing calculator and live calculation sheet block helper.
 *
 * Strictly pack-decoupled: invokes registered calc `mech.plate_heat_exchanger`
 * via `ctx.calc` and emits flat `CalcBlockSpec` options compatible with
 * `CALC_SHEET_POINT` (`mech.plate_heat_exchanger`).
 */

export const PLATE_HEAT_EXCHANGER_CALC_ID = "mech.plate_heat_exchanger" as const;

export type PlateHeatExchangerApplication =
  | "waterside_economizer"
  | "hydronic_isolation"
  | "district_energy"
  | "domestic_hot_water"
  | "custom";

export type PlateHeatExchangerFluid = "water" | "ethylene_glycol" | "propylene_glycol";

/** Inputs for `mechanical.plateHeatExchanger` (AHRI 400 / ASHRAE Ch. 44). */
export interface PlateHeatExchangerSpec {
  /** HVAC application mode (default `"hydronic_isolation"`). */
  readonly application?: PlateHeatExchangerApplication;
  /** Hot-side liquid (default `"water"`). */
  readonly hotFluid?: PlateHeatExchangerFluid;
  /** Hot-side glycol weight percentage (0–60%). Omit or 0 for water; > 0 for glycol. */
  readonly hotGlycolPct?: number;
  /** Cold-side liquid (default `"water"`). */
  readonly coldFluid?: PlateHeatExchangerFluid;
  /** Cold-side glycol weight percentage (0–60%). Omit or 0 for water; > 0 for glycol. */
  readonly coldGlycolPct?: number;
  /** Hot-side entering fluid temperature: a temperature `Measure` or finite number in °F. */
  readonly hotEnteringTemp: Measure | number;
  /** Hot-side leaving fluid temperature: a temperature `Measure` or finite number in °F (solved if omitted). */
  readonly hotLeavingTemp?: Measure | number;
  /** Cold-side entering fluid temperature: a temperature `Measure` or finite number in °F. */
  readonly coldEnteringTemp: Measure | number;
  /** Cold-side leaving fluid temperature: a temperature `Measure` or finite number in °F (solved if omitted). */
  readonly coldLeavingTemp?: Measure | number;
  /** Thermal duty in MBH (1,000 Btu/hr). Mutually exclusive with `dutyTons`. */
  readonly dutyMbh?: number;
  /** Thermal duty in refrigeration tons (1 ton = 12 MBH). Mutually exclusive with `dutyMbh`. */
  readonly dutyTons?: number;
  /** Hot-side flow rate in GPM (solved from duty and leaving temp if omitted). */
  readonly hotGpm?: number;
  /** Cold-side flow rate in GPM (solved from duty and leaving temp if omitted). */
  readonly coldGpm?: number;
  /** Clean overall heat transfer coefficient U_clean in Btu/(hr·ft²·°F) (default 1,000 water, 750 glycol). */
  readonly cleanUBtuhSfF?: number;
  /** Hot-side AHRI 400 / TEMA fouling resistance in hr·ft²·°F/Btu. */
  readonly hotFoulingRf?: number;
  /** Cold-side AHRI 400 / TEMA fouling resistance in hr·ft²·°F/Btu. */
  readonly coldFoulingRf?: number;
  /** Surface area overdesign margin percentage (default `10`). */
  readonly surfaceMarginPct?: number;
  /** Effective heat-transfer area per thermal plate in ft² (default `6.0`). */
  readonly effectiveAreaPerPlateSf?: number;
  /** Optional provided thermal surface area (ft²) to verify against required fouled design area. */
  readonly providedSurfaceAreaSf?: number;
  /** Optional hot-side port nozzle nominal pipe diameter (in). Auto-sized <= 15 fps if omitted. */
  readonly hotNozzleIn?: number;
  /** Optional cold-side port nozzle nominal pipe diameter (in). Auto-sized <= 15 fps if omitted. */
  readonly coldNozzleIn?: number;
  /** Maximum allowable hydraulic head loss per side in ft w.g. Set the project's own; the default `25.0` is not a code limit. */
  readonly maxHeadLossFt?: number;
  /** Maximum allowable port nozzle velocity in ft/s (default `15.0`). */
  readonly maxNozzleVelocityFps?: number;
  /**
   * Maximum allowable approach temperature in °F. A `waterside_economizer` is tested at its cold end, chilled
   * water leaving minus tower water entering (default `3.0`); the others at the closest end, with no default.
   */
  readonly maxApproachF?: number;
  /** Optional equipment mark for reporting (e.g. `"HX-1"`). */
  readonly mark?: string;
  /** Optional project design basis note. */
  readonly basis?: string;
}

/** Inputs for `mechanical.plateHeatExchangerBlock`: same as `PlateHeatExchangerSpec`. */
export type PlateHeatExchangerBlockSpec = PlateHeatExchangerSpec;

/** Live calculation sheet block payload ready for `documents.placeCalcBlock`. */
export interface PlateHeatExchangerBlock {
  readonly template: "mech.plate_heat_exchanger";
  readonly options: Readonly<Record<string, string | number>>;
}

const VALID_APPLICATIONS = new Set<string>([
  "waterside_economizer",
  "hydronic_isolation",
  "district_energy",
  "domestic_hot_water",
  "custom",
]);

const VALID_FLUIDS = new Set<string>(["water", "ethylene_glycol", "propylene_glycol"]);

const SPEC_OPTIONS = knownOptionKeys<PlateHeatExchangerSpec>({
  application: true,
  hotFluid: true,
  hotGlycolPct: true,
  coldFluid: true,
  coldGlycolPct: true,
  hotEnteringTemp: true,
  hotLeavingTemp: true,
  coldEnteringTemp: true,
  coldLeavingTemp: true,
  dutyMbh: true,
  dutyTons: true,
  hotGpm: true,
  coldGpm: true,
  cleanUBtuhSfF: true,
  hotFoulingRf: true,
  coldFoulingRf: true,
  surfaceMarginPct: true,
  effectiveAreaPerPlateSf: true,
  providedSurfaceAreaSf: true,
  hotNozzleIn: true,
  coldNozzleIn: true,
  maxHeadLossFt: true,
  maxNozzleVelocityFps: true,
  maxApproachF: true,
  mark: true,
  basis: true,
});

function tempF(value: Measure | number, what: string, helper: string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ScriptRunError(`${helper}: ${what} must be a finite number in °F.`);
    return value;
  }
  if (typeof value !== "object" || value === null || value.kind !== "temperature") {
    throw new ScriptRunError(
      `${helper}: ${what} must be a temperature measure (e.g. units.of("temperature", 56, "degF")) or a number in °F.`,
    );
  }
  return Math.round(measureIn(value, "degF") * 1e6) / 1e6;
}

function normalizeWireInputs(spec: PlateHeatExchangerSpec, helper: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    hot_entering_temp_f: tempF(spec.hotEnteringTemp, "hotEnteringTemp", helper),
    cold_entering_temp_f: tempF(spec.coldEnteringTemp, "coldEnteringTemp", helper),
  };
  if (spec.application !== undefined) out.application = spec.application;
  if (spec.hotFluid !== undefined) out.hot_fluid = spec.hotFluid;
  if (spec.hotGlycolPct !== undefined) out.hot_glycol_pct = spec.hotGlycolPct;
  if (spec.coldFluid !== undefined) out.cold_fluid = spec.coldFluid;
  if (spec.coldGlycolPct !== undefined) out.cold_glycol_pct = spec.coldGlycolPct;
  if (spec.hotLeavingTemp !== undefined) out.hot_leaving_temp_f = tempF(spec.hotLeavingTemp, "hotLeavingTemp", helper);
  if (spec.coldLeavingTemp !== undefined) out.cold_leaving_temp_f = tempF(spec.coldLeavingTemp, "coldLeavingTemp", helper);
  if (spec.dutyMbh !== undefined) out.duty_mbh = spec.dutyMbh;
  if (spec.dutyTons !== undefined) out.duty_tons = spec.dutyTons;
  if (spec.hotGpm !== undefined) out.hot_gpm = spec.hotGpm;
  if (spec.coldGpm !== undefined) out.cold_gpm = spec.coldGpm;
  if (spec.cleanUBtuhSfF !== undefined) out.clean_u_btuh_sf_f = spec.cleanUBtuhSfF;
  if (spec.hotFoulingRf !== undefined) out.hot_fouling_rf = spec.hotFoulingRf;
  if (spec.coldFoulingRf !== undefined) out.cold_fouling_rf = spec.coldFoulingRf;
  if (spec.surfaceMarginPct !== undefined) out.surface_margin_pct = spec.surfaceMarginPct;
  if (spec.effectiveAreaPerPlateSf !== undefined) out.effective_area_per_plate_sf = spec.effectiveAreaPerPlateSf;
  if (spec.providedSurfaceAreaSf !== undefined) out.provided_surface_area_sf = spec.providedSurfaceAreaSf;
  if (spec.hotNozzleIn !== undefined) out.hot_nozzle_in = spec.hotNozzleIn;
  if (spec.coldNozzleIn !== undefined) out.cold_nozzle_in = spec.coldNozzleIn;
  if (spec.maxHeadLossFt !== undefined) out.max_head_loss_ft = spec.maxHeadLossFt;
  if (spec.maxNozzleVelocityFps !== undefined) out.max_nozzle_velocity_fps = spec.maxNozzleVelocityFps;
  if (spec.maxApproachF !== undefined) out.max_approach_f = spec.maxApproachF;
  if (spec.mark !== undefined) out.mark = spec.mark;
  if (spec.basis !== undefined) out.basis = spec.basis;
  return out;
}

function validateBlockWireInputs(wire: Record<string, string | number>, helper: string): void {
  if (wire.application !== undefined && (typeof wire.application !== "string" || !VALID_APPLICATIONS.has(wire.application))) {
    throw new ScriptRunError(
      `${helper}: application must be waterside_economizer, hydronic_isolation, district_energy, domestic_hot_water, or custom.`,
    );
  }
  const hotFluid = typeof wire.hot_fluid === "string" ? wire.hot_fluid : "water";
  const coldFluid = typeof wire.cold_fluid === "string" ? wire.cold_fluid : "water";
  if (!VALID_FLUIDS.has(hotFluid)) {
    throw new ScriptRunError(`${helper}: hotFluid must be "water", "ethylene_glycol", or "propylene_glycol".`);
  }
  if (!VALID_FLUIDS.has(coldFluid)) {
    throw new ScriptRunError(`${helper}: coldFluid must be "water", "ethylene_glycol", or "propylene_glycol".`);
  }
  if (wire.duty_mbh !== undefined && wire.duty_tons !== undefined) {
    throw new ScriptRunError(`${helper}: provide either dutyMbh or dutyTons, not both.`);
  }
  const tHin = Number(wire.hot_entering_temp_f);
  const tCin = Number(wire.cold_entering_temp_f);
  if (!Number.isFinite(tHin) || !Number.isFinite(tCin) || tHin <= tCin) {
    throw new ScriptRunError(`${helper}: Second-Law violation — hotEnteringTemp must be strictly greater than coldEnteringTemp.`);
  }
  if (wire.hot_leaving_temp_f !== undefined) {
    const tHout = Number(wire.hot_leaving_temp_f);
    if (!Number.isFinite(tHout) || tHout >= tHin || tHout <= tCin) {
      throw new ScriptRunError(`${helper}: Second-Law violation — hotLeavingTemp must lie strictly between coldEnteringTemp and hotEnteringTemp.`);
    }
  }
  if (wire.cold_leaving_temp_f !== undefined) {
    const tCout = Number(wire.cold_leaving_temp_f);
    if (!Number.isFinite(tCout) || tCout <= tCin || tCout >= tHin) {
      throw new ScriptRunError(`${helper}: Second-Law violation — coldLeavingTemp must lie strictly between coldEnteringTemp and hotEnteringTemp.`);
    }
  }
}

/**
 * `mechanical.plateHeatExchanger`: runs `mech.plate_heat_exchanger` (AHRI 400 /
 * ASHRAE Ch. 44 counterflow plate-and-frame liquid-to-liquid
 * heat exchanger thermal sizing, LMTD, epsilon-NTU, glycol derating, fouling,
 * plate count, port nozzle velocity, and hydraulic head loss). Read-only.
 */
export function plateHeatExchanger(ctx: ScriptContext, spec: PlateHeatExchangerSpec): RunResult {
  const helper = "mechanical.plateHeatExchanger";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const inputs = normalizeWireInputs(spec, helper);
  return ctx.calc({
    calc: PLATE_HEAT_EXCHANGER_CALC_ID,
    inputs,
  });
}

/**
 * `mechanical.plateHeatExchangerBlock`: builds a live calculation sheet block
 * payload (`{ template: "mech.plate_heat_exchanger", options }`) for
 * `documents.placeCalcBlock`.
 */
export function plateHeatExchangerBlock(spec: PlateHeatExchangerBlockSpec): PlateHeatExchangerBlock {
  const helper = "mechanical.plateHeatExchangerBlock";
  assertKnownOptions(spec, SPEC_OPTIONS, helper);
  const options = normalizeWireInputs(spec, helper);
  validateBlockWireInputs(options, helper);
  return { template: PLATE_HEAT_EXCHANGER_CALC_ID, options };
}
