/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * ASHRAE Handbook—Fundamentals (Chapter 1) psychrometrics calc plugins:
 * - `mech.psychrometric_state`
 * - `mech.psychrometric_mix`
 * - `mech.psychrometric_coil`
 * - `mech.psychrometric_erv`
 */

import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { convert } from "@permitzip/bim-units";
import { z } from "zod";
import {
  coilProcess,
  enthalpyBtuPerLbFromSI,
  ervProcess,
  mixAir,
  psychrometricState,
  type MixAirStream,
  type PsychrometricPressureSpec,
  type PsychrometricState,
  type PsychrometricStateInput,
} from "./engine";
import { PSYCHROMETRIC_STATE_REFERENCES } from "./references";

const ASHRAE_PSYCH_CITE: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 1 (Psychrometrics)",
  "Hyland–Wexler saturation vapor pressure (Eqs. 5–6), ideal-gas moist-air properties (Eqs. 22, 24, 28, 32, 35, 37)",
);
const ISA_PRESSURE_CITE: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 1 (Psychrometrics)",
  "Standard atmosphere barometric pressure at elevation (Eq. 3)",
);
const ADIABATIC_MIX_CITE: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 1 (Psychrometrics)",
  "Adiabatic mixing conserving dry-air mass, enthalpy, and moisture",
);
const COIL_PROCESS_CITE: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 1 (Psychrometrics)",
  "Sensible and latent heat transfer with density-corrected air factors",
);
const ERV_CITE: Citation = methodCite(
  "ASHRAE Standard 84 / Fundamentals Ch. 1",
  "Balanced-flow air-to-air energy recovery effectiveness",
);

const pressureFields = {
  barometric_pressure_pa: z.number().positive().max(200_000).optional().describe("Barometric pressure, Pa (default sea level 101,325 Pa)."),
  elevation_m: z.number().min(-500).max(9000).optional().describe("Site elevation above sea level, m."),
  altitude_ft: z.number().min(-1640).max(29_500).optional().describe("Site altitude above sea level, ft."),
};

const airStateFields = {
  dry_bulb_c: z.number().min(-100).max(200).optional().describe("Dry-bulb temperature, °C (give dry_bulb_c or dry_bulb_f)."),
  dry_bulb_f: z.number().min(-148).max(392).optional().describe("Dry-bulb temperature, °F (give dry_bulb_f or dry_bulb_c)."),
  relative_humidity: z.number().min(0).max(100).optional().describe("Relative humidity, % (0–100)."),
  wet_bulb_c: z.number().min(-100).max(200).optional().describe("Wet-bulb temperature, °C."),
  wet_bulb_f: z.number().min(-148).max(392).optional().describe("Wet-bulb temperature, °F."),
  dew_point_c: z.number().min(-100).max(200).optional().describe("Dew-point temperature, °C."),
  dew_point_f: z.number().min(-148).max(392).optional().describe("Dew-point temperature, °F."),
  humidity_ratio_kg_per_kg: z.number().min(0).max(10).optional().describe("Humidity ratio, kg_w/kg_da."),
  enthalpy_kj_per_kg: z.number().min(-150).max(10_000).optional().describe("Specific enthalpy (SI 0 °C datum), kJ/kg_da."),
};

const airflowFields = {
  cfm: z.number().positive().max(1_000_000).optional().describe("Volumetric airflow, cfm."),
  m3_per_s: z.number().positive().max(500).optional().describe("Volumetric airflow, m³/s."),
  l_per_s: z.number().positive().max(500_000).optional().describe("Volumetric airflow, L/s."),
};

interface RawAirState {
  readonly dry_bulb_c?: number | undefined;
  readonly dry_bulb_f?: number | undefined;
  readonly relative_humidity?: number | undefined;
  readonly wet_bulb_c?: number | undefined;
  readonly wet_bulb_f?: number | undefined;
  readonly dew_point_c?: number | undefined;
  readonly dew_point_f?: number | undefined;
  readonly humidity_ratio_kg_per_kg?: number | undefined;
  readonly enthalpy_kj_per_kg?: number | undefined;
}

interface RawPressure {
  readonly barometric_pressure_pa?: number | undefined;
  readonly elevation_m?: number | undefined;
  readonly altitude_ft?: number | undefined;
}

