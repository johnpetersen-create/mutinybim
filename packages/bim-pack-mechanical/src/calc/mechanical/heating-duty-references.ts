import type { CalcReferenceCase } from "@permitzip/bim-calc";

/**
 * Hand-worked reference cases for `mech.space_heating_load` and
 * `mech.heat_pump_electrical` (steady sensible balance and COP electrical duty).
 */

export const SPACE_HEATING_LOAD_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "mech.space_heating_load",
    version: "1.0.0",
    label: "20 m² wall U=0.5, infil + OA with 80% ERV and 25% defrost bypass at ΔT = 30 K",
    inputs: {
      space: "Day room",
      basis: "Hand-worked steady sensible heat balance",
      indoor_c: 20,
      outdoor_c: -10,
      surfaces: [{ assembly: "Wall A", net_area_m2: 20, u_w_m2k: 0.5 }],
      air_capacity_j_m3k: 1200,
      infiltration_m3_s: 0.01,
      outdoor_air_m3_s: 0.05,
      erv_effectiveness: 0.8,
      defrost_bypass_fraction: 0.25,
    },
    expect: {
      envelope_w: { value: 300, unit: "W", tol: 0.01 },
      infiltration_w: { value: 360, unit: "W", tol: 0.01 },
      outdoor_air_w: { value: 1800, unit: "W", tol: 0.01 },
      recovered_w: { value: 1080, unit: "W", tol: 0.01 },
      ventilation_w: { value: 720, unit: "W", tol: 0.01 },
      heating_w: { value: 1380, unit: "W", tol: 0.01 },
    },
    source: {
      kind: "hand",
      steps: [
        "Temperature difference ΔT = 20 − (−10) = 30 K",
        "Envelope loss = 20 m² × 0.5 W/(m²·K) × 30 K = 300 W",
        "Infiltration loss = 0.01 m³/s × 1,200 J/(m³·K) × 30 K = 360 W",
        "Outdoor air before recovery = 0.05 × 1,200 × 30 = 1,800 W",
        "Effective ERV recovery = 0.80 × (1 − 0.25) = 0.60 -> recovered = 1,080 W, remaining ventilation = 720 W",
        "Total required sensible heating = 300 + 360 + 720 = 1,380 W",
      ],
    },
  },
  {
    calc: "mech.space_heating_load",
    version: "1.0.0",
    label: "Outdoor warmer than indoor (25 °C vs 20 °C, zero heating boundary)",
    edge: true,
    inputs: {
      space: "Day room",
      basis: "Zero heating boundary when outdoor >= indoor",
      indoor_c: 20,
      outdoor_c: 25,
      surfaces: [{ assembly: "Wall A", net_area_m2: 20, u_w_m2k: 0.5 }],
      air_capacity_j_m3k: 1200,
      infiltration_m3_s: 0.01,
      outdoor_air_m3_s: 0.05,
      erv_effectiveness: 0.8,
      defrost_bypass_fraction: 0.25,
    },
    expect: {
      envelope_w: { value: 0, unit: "W", tol: 0 },
      infiltration_w: { value: 0, unit: "W", tol: 0 },
      outdoor_air_w: { value: 0, unit: "W", tol: 0 },
      recovered_w: { value: 0, unit: "W", tol: 0 },
      ventilation_w: { value: 0, unit: "W", tol: 0 },
      heating_w: { value: 0, unit: "W", tol: 0 },
    },
    source: {
      kind: "hand",
      steps: [
        "Positive heating temperature difference ΔT = max(0, 20 − 25) = 0 K",
        "All sensible heating terms (envelope, infiltration, outdoor air, recovery, total) equal 0 W",
      ],
    },
  },
];

export const HEAT_PUMP_ELECTRICAL_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "mech.heat_pump_electrical",
    version: "1.0.0",
    label: "1,380 W gross heat at COP 3.0 plus 90 W supply fan",
    inputs: {
      heating_w: 1380,
      cop: 3,
      fan_w: 90,
      basis: "Hand-worked winter operating point",
    },
    expect: {
      coil_input_w: { value: 460, unit: "W", tol: 0.01 },
      fan_w: { value: 90, unit: "W", tol: 0 },
      electrical_kw: { value: 0.55, unit: "kW", tol: 0.0001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Compressor/coil electrical input = 1,380 W / 3.0 = 460 W",
        "Coincident total real power = 460 W + 90 W fan = 550 W = 0.550 kW",
      ],
    },
  },
  {
    calc: "mech.heat_pump_electrical",
    version: "1.0.0",
    label: "0 W heating (fan-only circulation boundary) with 150 W supply fan",
    edge: true,
    inputs: {
      heating_w: 0,
      cop: 1.5,
      fan_w: 150,
      basis: "Fan-only zero heating duty boundary",
    },
    expect: {
      coil_input_w: { value: 0, unit: "W", tol: 0 },
      fan_w: { value: 150, unit: "W", tol: 0 },
      electrical_kw: { value: 0.15, unit: "kW", tol: 0.0001 },
    },
    source: {
      kind: "hand",
      steps: [
        "Zero heating duty: coil input = 0 W / 1.5 = 0 W",
        "Total real power = 0 W + 150 W fan = 150 W = 0.150 kW",
      ],
    },
  },
];
