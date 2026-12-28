import type { CalcReferenceCase } from "@permitzip/bim-calc";

/** mech.makeup_air_heat: the worked example in the calc's own summary, worked by hand (see `CalcReferenceCase` in bim-calc). */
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
];
