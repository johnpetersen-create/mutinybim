import type { CalcReferenceCase } from "@permitzip/bim-calc";

/**
 * Hand-worked ASHRAE Handbook—Fundamentals Ch. 1 psychrometric state boundary
 * reference cases (0% RH dry-air limit and 100% RH saturation limit at sea level).
 */
export const PSYCHROMETRIC_STATE_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "mech.psychrometric_state",
    version: "1.0.0",
    label: "20 °C, 0 % RH dry-air boundary at 101,325 Pa",
    edge: true,
    inputs: { dry_bulb_c: 20, relative_humidity: 0, barometric_pressure_pa: 101325 },
    expect: {
      dry_bulb_c: { value: 20, unit: "degC", tol: 0.01 },
      relative_humidity_pct: { value: 0, unit: "%", tol: 0.01 },
      humidity_ratio_kg_per_kg: { value: 0, unit: "kg/kg", tol: 0.00001 },
      vapor_pressure_pa: { value: 0, unit: "Pa", tol: 0.1 },
      enthalpy_kj_per_kg: { value: 20.12, unit: "kJ/kg", tol: 0.05 },
      specific_volume_m3_per_kg: { value: 0.8305, unit: "m3/kg", tol: 0.001 },
      dry_air_density_kg_per_m3: { value: 1.2041, unit: "kg/m3", tol: 0.002 },
      saturated: { value: false },
    },
    source: {
      kind: "hand",
      steps: [
        "ASHRAE Handbook—Fundamentals Ch. 1 dry-air boundary (RH = 0%, p = 101.325 kPa, T = 293.15 K)",
        "Water vapor pressure pw = 0 Pa and humidity ratio W = 0 kg/kg",
        "Enthalpy (Eq. 32): h = 1.006 × t + W·(2501 + 1.86·t) = 1.006 × 20 = 20.120 kJ/kg",
        "Specific volume (Eq. 28): v = 0.287042 × 293.15 / 101.325 = 0.83046 m³/kg; density ρ = 1 / v = 1.2041 kg/m³",
      ],
    },
  },
  {
    calc: "mech.psychrometric_state",
    version: "1.0.0",
    label: "20 °C, 100 % RH saturation boundary at 101,325 Pa",
    edge: true,
    inputs: { dry_bulb_c: 20, relative_humidity: 100, barometric_pressure_pa: 101325 },
    expect: {
      dry_bulb_c: { value: 20, unit: "degC", tol: 0.01 },
      wet_bulb_c: { value: 20, unit: "degC", tol: 0.02 },
      dew_point_c: { value: 20, unit: "degC", tol: 0.02 },
      relative_humidity_pct: { value: 100, unit: "%", tol: 0.01 },
      saturation_pressure_pa: { value: 2339.2, unit: "Pa", tol: 1 },
      vapor_pressure_pa: { value: 2339.2, unit: "Pa", tol: 1 },
      humidity_ratio_kg_per_kg: { value: 0.014697, unit: "kg/kg", tol: 0.00005 },
      enthalpy_kj_per_kg: { value: 57.424, unit: "kJ/kg", tol: 0.1 },
      saturated: { value: true },
    },
    source: {
      kind: "hand",
      steps: [
        "ASHRAE Handbook—Fundamentals Ch. 1 saturation boundary at t = 20 °C, p = 101,325 Pa",
        "Hyland–Wexler saturation vapor pressure (Eq. 6): pws(20 °C) = 2,339.2 Pa; at 100% RH, pw = pws and twb = tdp = tdb = 20.0 °C",
        "Ideal-gas humidity ratio (Eq. 22): W = 0.621945 × 2,339.2 / (101,325 − 2,339.2) = 0.014697 kg/kg",
        "Enthalpy (Eq. 32): h = 1.006 × 20 + 0.014697 × (2501 + 1.86 × 20) = 20.12 + 37.304 = 57.424 kJ/kg",
      ],
    },
  },
];