interface RawAirflow {
  readonly cfm?: number | undefined;
  readonly m3_per_s?: number | undefined;
  readonly l_per_s?: number | undefined;
}

function countDefined(values: readonly unknown[]): number {
  let n = 0;
  for (const v of values) if (v !== undefined) n++;
  return n;
}

function validateAirState(v: RawAirState, ctx: z.RefinementCtx): void {
  const dbCount = countDefined([v.dry_bulb_c, v.dry_bulb_f]);
  if (dbCount !== 1) {
    ctx.addIssue({ code: "custom", message: "Give exactly one of dry_bulb_c or dry_bulb_f." });
    return;
  }
  const moistureCount = countDefined([
    v.relative_humidity,
    v.wet_bulb_c,
    v.wet_bulb_f,
    v.dew_point_c,
    v.dew_point_f,
    v.humidity_ratio_kg_per_kg,
    v.enthalpy_kj_per_kg,
  ]);
  if (moistureCount !== 1) {
    ctx.addIssue({
      code: "custom",
      message:
        "Give exactly one moisture property: relative_humidity (%), wet_bulb_c/f, dew_point_c/f, humidity_ratio_kg_per_kg, or enthalpy_kj_per_kg.",
    });
    return;
  }
  const dbC = v.dry_bulb_c !== undefined ? v.dry_bulb_c : convert(v.dry_bulb_f ?? 0, "degF", "degC");
  if (v.wet_bulb_c !== undefined && v.wet_bulb_c > dbC + 1e-6) {
    ctx.addIssue({ code: "custom", message: "wet_bulb_c cannot exceed dry-bulb temperature." });
  }
  if (v.wet_bulb_f !== undefined && convert(v.wet_bulb_f, "degF", "degC") > dbC + 1e-6) {
    ctx.addIssue({ code: "custom", message: "wet_bulb_f cannot exceed dry-bulb temperature." });
  }
  if (v.dew_point_c !== undefined && v.dew_point_c > dbC + 1e-6) {
    ctx.addIssue({ code: "custom", message: "dew_point_c cannot exceed dry-bulb temperature." });
  }
  if (v.dew_point_f !== undefined && convert(v.dew_point_f, "degF", "degC") > dbC + 1e-6) {
    ctx.addIssue({ code: "custom", message: "dew_point_f cannot exceed dry-bulb temperature." });
  }
}

function validatePressure(v: RawPressure, ctx: z.RefinementCtx): void {
  if (countDefined([v.barometric_pressure_pa, v.elevation_m, v.altitude_ft]) > 1) {
    ctx.addIssue({ code: "custom", message: "Give at most one of barometric_pressure_pa, elevation_m, or altitude_ft." });
  }
}

function validateAirflow(v: RawAirflow, ctx: z.RefinementCtx): void {
  if (countDefined([v.cfm, v.m3_per_s, v.l_per_s]) !== 1) {
    ctx.addIssue({ code: "custom", message: "Give exactly one airflow: cfm, m3_per_s, or l_per_s." });
  }
}

function toPressureSpec(v: RawPressure): PsychrometricPressureSpec {
  if (v.barometric_pressure_pa !== undefined) return { barometricPressurePa: v.barometric_pressure_pa };
  if (v.elevation_m !== undefined) return { elevationM: v.elevation_m };
  if (v.altitude_ft !== undefined) return { elevationM: convert(v.altitude_ft, "ft", "m") };
  return {};
}

function resolveAirflowM3PerS(v: RawAirflow): number {
  if (v.m3_per_s !== undefined) return v.m3_per_s;
  if (v.l_per_s !== undefined) return convert(v.l_per_s, "L/s", "m3/s");
  return convert(v.cfm ?? 0, "cfm", "m3/s");
}

