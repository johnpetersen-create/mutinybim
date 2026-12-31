import type { CalcReferenceCase } from "@permitzip/bim-calc";

/** mech.makeup_air_heat: heating, zero-ΔT boundary, and cooling sensible tempering loads worked by hand. */
export const MAKEUP_AIR_HEAT_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "mech.makeup_air_heat",
    version: "1.0.0",
    label: "2,400 cfm warmed from 80 °F to 92 °F",
    inputs: { cfm: 2400, from_f: 80, to_f: 92 },
    expect: {
      load_mbh: { value: 31.104, unit: "mbh", tol: 0.001 },
      delta_f: { value: 12, unit: "degF", tol: 0 },
      direction: { value: "heating" },
    },
    source: {
      kind: "hand",
      steps: [
        "Sensible heat of standard air: Q (Btu/h) = 1.08 × cfm × ΔT, where 1.08 = 60 min/h × 0.075 lb/ft³ × 0.24 Btu/lb·°F",
        "ΔT = 92 − 80 = 12 °F; the air must be warmed, so the load is heating",
        "Q = 1.08 × 2,400 × 12 = 31,104 Btu/h = 31.104 MBH",
      ],
    },
  },
  {
    calc: "mech.makeup_air_heat",
    version: "1.0.0",
    label: "1,500 cfm arriving at target 72 °F (zero ΔT boundary)",
    edge: true,
    inputs: { cfm: 1500, from_f: 72, to_f: 72 },
    expect: {
      load_mbh: { value: 0, unit: "mbh", tol: 0 },
      delta_f: { value: 0, unit: "degF", tol: 0 },
      direction: { value: "none" },
    },
    source: {
      kind: "hand",
      steps: [
        "Air arrives at target temperature: ΔT = |72 − 72| = 0 °F",
        "Q = 1.08 × 1,500 × 0 = 0 Btu/h = 0 MBH; direction is none",
      ],
    },
  },
  {
    calc: "mech.makeup_air_heat",
    version: "1.0.0",
    label: "2,000 cfm cooled from 95 °F to 75 °F (cooling mode)",
    edge: true,
    inputs: { cfm: 2000, from_f: 95, to_f: 75 },
    expect: {
      load_mbh: { value: 43.2, unit: "mbh", tol: 0.001 },
      delta_f: { value: 20, unit: "degF", tol: 0 },
      direction: { value: "cooling" },
    },
    source: {
      kind: "hand",
      steps: [
        "Incoming 95 °F air is warmer than target 75 °F, so ΔT = |75 − 95| = 20 °F (cooling)",
        "Q = 1.08 × 2,000 × 20 = 43,200 Btu/h = 43.200 MBH",
      ],
    },
  },
];
