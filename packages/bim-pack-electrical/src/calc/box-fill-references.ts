import type { CalcReferenceCase } from "@permitzip/bim-calc";

/** nec.box_fill: duplex receptacle mid-run (within limit) and 5-ground 2023 0.25× rule over-limit edge case. */
export const BOX_FILL_REFERENCES: readonly CalcReferenceCase[] = [
  {
    calc: "nec.box_fill",
    version: "1.1.0",
    label: "duplex receptacle mid-run, four 12 AWG, 18 in³ box",
    editions: { nec: "2023" },
    inputs: {
      box_volume_in3: 18,
      conductors: [{ size: "12", count: 4 }],
      devices: [{ label: "Duplex", largest_conductor: "12", gangs: 1 }],
      internal_clamps: 2,
      luminaire_studs: 0,
      luminaire_hickeys: 0,
      equipment_grounds: [{ size: "12", count: 2 }],
      terminal_blocks: [],
    },
    expect: {
      conductors_in3: { value: 9, unit: "in3", tol: 0 },
      devices_in3: { value: 4.5, unit: "in3", tol: 0 },
      clamps_in3: { value: 2.25, unit: "in3", tol: 0 },
      equipment_grounds_in3: { value: 2.25, unit: "in3", tol: 0 },
      required_in3: { value: 18, unit: "in3", tol: 0 },
      result: { value: "Within the limit" },
    },
    source: {
      kind: "hand",
      steps: [
        "Volume allowance for one 12 AWG conductor, NEC 2023 Table 314.16(B): 2.25 in³",
        "Conductors: four 12 AWG, 4 × 2.25 = 9.00 in³",
        "Device: one single-gang duplex on 12 AWG counts as two conductors, 2 × 2.25 = 4.50 in³ (314.16(B)(4))",
        "Internal clamps: one or more count once at the largest conductor, 1 × 2.25 = 2.25 in³ (314.16(B)(2))",
        "Equipment grounds: these two are within the first four and count once at the largest, 1 × 2.25 = 2.25 in³ (314.16(B)(5))",
        "Required: 9.00 + 4.50 + 2.25 + 2.25 = 18.00 in³, equal to the 18 in³ box, so it is within the limit",
      ],
    },
  },
  {
    calc: "nec.box_fill",
    version: "1.1.0",
    label: "five 12 AWG grounds (2023 0.25× rule) in undersized 18 in³ box (over limit)",
    edge: true,
    editions: { nec: "2023" },
    inputs: {
      box_volume_in3: 18,
      conductors: [{ size: "12", count: 6 }],
      devices: [{ label: "Duplex", largest_conductor: "12", gangs: 1 }],
      internal_clamps: 1,
      luminaire_studs: 0,
      luminaire_hickeys: 0,
      equipment_grounds: [{ size: "12", count: 5 }],
      terminal_blocks: [],
    },
    expect: {
      conductors_in3: { value: 13.5, unit: "in3", tol: 0 },
      devices_in3: { value: 4.5, unit: "in3", tol: 0 },
      clamps_in3: { value: 2.25, unit: "in3", tol: 0 },
      equipment_grounds_in3: { value: 2.8125, unit: "in3", tol: 0.0001 },
      required_in3: { value: 23.0625, unit: "in3", tol: 0.0001 },
      result: { value: "Over the limit" },
    },
    source: {
      kind: "hand",
      steps: [
        "NEC 2023 Table 314.16(B) volume allowance for 12 AWG: 2.25 in³",
        "Conductors: 6 × 2.25 = 13.50 in³; single-gang device: 2 × 2.25 = 4.50 in³; clamp: 1 × 2.25 = 2.25 in³",
        "Equipment grounds (5 × 12 AWG): first four count as 1.0 allowance (2.25 in³), fifth adds 0.25 allowance (0.5625 in³) per 314.16(B)(5) -> 2.8125 in³",
        "Total required: 13.50 + 4.50 + 2.25 + 2.8125 = 23.0625 in³ > 18 in³ box volume -> Over the limit",
      ],
    },
  },
];