function resolveState(v: RawAirState, pressure: PsychrometricPressureSpec): PsychrometricState {
  const dryBulbC = v.dry_bulb_c !== undefined ? v.dry_bulb_c : convert(v.dry_bulb_f ?? 0, "degF", "degC");
  let input: PsychrometricStateInput;
  if (v.relative_humidity !== undefined) {
    input = { ...pressure, dryBulbC, relativeHumidity: v.relative_humidity / 100 };
  } else if (v.wet_bulb_c !== undefined) {
    input = { ...pressure, dryBulbC, wetBulbC: v.wet_bulb_c };
  } else if (v.wet_bulb_f !== undefined) {
    input = { ...pressure, dryBulbC, wetBulbC: convert(v.wet_bulb_f, "degF", "degC") };
  } else if (v.dew_point_c !== undefined) {
    input = { ...pressure, dryBulbC, dewPointC: v.dew_point_c };
  } else if (v.dew_point_f !== undefined) {
    input = { ...pressure, dryBulbC, dewPointC: convert(v.dew_point_f, "degF", "degC") };
  } else if (v.humidity_ratio_kg_per_kg !== undefined) {
    input = { ...pressure, dryBulbC, humidityRatioKgPerKg: v.humidity_ratio_kg_per_kg };
  } else {
    input = { ...pressure, dryBulbC, enthalpyKJPerKg: v.enthalpy_kj_per_kg ?? 0 };
  }
  return psychrometricState(input);
}

const airStateSchema = z.object(airStateFields).strict().superRefine(validateAirState);

const psychrometricStateInput = z
  .object({
    ...airStateFields,
    ...pressureFields,
  })
  .strict()
  .superRefine((v, ctx) => {
    validateAirState(v, ctx);
    validatePressure(v, ctx);
  });

export const psychrometricStateCalc = defineCalc({
  id: "mech.psychrometric_state",
  version: "1.0.0",
  domain: "mechanical",
  title: "Moist-air psychrometric state",
  summary:
    "Full ASHRAE Handbook—Fundamentals Ch. 1 moist-air properties from dry-bulb temperature and any one moisture property (RH %, wet-bulb, dew-point, humidity ratio, or enthalpy), in SI or IP units, at sea level or altitude.",
  codeFamily: null,
  needsModel: false,
  input: psychrometricStateInput,
  example: { dry_bulb_c: 20, relative_humidity: 50 },
  references: PSYCHROMETRIC_STATE_REFERENCES,
  run: (args) => {
    const pressure = toPressureSpec(args);
    const state = resolveState(args, pressure);
    const cites: readonly Citation[] =
      args.elevation_m !== undefined || args.altitude_ft !== undefined
        ? [ASHRAE_PSYCH_CITE, ISA_PRESSURE_CITE]
        : [ASHRAE_PSYCH_CITE];

    const dbF = convert(state.dryBulbC, "degC", "degF");
    const wbF = convert(state.wetBulbC, "degC", "degF");
    const dpF = convert(state.dewPointC, "degC", "degF");
    const wGPerKg = convert(state.humidityRatioKgPerKg, "kg/kg", "g/kg");
    const wGrPerLb = convert(state.humidityRatioKgPerKg, "kg/kg", "gr/lb");
    const hBtuPerLb = enthalpyBtuPerLbFromSI(state.dryBulbC, state.humidityRatioKgPerKg);
    const vFt3PerLb = convert(state.specificVolumeM3PerKg, "m3/kg", "ft3/lb");
    const rhoMoistLbFt3 = convert(state.moistAirDensityKgPerM3, "kg/m3", "lb/ft3");

    const values: CalcValue[] = [
      { key: "dry_bulb_c", label: "Dry-bulb temperature", value: round(state.dryBulbC, 2), unit: "degC", cite: cites },
      { key: "dry_bulb_f", label: "Dry-bulb temperature (IP)", value: round(dbF, 2), unit: "degF", cite: cites },
      { key: "wet_bulb_c", label: "Wet-bulb temperature", value: round(state.wetBulbC, 2), unit: "degC", cite: cites },
      { key: "wet_bulb_f", label: "Wet-bulb temperature (IP)", value: round(wbF, 2), unit: "degF", cite: cites },
      { key: "dew_point_c", label: "Dew-point temperature", value: round(state.dewPointC, 2), unit: "degC", cite: cites },
      { key: "dew_point_f", label: "Dew-point temperature (IP)", value: round(dpF, 2), unit: "degF", cite: cites },
      { key: "relative_humidity_pct", label: "Relative humidity", value: round(state.relativeHumidity * 100, 2), unit: "%", cite: cites },
      { key: "humidity_ratio_kg_per_kg", label: "Humidity ratio", value: round(state.humidityRatioKgPerKg, 6), unit: "kg/kg", cite: cites },
      { key: "humidity_ratio_g_per_kg", label: "Humidity ratio (g/kg)", value: round(wGPerKg, 3), unit: "g/kg", cite: cites },
      { key: "humidity_ratio_gr_per_lb", label: "Humidity ratio (IP)", value: round(wGrPerLb, 2), unit: "gr/lb", cite: cites },
      { key: "enthalpy_kj_per_kg", label: "Specific enthalpy (SI)", value: round(state.enthalpyKJPerKg, 3), unit: "kJ/kg", cite: cites },
      { key: "enthalpy_btu_per_lb", label: "Specific enthalpy (IP, 0 °F datum)", value: round(hBtuPerLb, 3), unit: "Btu/lb", cite: cites },
      { key: "specific_volume_m3_per_kg", label: "Specific volume", value: round(state.specificVolumeM3PerKg, 4), unit: "m3/kg", cite: cites },
      { key: "specific_volume_ft3_per_lb", label: "Specific volume (IP)", value: round(vFt3PerLb, 3), unit: "ft3/lb", cite: cites },
      { key: "dry_air_density_kg_per_m3", label: "Dry-air density", value: round(state.dryAirDensityKgPerM3, 4), unit: "kg/m3", cite: cites },
      { key: "moist_air_density_kg_per_m3", label: "Moist-air density", value: round(state.moistAirDensityKgPerM3, 4), unit: "kg/m3", cite: cites },
      { key: "moist_air_density_lb_per_ft3", label: "Moist-air density (IP)", value: round(rhoMoistLbFt3, 5), unit: "lb/ft3", cite: cites },
      { key: "vapor_pressure_pa", label: "Water vapor pressure", value: round(state.vaporPressurePa, 1), unit: "Pa", cite: cites },
      { key: "saturation_pressure_pa", label: "Saturation vapor pressure", value: round(state.saturationPressurePa, 1), unit: "Pa", cite: cites },
      { key: "barometric_pressure_pa", label: "Barometric pressure", value: round(state.barometricPressurePa, 1), unit: "Pa", cite: cites },
      { key: "degree_of_saturation", label: "Degree of saturation", value: round(state.degreeOfSaturation, 4), unit: "1", cite: cites },
      { key: "saturated", label: "Saturated", value: state.saturated, unit: null, cite: cites },
    ];

    const issues: CalcIssue[] = [];
    if (args.humidity_ratio_kg_per_kg !== undefined && args.humidity_ratio_kg_per_kg > state.humidityRatioKgPerKg + 1e-6) {
      issues.push({
        severity: "warning",
        message: `Input humidity ratio (${args.humidity_ratio_kg_per_kg} kg/kg) exceeded saturation at ${round(state.dryBulbC, 2)} °C and was clamped to ${round(state.humidityRatioKgPerKg, 6)} kg/kg.`,
        cite: cites,
      });
    }

    const steps: CalcStep[] = [
      {
        label: "Moist-air state",
        detail: `${round(state.dryBulbC, 2)} °C DB (${round(dbF, 1)} °F), ${round(state.wetBulbC, 2)} °C WB, ${round(state.dewPointC, 2)} °C DP, ${round(state.relativeHumidity * 100, 1)}% RH, W = ${round(wGPerKg, 2)} g/kg (${round(wGrPerLb, 1)} gr/lb), h = ${round(state.enthalpyKJPerKg, 2)} kJ/kg at ${round(state.barometricPressurePa / 1000, 2)} kPa.`,
        cite: cites,
      },
    ];

    return { values, steps, issues, detail: state };
  },
});

const mixStreamSchema = z
  .object({
    label: z.string().min(1).max(80).optional().describe("Optional stream label (e.g. 'OA', 'RA')."),
    ...airStateFields,
    ...airflowFields,
    dry_air_mass_flow_kg_per_s: z.number().positive().max(1000).optional().describe("Dry-air mass flow rate, kg_da/s."),
  })
  .strict()
  .superRefine((v, ctx) => {
    validateAirState(v, ctx);
    if (countDefined([v.cfm, v.m3_per_s, v.l_per_s, v.dry_air_mass_flow_kg_per_s]) !== 1) {
      ctx.addIssue({
        code: "custom",
        message: "Each stream must give exactly one flow: cfm, m3_per_s, l_per_s, or dry_air_mass_flow_kg_per_s.",
      });
    }
  });

const psychrometricMixInput = z
  .object({
    streams: z.array(mixStreamSchema).min(2).max(20).describe("Two or more moist-air streams to mix adiabatically."),
    ...pressureFields,
  })
  .strict()
  .superRefine(validatePressure);

export const psychrometricMixCalc = defineCalc({
  id: "mech.psychrometric_mix",
  version: "1.0.0",
  domain: "mechanical",
  title: "Adiabatic mixing of moist-air streams",
  summary:
    "Mixes two or more moist-air streams conserving dry-air mass, enthalpy, and humidity ratio. Reports mixed-air properties and any condensation when the mixture crosses saturation.",
  codeFamily: null,
  needsModel: false,
  input: psychrometricMixInput,
  example: {
    streams: [
      { label: "OA", dry_bulb_f: 95, wet_bulb_f: 75, cfm: 1000 },
      { label: "RA", dry_bulb_f: 75, relative_humidity: 50, cfm: 3000 },
    ],
  },
  run: (args) => {
    const pressure = toPressureSpec(args);
    const cites: readonly Citation[] = [ADIABATIC_MIX_CITE, ASHRAE_PSYCH_CITE];
    const resolvedStreams: MixAirStream[] = args.streams.map((s) => {
      const state = resolveState(s, pressure);
      if (s.dry_air_mass_flow_kg_per_s !== undefined) {
        return { state, dryAirMassFlowKgPerS: s.dry_air_mass_flow_kg_per_s };
      }
      return { state, airflowM3PerS: resolveAirflowM3PerS(s) };
    });

    const mixed = mixAir(resolvedStreams);
    const st = mixed.state;
    const dbF = convert(st.dryBulbC, "degC", "degF");
    const wbF = convert(st.wetBulbC, "degC", "degF");
    const dpF = convert(st.dewPointC, "degC", "degF");
    const wGrPerLb = convert(st.humidityRatioKgPerKg, "kg/kg", "gr/lb");
    const hBtuPerLb = enthalpyBtuPerLbFromSI(st.dryBulbC, st.humidityRatioKgPerKg);
    const mixedCfm = convert(mixed.airflowM3PerS, "m3/s", "cfm");
    const condensateLbPerH = convert(mixed.condensateKgPerS, "kg/s", "lb/h");

    const values: CalcValue[] = [
      { key: "dry_bulb_c", label: "Mixed dry-bulb temperature", value: round(st.dryBulbC, 2), unit: "degC", cite: cites },
      { key: "dry_bulb_f", label: "Mixed dry-bulb temperature (IP)", value: round(dbF, 2), unit: "degF", cite: cites },
      { key: "wet_bulb_c", label: "Mixed wet-bulb temperature", value: round(st.wetBulbC, 2), unit: "degC", cite: cites },
      { key: "wet_bulb_f", label: "Mixed wet-bulb temperature (IP)", value: round(wbF, 2), unit: "degF", cite: cites },
      { key: "dew_point_c", label: "Mixed dew-point temperature", value: round(st.dewPointC, 2), unit: "degC", cite: cites },
      { key: "dew_point_f", label: "Mixed dew-point temperature (IP)", value: round(dpF, 2), unit: "degF", cite: cites },
      { key: "relative_humidity_pct", label: "Mixed relative humidity", value: round(st.relativeHumidity * 100, 2), unit: "%", cite: cites },
      { key: "humidity_ratio_kg_per_kg", label: "Mixed humidity ratio", value: round(st.humidityRatioKgPerKg, 6), unit: "kg/kg", cite: cites },
      { key: "humidity_ratio_gr_per_lb", label: "Mixed humidity ratio (IP)", value: round(wGrPerLb, 2), unit: "gr/lb", cite: cites },
      { key: "enthalpy_kj_per_kg", label: "Mixed specific enthalpy", value: round(st.enthalpyKJPerKg, 3), unit: "kJ/kg", cite: cites },
      { key: "enthalpy_btu_per_lb", label: "Mixed specific enthalpy (IP)", value: round(hBtuPerLb, 3), unit: "Btu/lb", cite: cites },
      { key: "airflow_m3_per_s", label: "Mixed airflow", value: round(mixed.airflowM3PerS, 4), unit: "m3/s", cite: cites },
      { key: "airflow_cfm", label: "Mixed airflow (IP)", value: round(mixedCfm, 1), unit: "cfm", cite: cites },
      { key: "dry_air_mass_flow_kg_per_s", label: "Total dry-air mass flow", value: round(mixed.dryAirMassFlowKgPerS, 4), unit: "kg/s", cite: cites },
      { key: "condensate_kg_per_s", label: "Condensate rate", value: round(mixed.condensateKgPerS, 6), unit: "kg/s", cite: cites },
      { key: "condensate_lb_per_h", label: "Condensate rate (IP)", value: round(condensateLbPerH, 3), unit: "lb/h", cite: cites },
    ];

    const steps: CalcStep[] = [
      ...resolvedStreams.map((rs, idx): CalcStep => {
        const label = args.streams[idx]?.label ?? `Stream ${idx + 1}`;
        const mDot = rs.dryAirMassFlowKgPerS ?? (rs.airflowM3PerS ?? 0) / rs.state.specificVolumeM3PerKg;
        return {
          label,
          detail: `${round(mDot, 4)} kg_da/s at ${round(rs.state.dryBulbC, 2)} °C DB, ${round(rs.state.relativeHumidity * 100, 1)}% RH, h = ${round(rs.state.enthalpyKJPerKg, 2)} kJ/kg`,
          cite: [ASHRAE_PSYCH_CITE],
        };
      }),
      {
        label: "Mixed air",
        detail: `${round(mixed.dryAirMassFlowKgPerS, 4)} kg_da/s (${round(mixedCfm, 0)} cfm) at ${round(st.dryBulbC, 2)} °C DB (${round(dbF, 1)} °F), ${round(st.relativeHumidity * 100, 1)}% RH, h = ${round(st.enthalpyKJPerKg, 2)} kJ/kg${mixed.condensed ? ` (fog/condensation: ${round(condensateLbPerH, 2)} lb/h)` : ""}`,
        cite: cites,
      },
    ];

    const issues: CalcIssue[] = mixed.condensed
      ? [
          {
            severity: "warning",
            message: `Mixed airstream reached saturation and condensed ${round(mixed.condensateKgPerS * 1000, 3)} g/s (${round(condensateLbPerH, 2)} lb/h) of water.`,
            cite: cites,
          },
        ]
      : [];

    return { values, steps, issues, detail: { streams: resolvedStreams, mixed } };
  },
});

const psychrometricCoilInput = z
  .object({
    entering: airStateSchema.describe("Entering moist-air state."),
    leaving: airStateSchema.describe("Leaving moist-air state."),
    ...airflowFields,
    ...pressureFields,
  })
  .strict()
  .superRefine((v, ctx) => {
    validateAirflow(v, ctx);
    validatePressure(v, ctx);
  });

export const psychrometricCoilCalc = defineCalc({
  id: "mech.psychrometric_coil",
  version: "1.0.0",
  domain: "mechanical",
  title: "Heating or cooling coil psychrometric load",
  summary:
    "Computes total, sensible, and latent thermal capacity (W and Btu/h), sensible heat ratio (SHR), condensate rate, and density-corrected IP factors between entering and leaving air states.",
  codeFamily: null,
  needsModel: false,
  input: psychrometricCoilInput,
  example: {
    entering: { dry_bulb_f: 80, wet_bulb_f: 67 },
    leaving: { dry_bulb_f: 55, relative_humidity: 95 },
    cfm: 4000,
  },
  run: (args) => {
    const pressure = toPressureSpec(args);
    const entering = resolveState(args.entering, pressure);
    const leaving = resolveState(args.leaving, pressure);
    const airflowM3PerS = resolveAirflowM3PerS(args);
    const coil = coilProcess(entering, leaving, airflowM3PerS);
    const cites: readonly Citation[] = [COIL_PROCESS_CITE, ASHRAE_PSYCH_CITE];

    const totalBtuh = convert(coil.totalWatts, "W", "Btu/h");
    const sensibleBtuh = convert(coil.sensibleWatts, "W", "Btu/h");
    const latentBtuh = convert(coil.latentWatts, "W", "Btu/h");
    const totalTons = convert(Math.abs(coil.totalWatts), "W", "ton_r");
    const condensateLbPerH = convert(coil.condensateKgPerS, "kg/s", "lb/h");

    const values: CalcValue[] = [
      { key: "total_w", label: "Total load", value: round(coil.totalWatts, 1), unit: "W", cite: cites },
      { key: "total_btu_per_h", label: "Total load (IP)", value: round(totalBtuh, 1), unit: "Btu/h", cite: cites },
      { key: "total_tons", label: "Total load magnitude (tons)", value: round(totalTons, 3), unit: "ton_r", cite: cites },
      { key: "sensible_w", label: "Sensible load", value: round(coil.sensibleWatts, 1), unit: "W", cite: cites },
      { key: "sensible_btu_per_h", label: "Sensible load (IP)", value: round(sensibleBtuh, 1), unit: "Btu/h", cite: cites },
      { key: "latent_w", label: "Latent load", value: round(coil.latentWatts, 1), unit: "W", cite: cites },
      { key: "latent_btu_per_h", label: "Latent load (IP)", value: round(latentBtuh, 1), unit: "Btu/h", cite: cites },
      { key: "sensible_heat_ratio", label: "Sensible heat ratio (SHR)", value: round(coil.sensibleHeatRatio, 4), unit: "1", cite: cites },
      { key: "condensate_kg_per_s", label: "Condensate rate", value: round(coil.condensateKgPerS, 6), unit: "kg/s", cite: cites },
      { key: "condensate_lb_per_h", label: "Condensate rate (IP)", value: round(condensateLbPerH, 2), unit: "lb/h", cite: cites },
      { key: "dry_air_mass_flow_kg_per_s", label: "Dry-air mass flow", value: round(coil.dryAirMassFlowKgPerS, 4), unit: "kg/s", cite: cites },
      { key: "sensible_factor_ip", label: "Density-corrected sensible factor", value: round(coil.sensibleFactorIp, 4), unit: null, cite: cites },
      { key: "total_factor_ip", label: "Density-corrected total factor", value: round(coil.totalFactorIp, 4), unit: null, cite: cites },
    ];

    const steps: CalcStep[] = [
      {
        label: "Coil process",
        detail: `${round(entering.dryBulbC, 2)} °C → ${round(leaving.dryBulbC, 2)} °C at ${round(coil.dryAirMassFlowKgPerS, 4)} kg_da/s: total ${round(coil.totalWatts / 1000, 2)} kW (${round(totalBtuh / 1000, 2)} MBH), sensible ${round(coil.sensibleWatts / 1000, 2)} kW, latent ${round(coil.latentWatts / 1000, 2)} kW, SHR = ${round(coil.sensibleHeatRatio, 3)}.`,
        cite: cites,
      },
    ];

    const issues: CalcIssue[] = [];
    return { values, steps, issues, detail: coil };
  },
});

const psychrometricErvInput = z
  .object({
    outdoor: airStateSchema.describe("Entering outdoor-air state."),
    exhaust: airStateSchema.describe("Entering exhaust/return-air state."),
    ...airflowFields,
    sensible_effectiveness: z.number().min(0).max(1).describe("Sensible effectiveness (0–1)."),
    latent_effectiveness: z.number().min(0).max(1).default(0).describe("Latent effectiveness (0–1, default 0 for sensible-only HRV)."),
    ...pressureFields,
  })
  .strict()
  .superRefine((v, ctx) => {
    validateAirflow(v, ctx);
    validatePressure(v, ctx);
  });

export const psychrometricErvCalc = defineCalc({
  id: "mech.psychrometric_erv",
  version: "1.0.0",
  domain: "mechanical",
  title: "Energy recovery ventilator (ERV / HRV) psychrometric process",
  summary:
    "Computes supply-air and exhaust-air leaving states and sensible, latent, and total recovered energy (W and Btu/h) for a balanced-flow ERV or HRV given sensible and latent effectiveness.",
  codeFamily: null,
  needsModel: false,
  input: psychrometricErvInput,
  example: {
    outdoor: { dry_bulb_c: -33, relative_humidity: 80 },
    exhaust: { dry_bulb_c: 21, relative_humidity: 40 },
    l_per_s: 60,
    sensible_effectiveness: 0.85,
    latent_effectiveness: 0,
  },
  run: (args) => {
    const pressure = toPressureSpec(args);
    const outdoor = resolveState(args.outdoor, pressure);
    const exhaust = resolveState(args.exhaust, pressure);
    const airflowM3PerS = resolveAirflowM3PerS(args);
    const erv = ervProcess(outdoor, exhaust, {
      airflowM3PerS,
      sensibleEffectiveness: args.sensible_effectiveness,
      latentEffectiveness: args.latent_effectiveness,
    });
    const cites: readonly Citation[] = [ERV_CITE, ASHRAE_PSYCH_CITE];

    const supDbF = convert(erv.supplyLeaving.dryBulbC, "degC", "degF");
    const exhDbF = convert(erv.exhaustLeaving.dryBulbC, "degC", "degF");
    const sensBtuh = convert(erv.sensibleRecoveredWatts, "W", "Btu/h");
    const latBtuh = convert(erv.latentRecoveredWatts, "W", "Btu/h");
    const totBtuh = convert(erv.totalRecoveredWatts, "W", "Btu/h");

    const values: CalcValue[] = [
      { key: "supply_leaving_dry_bulb_c", label: "Supply leaving dry-bulb", value: round(erv.supplyLeaving.dryBulbC, 2), unit: "degC", cite: cites },
      { key: "supply_leaving_dry_bulb_f", label: "Supply leaving dry-bulb (IP)", value: round(supDbF, 2), unit: "degF", cite: cites },
      { key: "supply_leaving_rh_pct", label: "Supply leaving RH", value: round(erv.supplyLeaving.relativeHumidity * 100, 2), unit: "%", cite: cites },
      { key: "supply_leaving_humidity_ratio_kg_per_kg", label: "Supply leaving humidity ratio", value: round(erv.supplyLeaving.humidityRatioKgPerKg, 6), unit: "kg/kg", cite: cites },
      { key: "exhaust_leaving_dry_bulb_c", label: "Exhaust leaving dry-bulb", value: round(erv.exhaustLeaving.dryBulbC, 2), unit: "degC", cite: cites },
      { key: "exhaust_leaving_dry_bulb_f", label: "Exhaust leaving dry-bulb (IP)", value: round(exhDbF, 2), unit: "degF", cite: cites },
      { key: "exhaust_leaving_rh_pct", label: "Exhaust leaving RH", value: round(erv.exhaustLeaving.relativeHumidity * 100, 2), unit: "%", cite: cites },
      { key: "sensible_recovered_w", label: "Sensible recovered", value: round(erv.sensibleRecoveredWatts, 1), unit: "W", cite: cites },
      { key: "sensible_recovered_btu_per_h", label: "Sensible recovered (IP)", value: round(sensBtuh, 1), unit: "Btu/h", cite: cites },
      { key: "latent_recovered_w", label: "Latent recovered", value: round(erv.latentRecoveredWatts, 1), unit: "W", cite: cites },
      { key: "latent_recovered_btu_per_h", label: "Latent recovered (IP)", value: round(latBtuh, 1), unit: "Btu/h", cite: cites },
      { key: "total_recovered_w", label: "Total recovered", value: round(erv.totalRecoveredWatts, 1), unit: "W", cite: cites },
      { key: "total_recovered_btu_per_h", label: "Total recovered (IP)", value: round(totBtuh, 1), unit: "Btu/h", cite: cites },
      { key: "frost_risk", label: "Exhaust core frost risk", value: erv.frostRisk, unit: null, cite: cites },
    ];

    const steps: CalcStep[] = [
      {
        label: "Energy recovery",
        detail: `OA ${round(outdoor.dryBulbC, 1)} °C → supply ${round(erv.supplyLeaving.dryBulbC, 1)} °C; EA ${round(exhaust.dryBulbC, 1)} °C → exhaust ${round(erv.exhaustLeaving.dryBulbC, 1)} °C (εs = ${args.sensible_effectiveness}, εl = ${args.latent_effectiveness}): recovered ${round(erv.totalRecoveredWatts, 0)} W (${round(totBtuh, 0)} Btu/h).`,
        cite: cites,
      },
    ];

    const issues: CalcIssue[] = erv.frostRisk
      ? [
          {
            severity: "warning",
            message: `Exhaust air leaves saturated below freezing (${round(erv.exhaustLeaving.dryBulbC, 1)} °C); core frost control or preheat is required.`,
            cite: cites,
          },
        ]
      : [];

    return { values, steps, issues, detail: erv };
  },
});

export const PSYCHROMETRIC_CALCS = [
  psychrometricStateCalc,
  psychrometricMixCalc,
  psychrometricCoilCalc,
  psychrometricErvCalc,
] as const;
