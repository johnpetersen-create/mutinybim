// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { lengthText } from "@permitzip/bim-kernel";

/**
 * IEEE Std 1584-2018 (IEEE Guide for Performing Arc-Flash Hazard Calculations)
 * & NFPA 70E-2024 (Standard for Electrical Safety in the Workplace) incident
 * energy, arcing current, reduced arcing current variation, enclosure size
 * correction factor, and arc-flash boundary calculation.
 *
 * Pure, deterministic, zero model reads. Shared by `CALC_POINT`,
 * `CALC_SHEET_POINT`, and `packages/bim-script` helpers so script, MCP, and
 * sheet block outputs cannot diverge.
 */

export const ARC_FLASH_IEEE1584_CALC_ID = "electrical.arc_flash_ieee1584" as const;
export const ARC_FLASH_IEEE1584_VERSION = "1.0.0" as const;

export const ELECTRODE_CONFIGS = ["VCB", "VCBB", "HCB", "VOA", "HOA"] as const;
export type ElectrodeConfig = (typeof ELECTRODE_CONFIGS)[number];

export const ENCLOSED_CONFIGS = ["VCB", "VCBB", "HCB"] as const;
export type EnclosedElectrodeConfig = (typeof ENCLOSED_CONFIGS)[number];

export const EQUIPMENT_CLASSES = [
  "lv_panelboard_shallow",
  "lv_panelboard_deep",
  "lv_mcc",
  "lv_switchgear",
  "cable_junction_box",
  "mv_switchgear_5kv",
  "mv_mcc_5kv",
  "mv_switchgear_15kv",
  "mv_mcc_15kv",
  "open_air",
] as const;
export type ArcFlashEquipmentClass = (typeof EQUIPMENT_CLASSES)[number];

export type ArcRatingDecision = "verify_reduced_duration" | "assess_task" | "match_incident_energy";
export type ArcFlashProjectStatus = "not_set" | "verify_reduced_duration" | "within" | "exceeded";

export type EnclosureType = "typical" | "shallow" | "open_air";

const JOULES_PER_CAL = 4.184;
const MM_PER_IN = 25.4;
const MM_PER_FT = 304.8;

const CITE_SCOPE: Citation = {
  source: "code",
  code: "IEEE Std 1584",
  edition: "2018",
  clause: "§4.3",
  text: "IEEE Std 1584-2018 §4.3 (sustaining arcs at low voltage)",
};
const CITE_IARC: Citation = {
  source: "code",
  code: "IEEE Std 1584",
  edition: "2018",
  clause: "§4.3–§4.4, Table 1, Eq. (1), (16)–(18), (25)",
  text: "IEEE Std 1584-2018 §4.3–§4.4, Table 1, Eq. (1), (16)–(18), (25) (Arcing current)",
};
const CITE_VARCF: Citation = {
  source: "code",
  code: "IEEE Std 1584",
  edition: "2018",
  clause: "§4.5, Table 2, Eq. (2)",
  text: "IEEE Std 1584-2018 §4.5, Table 2, Eq. (2) (Arcing current variation factor VarCf)",
};
const CITE_ENERGY: Citation = {
  source: "code",
  code: "IEEE Std 1584",
  edition: "2018",
  clause: "§4.6, Tables 3–5, Eq. (3)–(5), (19)–(21), (26)",
  text: "IEEE Std 1584-2018 §4.6, Tables 3–5, Eq. (3)–(5), (19)–(21), (26) (Incident energy)",
};
const CITE_AFB: Citation = {
  source: "code",
  code: "IEEE Std 1584",
  edition: "2018",
  clause: "§4.7, Tables 3–5, Eq. (7)–(9), (22)–(24), (27)",
  text: "IEEE Std 1584-2018 §4.7, Tables 3–5, Eq. (7)–(9), (22)–(24), (27) (Arc-flash boundary at 1.2 cal/cm²)",
};
const CITE_CF: Citation = {
  source: "code",
  code: "IEEE Std 1584",
  edition: "2018",
  clause: "§4.8, Tables 6–7, Eq. (11)–(15)",
  text: "IEEE Std 1584-2018 §4.8, Tables 6–7, Eq. (11)–(15) (Enclosure size correction factor CF)",
};
const CITE_TABLE8: Citation = {
  source: "code",
  code: "IEEE Std 1584",
  edition: "2018",
  clause: "Table 8",
  text: "IEEE Std 1584-2018 Table 8 (Typical equipment classes, bus gaps, box dimensions, and working distances)",
};
const CITE_CUTOFF: Citation = {
  source: "code",
  code: "IEEE Std 1584",
  edition: "2018",
  clause: "§6.9.1",
  text: "IEEE Std 1584-2018 §6.9.1 (Arc duration and 2-second cutoff guidance)",
};
const CITE_NFPA70E: Citation = {
  source: "code",
  code: "NFPA 70E",
  edition: "2024",
  clause: "130.5(E)–(G), Table 130.5(G)",
  text: "NFPA 70E-2024 130.5(E)–(G), Table 130.5(G) (Arc-flash boundary and incident energy analysis method)",
};

export interface EquipmentClassDefault {
  readonly label: string;
  readonly gapMm: number | null;
  readonly workingDistanceMm: number | null;
  readonly enclosureHeightMm: number | null;
  readonly enclosureWidthMm: number | null;
  readonly enclosureDepthMm: number | null;
}

/**
 * Typical defaults from IEEE Std 1584-2018 Table 8 & Table 3 working distances.
 * For `open_air`, bus gap and working distance depend on voltage tier (resolved at runtime).
 */
export const ARC_FLASH_EQUIPMENT_DEFAULTS: Readonly<Record<ArcFlashEquipmentClass, EquipmentClassDefault>> = {
  lv_panelboard_shallow: {
    label: "LV Panelboard (shallow, <= 8 in deep)",
    gapMm: 25,
    workingDistanceMm: 455,
    enclosureHeightMm: 355.6,
    enclosureWidthMm: 304.8,
    enclosureDepthMm: 203.2,
  },
  lv_panelboard_deep: {
    label: "LV Panelboard (deep, > 8 in deep)",
    gapMm: 25,
    workingDistanceMm: 455,
    enclosureHeightMm: 355.6,
    enclosureWidthMm: 304.8,
    enclosureDepthMm: 254,
  },
  lv_mcc: {
    label: "LV Motor Control Center (MCC)",
    gapMm: 25,
    workingDistanceMm: 455,
    enclosureHeightMm: 508,
    enclosureWidthMm: 508,
    enclosureDepthMm: 508,
  },
  lv_switchgear: {
    label: "LV Switchgear",
    gapMm: 32,
    workingDistanceMm: 610,
    enclosureHeightMm: 508,
    enclosureWidthMm: 508,
    enclosureDepthMm: 508,
  },
  cable_junction_box: {
    label: "Cable Junction Box",
    gapMm: 13,
    workingDistanceMm: 455,
    enclosureHeightMm: 355.6,
    enclosureWidthMm: 304.8,
    enclosureDepthMm: 203.2,
  },
  mv_switchgear_5kv: {
    label: "5 kV Switchgear",
    gapMm: 104,
    workingDistanceMm: 910,
    enclosureHeightMm: 914.4,
    enclosureWidthMm: 914.4,
    enclosureDepthMm: 914.4,
  },
  mv_mcc_5kv: {
    label: "5 kV Motor Control Center (MCC)",
    gapMm: 104,
    workingDistanceMm: 910,
    enclosureHeightMm: 660.4,
    enclosureWidthMm: 660.4,
    enclosureDepthMm: 660.4,
  },
  mv_switchgear_15kv: {
    label: "15 kV Switchgear",
    gapMm: 152,
    workingDistanceMm: 910,
    enclosureHeightMm: 1143,
    enclosureWidthMm: 762,
    enclosureDepthMm: 762,
  },
  mv_mcc_15kv: {
    label: "15 kV Motor Control Center (MCC)",
    gapMm: 152,
    workingDistanceMm: 910,
    enclosureHeightMm: 914.4,
    enclosureWidthMm: 914.4,
    enclosureDepthMm: 914.4,
  },
  open_air: {
    label: "Open Air Conductors",
    gapMm: null,
    workingDistanceMm: null,
    enclosureHeightMm: null,
    enclosureWidthMm: null,
    enclosureDepthMm: null,
  },
};

type AnchorVoltage = 600 | 2700 | 14300;
type Table1Coeffs = readonly [number, number, number, number, number, number, number, number, number, number];
type Table2Coeffs = readonly [number, number, number, number, number, number, number];
type EnergyCoeffs = readonly [
  number, number, number, number, number, number, number, number, number, number, number, number, number,
];

/** IEEE Std 1584-2018 Table 1: intermediate average arcing current coefficients k1..k10. */
const TABLE_1: Readonly<Record<ElectrodeConfig, Readonly<Record<AnchorVoltage, Table1Coeffs>>>> = {
  VCB: {
    600: [-0.04287, 1.035, -0.083, 0, 0, -4.783e-9, 1.962e-6, -0.000229, 0.003141, 1.092],
    2700: [0.0065, 1.001, -0.024, -1.557e-12, 4.556e-10, -4.186e-8, 8.346e-7, 5.482e-5, -0.003191, 0.9729],
    14300: [0.005795, 1.015, -0.011, -1.557e-12, 4.556e-10, -4.186e-8, 8.346e-7, 5.482e-5, -0.003191, 0.9729],
  },
  VCBB: {
    600: [-0.017432, 0.98, -0.05, 0, 0, -5.767e-9, 2.524e-6, -0.00034, 0.01187, 1.013],
    2700: [0.002823, 0.995, -0.0125, 0, -9.204e-11, 2.901e-8, -3.262e-6, 0.0001569, -0.004003, 0.9825],
    14300: [0.014827, 1.01, -0.01, 0, -9.204e-11, 2.901e-8, -3.262e-6, 0.0001569, -0.004003, 0.9825],
  },
  HCB: {
    600: [0.054922, 0.988, -0.11, 0, 0, -5.382e-9, 2.316e-6, -0.000302, 0.0091, 0.9725],
    2700: [0.001011, 1.003, -0.0249, 0, 0, 4.859e-10, -1.814e-7, -9.128e-6, -0.0007, 0.9881],
    14300: [0.008693, 0.999, -0.02, 0, -5.043e-11, 2.233e-8, -3.046e-6, 0.000116, -0.001145, 0.9839],
  },
  VOA: {
    600: [0.043785, 1.04, -0.18, 0, 0, -4.783e-9, 1.962e-6, -0.000229, 0.003141, 1.092],
    2700: [-0.02395, 1.006, -0.0188, -1.557e-12, 4.556e-10, -4.186e-8, 8.346e-7, 5.482e-5, -0.003191, 0.9729],
    14300: [0.005371, 1.0102, -0.029, -1.557e-12, 4.556e-10, -4.186e-8, 8.346e-7, 5.482e-5, -0.003191, 0.9729],
  },
  HOA: {
    600: [0.111147, 1.008, -0.24, 0, 0, -3.895e-9, 1.641e-6, -0.000197, 0.002615, 1.102],
    2700: [0.000435, 1.006, -0.038, 0, 0, 7.859e-10, -1.914e-7, -9.128e-6, -0.0007, 0.9981],
    14300: [0.000904, 0.999, -0.02, 0, 0, 7.859e-10, -1.914e-7, -9.128e-6, -0.0007, 0.9981],
  },
};

/** IEEE Std 1584-2018 Table 2: arcing current variation factor (VarCf) coefficients k1..k7. */
const TABLE_2: Readonly<Record<ElectrodeConfig, Table2Coeffs>> = {
  VCB: [0, -1.4269e-6, 8.3137e-5, -0.0019382, 0.022366, -0.12645, 0.30226],
  VCBB: [1.138e-6, -6.0287e-5, 0.0012758, -0.013778, 0.080217, -0.24066, 0.33524],
  HCB: [0, -3.097e-6, 0.00016405, -0.0033609, 0.033308, -0.16182, 0.34627],
  VOA: [9.5606e-7, -5.1543e-5, 0.0011161, -0.01242, 0.075125, -0.23584, 0.33696],
  HOA: [0, -3.1555e-6, 0.0001682, -0.0034607, 0.034124, -0.1599, 0.34629],
};

/** IEEE Std 1584-2018 Tables 3 (600 V), 4 (2700 V), and 5 (14300 V): incident energy and AFB coefficients k1..k13. */
const ENERGY_TABLES: Readonly<Record<ElectrodeConfig, Readonly<Record<AnchorVoltage, EnergyCoeffs>>>> = {
  VCB: {
    600: [0.753364, 0.566, 1.752636, 0, 0, -4.783e-9, 1.962e-6, -0.000229, 0.003141, 1.092, 0, -1.598, 0.957],
    2700: [2.40021, 0.165, 0.354202, -1.557e-12, 4.556e-10, -4.186e-8, 8.346e-7, 5.482e-5, -0.003191, 0.9729, 0, -1.569, 0.9778],
    14300: [3.825917, 0.11, -0.999749, -1.557e-12, 4.556e-10, -4.186e-8, 8.346e-7, 5.482e-5, -0.003191, 0.9729, 0, -1.568, 0.99],
  },
  VCBB: {
    600: [3.068459, 0.26, -0.098107, 0, 0, -5.767e-9, 2.524e-6, -0.00034, 0.01187, 1.013, -0.06, -1.809, 1.19],
    2700: [3.870592, 0.185, -0.736618, 0, -9.204e-11, 2.901e-8, -3.262e-6, 0.0001569, -0.004003, 0.9825, 0, -1.742, 1.09],
    14300: [3.644309, 0.215, -0.585522, 0, -9.204e-11, 2.901e-8, -3.262e-6, 0.0001569, -0.004003, 0.9825, 0, -1.677, 1.06],
  },
  HCB: {
    600: [4.073745, 0.344, -0.370259, 0, 0, -5.382e-9, 2.316e-6, -0.000302, 0.0091, 0.9725, 0, -2.03, 1.036],
    2700: [3.486391, 0.177, -0.193101, 0, 0, 4.859e-10, -1.814e-7, -9.128e-6, -0.0007, 0.9881, 0.027, -1.723, 1.055],
    14300: [3.044516, 0.125, 0.245106, 0, -5.043e-11, 2.233e-8, -3.046e-6, 0.000116, -0.001145, 0.9839, 0, -1.655, 1.084],
  },
  VOA: {
    600: [0.679294, 0.746, 1.222636, 0, 0, -4.783e-9, 1.962e-6, -0.000229, 0.003141, 1.092, 0, -1.598, 0.997],
    2700: [3.880724, 0.105, -1.906033, -1.557e-12, 4.556e-10, -4.186e-8, 8.346e-7, 5.482e-5, -0.003191, 0.9729, 0, -1.569, 1.066],
    14300: [3.405454, 0.12, -0.93245, -1.557e-12, 4.556e-10, -4.186e-8, 8.346e-7, 5.482e-5, -0.003191, 0.9729, 0, -1.534, 0.979],
  },
  HOA: {
    600: [3.470417, 0.465, -0.261863, 0, 0, -3.895e-9, 1.641e-6, -0.000197, 0.002615, 1.1, 0, -1.99, 1.04],
    2700: [3.298533, 0.218, -0.760113, 0, 0, 4.859e-10, -1.814e-7, -9.128e-6, -0.0007, 0.9881, 0.027, -1.723, 1.085],
    14300: [2.04049, 0.177, 1.005092, 0, 0, 7.859e-10, -1.914e-7, -9.128e-6, -0.0007, 0.9981, -0.05, -1.633, 1.151],
  },
};

/** IEEE Std 1584-2018 Table 6: scaling constants A and B for equivalent enclosure height/width > 660.4 mm. */
const TABLE_6_AB: Readonly<Record<EnclosedElectrodeConfig, { readonly a: number; readonly b: number; readonly scaleHeight: boolean }>> = {
  VCB: { a: 4, b: 20, scaleHeight: false },
  VCBB: { a: 10, b: 24, scaleHeight: true },
  HCB: { a: 10, b: 22, scaleHeight: true },
};

/** IEEE Std 1584-2018 Table 7: enclosure size correction factor CF polynomial coefficients [b1, b2, b3]. */
const TABLE_7: Readonly<Record<"typical" | "shallow", Readonly<Record<EnclosedElectrodeConfig, readonly [number, number, number]>>>> = {
  typical: {
    VCB: [-0.000302, 0.03441, 0.4325],
    VCBB: [-0.0002976, 0.032, 0.479],
    HCB: [-0.0001923, 0.01935, 0.6899],
  },
  shallow: {
    VCB: [0.002222, -0.02556, 0.6222],
    VCBB: [-0.002778, 0.1194, -0.2778],
    HCB: [-0.0005556, 0.03722, 0.4778],
  },
};

export function isEnclosedConfig(config: ElectrodeConfig): config is EnclosedElectrodeConfig {
  return config === "VCB" || config === "VCBB" || config === "HCB";
}

function defaultOpenAirGapMm(vOcKv: number): number {
  if (vOcKv <= 0.6) return 25;
  if (vOcKv <= 5.0) return 104;
  return 152;
}

function defaultOpenAirWorkingDistanceMm(vOcKv: number): number {
  return vOcKv <= 0.6 ? 455 : 910;
}

interface ResolvedGeometry {
  readonly gapMm: number;
  readonly gapSource: "explicit" | "table_8_default";
  readonly workingDistanceMm: number;
  readonly workingDistanceSource: "explicit" | "table_8_default";
  readonly enclosureHeightMm: number | null;
  readonly enclosureWidthMm: number | null;
  readonly enclosureDepthMm: number | null;
  readonly enclosureSource: "explicit" | "table_8_default" | "open_air";
}

function resolveGeometry(val: {
  readonly v_oc_kv: number;
  readonly electrode_config: ElectrodeConfig;
  readonly equipment_class?: ArcFlashEquipmentClass;
  readonly gap_mm?: number;
  readonly working_distance_mm?: number;
  readonly enclosure_height_mm?: number;
  readonly enclosure_width_mm?: number;
  readonly enclosure_depth_mm?: number;
}): { readonly ok: true; readonly geometry: ResolvedGeometry } | { readonly ok: false; readonly path: (string | number)[]; readonly message: string } {
  const preset = val.equipment_class ? ARC_FLASH_EQUIPMENT_DEFAULTS[val.equipment_class] : null;
  const enclosed = isEnclosedConfig(val.electrode_config);

  if (val.equipment_class && enclosed === (val.equipment_class === "open_air")) {
    return { ok: false, path: ["equipment_class"], message: "The equipment class and electrode configuration disagree about whether the arc is enclosed." };
  }
  if (!enclosed && (val.enclosure_height_mm !== undefined || val.enclosure_width_mm !== undefined || val.enclosure_depth_mm !== undefined)) {
    return { ok: false, path: ["electrode_config"], message: "Open-air electrodes cannot be modeled with an enclosure. Check the configuration or remove the enclosure dimensions." };
  }

  const gapMm = val.gap_mm ?? (preset ? (preset.gapMm ?? defaultOpenAirGapMm(val.v_oc_kv)) : undefined);
  if (gapMm === undefined) {
    return { ok: false, path: ["gap_mm"], message: "Provide gap_mm explicitly, or specify equipment_class to use IEEE 1584-2018 Table 8 defaults." };
  }

  const workingDistanceMm =
    val.working_distance_mm ?? (preset ? (preset.workingDistanceMm ?? defaultOpenAirWorkingDistanceMm(val.v_oc_kv)) : undefined);
  if (workingDistanceMm === undefined) {
    return {
      ok: false,
      path: ["working_distance_mm"],
      message: "Provide working_distance_mm explicitly (>= 305 mm), or specify equipment_class to use IEEE 1584-2018 Table 8 defaults.",
    };
  }

  if (!enclosed) {
    return {
      ok: true,
      geometry: {
        gapMm,
        gapSource: val.gap_mm !== undefined ? "explicit" : "table_8_default",
        workingDistanceMm,
        workingDistanceSource: val.working_distance_mm !== undefined ? "explicit" : "table_8_default",
        enclosureHeightMm: null,
        enclosureWidthMm: null,
        enclosureDepthMm: null,
        enclosureSource: "open_air",
      },
    };
  }

  const h = val.enclosure_height_mm ?? preset?.enclosureHeightMm ?? undefined;
  const w = val.enclosure_width_mm ?? preset?.enclosureWidthMm ?? undefined;
  const d = val.enclosure_depth_mm ?? preset?.enclosureDepthMm ?? undefined;
  if (h === undefined || w === undefined || d === undefined) {
    const missing = [
      ...(h === undefined ? ["enclosure_height_mm"] : []),
      ...(w === undefined ? ["enclosure_width_mm"] : []),
      ...(d === undefined ? ["enclosure_depth_mm"] : []),
    ];
    return {
      ok: false,
      path: [missing[0] ?? "enclosure_height_mm"],
      message: `Enclosed configuration ${val.electrode_config} requires ${missing.join(", ")} (or an enclosed equipment_class for IEEE 1584-2018 Table 8 defaults).`,
    };
  }

  const allExplicit =
    val.enclosure_height_mm !== undefined &&
    val.enclosure_width_mm !== undefined &&
    val.enclosure_depth_mm !== undefined;

  return {
    ok: true,
    geometry: {
      gapMm,
      gapSource: val.gap_mm !== undefined ? "explicit" : "table_8_default",
      workingDistanceMm,
      workingDistanceSource: val.working_distance_mm !== undefined ? "explicit" : "table_8_default",
      enclosureHeightMm: h,
      enclosureWidthMm: w,
      enclosureDepthMm: d,
      enclosureSource: allExplicit ? "explicit" : "table_8_default",
    },
  };
}

export const arcFlashIeee1584InputSchema = z
  .object({
    equipment_label: z.string().trim().min(1).max(120).optional().describe("Optional equipment tag or bus label (e.g. MCC-1, SWGR-4.16kV)."),
    v_oc_kv: z
      .number()
      .finite()
      .min(0.208, "IEEE Std 1584-2018 §4.2 model validity requires 0.208 kV <= v_oc_kv <= 15.0 kV.")
      .max(15.0, "IEEE Std 1584-2018 §4.2 model validity requires 0.208 kV <= v_oc_kv <= 15.0 kV.")
      .describe("Nominal three-phase open-circuit line-to-line AC voltage, kV (0.208 to 15.0 kV)."),
    i_bf_ka: z
      .number()
      .finite()
      .positive()
      .describe("Three-phase symmetrical RMS bolted fault current, kA (0.5–106 kA for <= 0.6 kV; 0.2–65 kA for > 0.6 kV to 15 kV)."),
    electrode_config: z
      .enum(ELECTRODE_CONFIGS)
      .describe("IEEE 1584-2018 electrode configuration: VCB, VCBB, HCB, VOA, or HOA."),
    equipment_class: z
      .enum(EQUIPMENT_CLASSES)
      .optional()
      .describe("Optional IEEE 1584-2018 Table 8 equipment class supplying typical bus gap, working distance, and box dimensions when omitted."),
    gap_mm: z
      .number()
      .finite()
      .positive()
      .optional()
      .describe("Conductor gap G, mm (6.35–76.2 mm for <= 0.6 kV; 19–254 mm for > 0.6 kV)."),
    working_distance_mm: z
      .number()
      .finite()
      .min(305, "IEEE Std 1584-2018 §4.2 requires working_distance_mm >= 305 mm (12 in).")
      .max(10_000)
      .optional()
      .describe("Working distance from arc source to face/chest, mm (>= 305 mm)."),
    enclosure_height_mm: z
      .number()
      .finite()
      .positive()
      .max(10_000)
      .optional()
      .describe("Internal enclosure height, mm (required for VCB/VCBB/HCB unless equipment_class is provided)."),
    enclosure_width_mm: z
      .number()
      .finite()
      .positive()
      .max(10_000)
      .optional()
      .describe("Internal enclosure width, mm (required for VCB/VCBB/HCB unless equipment_class is provided)."),
    enclosure_depth_mm: z
      .number()
      .finite()
      .positive()
      .max(10_000)
      .optional()
      .describe("Internal enclosure depth, mm (required for VCB/VCBB/HCB unless equipment_class is provided)."),
    arc_duration_ms: z
      .number()
      .finite()
      .min(0.1)
      .max(60_000)
      .describe("Protective device clearing time / arc duration at nominal I_arc, ms."),
    reduced_arc_duration_ms: z
      .number()
      .finite()
      .min(0.1)
      .max(60_000)
      .optional()
      .describe("Protective device clearing time at reduced arcing current I_arc_min (IEEE 1584-2018 §4.5), ms."),
    transformer_kva: z
      .number()
      .finite()
      .positive()
      .max(100_000)
      .optional()
      .describe("Optional feeding transformer kVA for the low-voltage note. No transformer-size exemption."),
    max_incident_energy_cal_cm2: z
      .number()
      .finite()
      .positive()
      .max(500)
      .optional()
      .describe("Optional project incident energy limit at the working distance, cal/cm². No default limit."),
  })
  .strict()
  .superRefine((val, ctx) => {
    const isLv = val.v_oc_kv <= 0.6;
    if (isLv) {
      if (val.i_bf_ka < 0.5 || val.i_bf_ka > 106) {
        ctx.addIssue({
          code: "custom",
          path: ["i_bf_ka"],
          message: `IEEE Std 1584-2018 §4.2 requires 0.5 kA <= i_bf_ka <= 106 kA for v_oc_kv <= 0.6 kV (got ${val.i_bf_ka} kA).`,
        });
      }
    } else if (val.i_bf_ka < 0.2 || val.i_bf_ka > 65) {
      ctx.addIssue({
        code: "custom",
        path: ["i_bf_ka"],
        message: `IEEE Std 1584-2018 §4.2 requires 0.2 kA <= i_bf_ka <= 65 kA for 0.6 kV < v_oc_kv <= 15.0 kV (got ${val.i_bf_ka} kA).`,
      });
    }

    const geom = resolveGeometry(val);
    if (!geom.ok) {
      ctx.addIssue({ code: "custom", path: geom.path, message: geom.message });
      return;
    }

    const g = geom.geometry.gapMm;
    if (isLv) {
      if (g < 6.35 || g > 76.2) {
        ctx.addIssue({
          code: "custom",
          path: ["gap_mm"],
          message: `IEEE Std 1584-2018 §4.2 requires 6.35 mm <= gap_mm <= 76.2 mm for v_oc_kv <= 0.6 kV (got ${lengthText(g, "metric")}).`,
        });
      }
    } else if (g < 19 || g > 254) {
      ctx.addIssue({
        code: "custom",
        path: ["gap_mm"],
        message: `IEEE Std 1584-2018 §4.2 requires 19 mm <= gap_mm <= 254 mm for 0.6 kV < v_oc_kv <= 15.0 kV (got ${lengthText(g, "metric")}).`,
      });
    }
  });

export type ArcFlashIeee1584Input = z.infer<typeof arcFlashIeee1584InputSchema>;

export interface ArcFlashEnclosureDetail {
  readonly type: EnclosureType;
  readonly heightMm: number | null;
  readonly widthMm: number | null;
  readonly depthMm: number | null;
  readonly heightCapped: boolean;
  readonly widthCapped: boolean;
  readonly height1In: number | null;
  readonly width1In: number | null;
  readonly eesIn: number | null;
  readonly cf: number;
  readonly source: "explicit" | "table_8_default" | "open_air";
}

export interface ArcFlashCaseResult {
  readonly arcingCurrentKa: number;
  readonly arcDurationMs: number;
  readonly incidentEnergyJCm2: number;
  readonly incidentEnergyCalCm2: number;
  readonly afbMm: number;
  readonly afbIn: number;
  readonly afbFt: number;
}

export interface ArcFlashIeee1584Detail {
  readonly equipmentLabel: string | null;
  readonly equipmentClass: ArcFlashEquipmentClass | null;
  readonly vOcKv: number;
  readonly iBfKa: number;
  readonly electrodeConfig: ElectrodeConfig;
  readonly gapMm: number;
  readonly gapSource: "explicit" | "table_8_default";
  readonly workingDistanceMm: number;
  readonly workingDistanceSource: "explicit" | "table_8_default";
  readonly enclosure: ArcFlashEnclosureDetail;
  readonly iArc600Ka: number;
  readonly iArc2700Ka: number | null;
  readonly iArc14300Ka: number | null;
  readonly varCf: number;
  readonly reducedDurationAssumedSame: boolean;
  readonly nominal: ArcFlashCaseResult;
  readonly reduced: ArcFlashCaseResult;
  readonly governingCase: "nominal" | "reduced";
  readonly governing: ArcFlashCaseResult;
  readonly boundaryCase: "nominal" | "reduced";
  readonly boundary: ArcFlashCaseResult;
  readonly ratingDecision: ArcRatingDecision;
  readonly minimumArcRatingCalCm2: number | null;
  readonly exceeds40Cal: boolean;
  readonly limitCalCm2: number | null;
  readonly projectLimitStatus: ArcFlashProjectStatus;
}

const log10 = Math.log10;

/** IEEE Std 1584-2018 Eq. (1): intermediate average arcing current at anchor voltage (kA). */
function intermediateArcingCurrent(k: Table1Coeffs, iBfKa: number, gapMm: number): number {
  const [k1, k2, k3, k4, k5, k6, k7, k8, k9, k10] = k;
  const poly =
    k4 * iBfKa ** 6 +
    k5 * iBfKa ** 5 +
    k6 * iBfKa ** 4 +
    k7 * iBfKa ** 3 +
    k8 * iBfKa ** 2 +
    k9 * iBfKa +
    k10;
  return 10 ** (k1 + k2 * log10(iBfKa) + k3 * log10(gapMm)) * poly;
}

/** IEEE Std 1584-2018 Eq. (2): arcing current variation correction factor VarCf. */
function arcingVariationFactor(c: Table2Coeffs, vOcKv: number): number {
  const [k1, k2, k3, k4, k5, k6, k7] = c;
  return (
    k1 * vOcKv ** 6 +
    k2 * vOcKv ** 5 +
    k3 * vOcKv ** 4 +
    k4 * vOcKv ** 3 +
    k5 * vOcKv ** 2 +
    k6 * vOcKv +
    k7
  );
}

/**
 * IEEE Std 1584-2018 Eq. (3)–(5) & (26): incident energy at an anchor voltage (J/cm²).
 * Note: `iArcK3Ka` enters the `k3 * I_arc / poly(I_bf)` term; `iArcK13Ka` enters `k13 * log10(I_arc)`.
 */
function anchorIncidentEnergyJCm2(
  k: EnergyCoeffs,
  iBfKa: number,
  iArcK3Ka: number,
  iArcK13Ka: number,
  gapMm: number,
  workingDistanceMm: number,
  durationMs: number,
  cf: number,
): number {
  const [k1, k2, k3, k4, k5, k6, k7, k8, k9, k10, k11, k12, k13] = k;
  const denom =
    k4 * iBfKa ** 7 +
    k5 * iBfKa ** 6 +
    k6 * iBfKa ** 5 +
    k7 * iBfKa ** 4 +
    k8 * iBfKa ** 3 +
    k9 * iBfKa ** 2 +
    k10 * iBfKa;
  const exp =
    k1 +
    k2 * log10(gapMm) +
    (k3 * iArcK3Ka) / denom +
    k11 * log10(iBfKa) +
    k12 * log10(workingDistanceMm) +
    k13 * log10(iArcK13Ka) +
    log10(1 / cf);
  return (12.552 / 50) * durationMs * 10 ** exp;
}

/** IEEE Std 1584-2018 Eq. (7)–(9) & (27): arc-flash boundary at 1.2 cal/cm² = 5.0208 J/cm² (mm). */
function anchorAfbMm(
  k: EnergyCoeffs,
  iBfKa: number,
  iArcK3Ka: number,
  iArcK13Ka: number,
  gapMm: number,
  durationMs: number,
  cf: number,
): number {
  const [k1, k2, k3, k4, k5, k6, k7, k8, k9, k10, k11, k12, k13] = k;
  const denom =
    k4 * iBfKa ** 7 +
    k5 * iBfKa ** 6 +
    k6 * iBfKa ** 5 +
    k7 * iBfKa ** 4 +
    k8 * iBfKa ** 3 +
    k9 * iBfKa ** 2 +
    k10 * iBfKa;
  const x =
    k1 +
    k2 * log10(gapMm) +
    (k3 * iArcK3Ka) / denom +
    k11 * log10(iBfKa) +
    k13 * log10(iArcK13Ka) +
    log10(1 / cf);
  return 10 ** ((x - log10(20 / durationMs)) / -k12);
}

/** IEEE Std 1584-2018 Eq. (16)–(18) / (19)–(21) / (22)–(24): three-anchor voltage interpolation for Voc > 0.6 kV. */
function interpolateMv(vOcKv: number, v600: number, v2700: number, v14300: number): number {
  const line1 = ((v2700 - v600) / 2.1) * (vOcKv - 2.7) + v2700;
  const line2 = ((v14300 - v2700) / 11.6) * (vOcKv - 14.3) + v14300;
  if (vOcKv <= 2.7) {
    return line1 * ((2.7 - vOcKv) / 2.1) + line2 * ((vOcKv - 0.6) / 2.1);
  }
  return line2;
}

/** IEEE Std 1584-2018 §4.8, Tables 6 & 7, Eq. (11)–(15): Enclosure Size Correction Factor CF. */
function computeEnclosureCorrection(
  vOcKv: number,
  config: ElectrodeConfig,
  geometry: ResolvedGeometry,
): ArcFlashEnclosureDetail {
  if (!isEnclosedConfig(config)) {
    return {
      type: "open_air",
      heightMm: null,
      widthMm: null,
      depthMm: null,
      heightCapped: false,
      widthCapped: false,
      height1In: null,
      width1In: null,
      eesIn: null,
      cf: 1.0,
      source: "open_air",
    };
  }

  const rawH = geometry.enclosureHeightMm as number;
  const rawW = geometry.enclosureWidthMm as number;
  const rawD = geometry.enclosureDepthMm as number;

  const isShallow = vOcKv < 0.6 && rawH < 508 && rawW < 508 && rawD <= 203.2;
  const type: "typical" | "shallow" = isShallow ? "shallow" : "typical";
  const heightCapped = rawH > 1244.6;
  const widthCapped = rawW > 1244.6;
  const h = Math.min(rawH, 1244.6);
  const w = Math.min(rawW, 1244.6);

  const { a, b, scaleHeight } = TABLE_6_AB[config];
  let height1In: number;
  let width1In: number;

  if (isShallow) {
    height1In = h / MM_PER_IN;
    width1In = w / MM_PER_IN;
  } else {
    if (h < 508) {
      height1In = 20;
    } else if (h <= 660.4 || !scaleHeight) {
      height1In = h / MM_PER_IN;
    } else {
      height1In = (660.4 + (h - 660.4) * ((vOcKv + a) / b)) / MM_PER_IN;
    }

    if (w < 508) {
      width1In = 20;
    } else if (w <= 660.4) {
      width1In = w / MM_PER_IN;
    } else {
      width1In = (660.4 + (w - 660.4) * ((vOcKv + a) / b)) / MM_PER_IN;
    }
  }

  const eesIn = (height1In + width1In) / 2;
  const [b1, b2, b3] = TABLE_7[type][config];
  const poly = b1 * eesIn ** 2 + b2 * eesIn + b3;
  const cf = isShallow ? 1 / poly : poly;

  return {
    type,
    heightMm: rawH,
    widthMm: rawW,
    depthMm: rawD,
    heightCapped,
    widthCapped,
    height1In,
    width1In,
    eesIn,
    cf,
    source: geometry.enclosureSource,
  };
}

/** NFPA 70E incident energy method. The arc rating is an exposure floor,
 * never a table category, a complete PPE selection or work authorization.
 * Compare unrounded energy. Round the reported minimum only upward. */
export function incidentEnergyRating(energy: number, assumedDuration: boolean): {
  readonly ratingDecision: ArcRatingDecision;
  readonly minimumArcRatingCalCm2: number | null;
} {
  if (!Number.isFinite(energy) || energy < 0) throw new RangeError("Expected finite nonnegative incident energy.");
  if (assumedDuration) return { ratingDecision: "verify_reduced_duration", minimumArcRatingCalCm2: null };
  if (energy < 1.2) return { ratingDecision: "assess_task", minimumArcRatingCalCm2: null };
  // Compare in cal/cm². Multiplying 2.18 by 100 before ceil would spuriously add 0.01.
  const nearest = Number(energy.toFixed(2));
  const minimumArcRatingCalCm2 = nearest >= energy ? nearest : Number((nearest + 0.01).toFixed(2));
  return { ratingDecision: "match_incident_energy", minimumArcRatingCalCm2 };
}

/** Pure IEEE Std 1584-2018 / NFPA 70E-2024 arc-flash incident energy and boundary solver. */
export function runArcFlashIeee1584(input: ArcFlashIeee1584Input): CalcOutput<ArcFlashIeee1584Detail> {
  arcFlashIeee1584InputSchema.parse(input);
  const geomRes = resolveGeometry(input);
  if (!geomRes.ok) {
    throw new RangeError(geomRes.message);
  }
  const geometry = geomRes.geometry;
  const { v_oc_kv: vOcKv, i_bf_ka: iBfKa, electrode_config: config } = input;
  const gapMm = geometry.gapMm;
  const wdMm = geometry.workingDistanceMm;
  const tNomMs = input.arc_duration_ms;
  const reducedDurationAssumedSame = input.reduced_arc_duration_ms === undefined;
  const tMinMs = input.reduced_arc_duration_ms ?? tNomMs;

  const steps: CalcStep[] = [];
  const issues: CalcIssue[] = [];

  const enclosure = computeEnclosureCorrection(vOcKv, config, geometry);
  const cf = enclosure.cf;

  if (enclosure.type === "open_air") {
    steps.push({
      label: "Enclosure correction factor (CF)",
      detail: `Open-air configuration (${config}): no enclosure focusing; CF = 1.000`,
      cite: [CITE_CF],
    });
  } else {
    steps.push({
      label: "Enclosure correction factor (CF)",
      detail: `${enclosure.type === "shallow" ? "Shallow" : "Typical"} ${config} enclosure (${lengthText(enclosure.heightMm ?? 0, "metric")} x ${lengthText(enclosure.widthMm ?? 0, "metric")} x ${lengthText(enclosure.depthMm ?? 0, "metric")}): Height1 = ${round(enclosure.height1In ?? 0, 3)} in, Width1 = ${round(enclosure.width1In ?? 0, 3)} in -> EES = ${round(enclosure.eesIn ?? 0, 3)} in -> CF = ${round(cf, 4)}`,
      cite: [CITE_CF],
    });
  }

  const t1 = TABLE_1[config];
  const eTbl = ENERGY_TABLES[config];
  const varCf = arcingVariationFactor(TABLE_2[config], vOcKv);
  const minScale = 1 - 0.5 * varCf;

  const iArc600Ka = intermediateArcingCurrent(t1[600], iBfKa, gapMm);
  let iArc2700Ka: number | null = null;
  let iArc14300Ka: number | null = null;
  let iArcNomKa: number;
  let iArcMinKa: number;
  let eNomJCm2: number;
  let afbNomMm: number;
  let eMinJCm2: number;
  let afbMinMm: number;

  if (vOcKv <= 0.6) {
    // IEEE Std 1584-2018 §4.3 Eq. (25) for Voc <= 600 V
    const inside = (0.6 / vOcKv) ** 2 * (1 / iArc600Ka ** 2 - (0.6 ** 2 - vOcKv ** 2) / (0.6 ** 2 * iBfKa ** 2));
    iArcNomKa = 1 / Math.sqrt(inside);
    iArcMinKa = iArcNomKa * minScale;

    eNomJCm2 = anchorIncidentEnergyJCm2(eTbl[600], iBfKa, iArc600Ka, iArcNomKa, gapMm, wdMm, tNomMs, cf);
    afbNomMm = anchorAfbMm(eTbl[600], iBfKa, iArc600Ka, iArcNomKa, gapMm, tNomMs, cf);

    eMinJCm2 = anchorIncidentEnergyJCm2(eTbl[600], iBfKa, iArc600Ka, iArcMinKa, gapMm, wdMm, tMinMs, cf);
    afbMinMm = anchorAfbMm(eTbl[600], iBfKa, iArc600Ka, iArcMinKa, gapMm, tMinMs, cf);

    steps.push({
      label: "Arcing current (Voc <= 0.6 kV)",
      detail: `Eq. (1) I_arc_600 = ${round(iArc600Ka, 3)} kA -> Eq. (25) at ${vOcKv} kV: I_arc = ${round(iArcNomKa, 3)} kA`,
      cite: [CITE_IARC],
    });
  } else {
    iArc2700Ka = intermediateArcingCurrent(t1[2700], iBfKa, gapMm);
    iArc14300Ka = intermediateArcingCurrent(t1[14300], iBfKa, gapMm);
    iArcNomKa = interpolateMv(vOcKv, iArc600Ka, iArc2700Ka, iArc14300Ka);
    iArcMinKa = iArcNomKa * minScale;

    const iArc600Min = iArc600Ka * minScale;
    const iArc2700Min = iArc2700Ka * minScale;
    const iArc14300Min = iArc14300Ka * minScale;

    const e600Nom = anchorIncidentEnergyJCm2(eTbl[600], iBfKa, iArc600Ka, iArc600Ka, gapMm, wdMm, tNomMs, cf);
    const e2700Nom = anchorIncidentEnergyJCm2(eTbl[2700], iBfKa, iArc2700Ka, iArc2700Ka, gapMm, wdMm, tNomMs, cf);
    const e14300Nom = anchorIncidentEnergyJCm2(eTbl[14300], iBfKa, iArc14300Ka, iArc14300Ka, gapMm, wdMm, tNomMs, cf);
    eNomJCm2 = interpolateMv(vOcKv, e600Nom, e2700Nom, e14300Nom);

    const a600Nom = anchorAfbMm(eTbl[600], iBfKa, iArc600Ka, iArc600Ka, gapMm, tNomMs, cf);
    const a2700Nom = anchorAfbMm(eTbl[2700], iBfKa, iArc2700Ka, iArc2700Ka, gapMm, tNomMs, cf);
    const a14300Nom = anchorAfbMm(eTbl[14300], iBfKa, iArc14300Ka, iArc14300Ka, gapMm, tNomMs, cf);
    afbNomMm = interpolateMv(vOcKv, a600Nom, a2700Nom, a14300Nom);

    const e600Min = anchorIncidentEnergyJCm2(eTbl[600], iBfKa, iArc600Min, iArc600Min, gapMm, wdMm, tMinMs, cf);
    const e2700Min = anchorIncidentEnergyJCm2(eTbl[2700], iBfKa, iArc2700Min, iArc2700Min, gapMm, wdMm, tMinMs, cf);
    const e14300Min = anchorIncidentEnergyJCm2(eTbl[14300], iBfKa, iArc14300Min, iArc14300Min, gapMm, wdMm, tMinMs, cf);
    eMinJCm2 = interpolateMv(vOcKv, e600Min, e2700Min, e14300Min);

    const a600Min = anchorAfbMm(eTbl[600], iBfKa, iArc600Min, iArc600Min, gapMm, tMinMs, cf);
    const a2700Min = anchorAfbMm(eTbl[2700], iBfKa, iArc2700Min, iArc2700Min, gapMm, tMinMs, cf);
    const a14300Min = anchorAfbMm(eTbl[14300], iBfKa, iArc14300Min, iArc14300Min, gapMm, tMinMs, cf);
    afbMinMm = interpolateMv(vOcKv, a600Min, a2700Min, a14300Min);

    steps.push({
      label: "Arcing current (0.6 < Voc <= 15 kV)",
      detail: `Anchors: I_arc_600 = ${round(iArc600Ka, 3)} kA, I_arc_2700 = ${round(iArc2700Ka, 3)} kA, I_arc_14300 = ${round(iArc14300Ka, 3)} kA -> interpolated at ${vOcKv} kV: I_arc = ${round(iArcNomKa, 3)} kA`,
      cite: [CITE_IARC],
    });
  }

  steps.push({
    label: "Reduced arcing current (VarCf)",
    detail: `Eq. (2) VarCf = ${round(varCf, 5)} -> I_arc_min = ${round(iArcNomKa, 3)} x (1 - 0.5 x ${round(varCf, 5)}) = ${round(iArcMinKa, 3)} kA`,
    cite: [CITE_VARCF],
  });

  const nominal: ArcFlashCaseResult = {
    arcingCurrentKa: iArcNomKa,
    arcDurationMs: tNomMs,
    incidentEnergyJCm2: eNomJCm2,
    incidentEnergyCalCm2: eNomJCm2 / JOULES_PER_CAL,
    afbMm: afbNomMm,
    afbIn: afbNomMm / MM_PER_IN,
    afbFt: afbNomMm / MM_PER_FT,
  };

  const reduced: ArcFlashCaseResult = {
    arcingCurrentKa: iArcMinKa,
    arcDurationMs: tMinMs,
    incidentEnergyJCm2: eMinJCm2,
    incidentEnergyCalCm2: eMinJCm2 / JOULES_PER_CAL,
    afbMm: afbMinMm,
    afbIn: afbMinMm / MM_PER_IN,
    afbFt: afbMinMm / MM_PER_FT,
  };

  const governingCase: "nominal" | "reduced" = reduced.incidentEnergyCalCm2 > nominal.incidentEnergyCalCm2 ? "reduced" : "nominal";
  const governing = governingCase === "reduced" ? reduced : nominal;

  steps.push({
    label: "Incident energy & AFB (100% nominal I_arc)",
    detail: `T = ${tNomMs} ms, D = ${lengthText(wdMm, "metric")} -> E = ${round(nominal.incidentEnergyCalCm2, 2)} cal/cm² (${round(nominal.incidentEnergyJCm2, 2)} J/cm²), AFB = ${lengthText(nominal.afbMm, "metric")} (${round(nominal.afbFt, 2)} ft)`,
    cite: [CITE_ENERGY, CITE_AFB],
  });
  steps.push({
    label: "Incident energy & AFB (reduced I_arc_min)",
    detail: `T_min = ${tMinMs} ms, D = ${lengthText(wdMm, "metric")} -> E_min = ${round(reduced.incidentEnergyCalCm2, 2)} cal/cm² (${round(reduced.incidentEnergyJCm2, 2)} J/cm²), AFB_min = ${lengthText(reduced.afbMm, "metric")} (${round(reduced.afbFt, 2)} ft)`,
    cite: [CITE_ENERGY, CITE_AFB],
  });

  if (![iArcNomKa, iArcMinKa, cf, afbNomMm, afbMinMm, eNomJCm2, eMinJCm2].every(v => Number.isFinite(v) && v > 0)) {
    throw new RangeError("Check the IEEE 1584 model inputs. The solution is outside the physical range.");
  }
  // The distance exponent varies across MV anchors. The larger boundary
  // need not occur in the case with the larger energy at the worker.
  const boundaryCase = reduced.afbMm > nominal.afbMm ? "reduced" : "nominal";
  const boundary = boundaryCase === "reduced" ? reduced : nominal;
  const energy = governing.incidentEnergyCalCm2;
  const { ratingDecision, minimumArcRatingCalCm2 } = incidentEnergyRating(energy, reducedDurationAssumedSame);
  const exceeds40Cal = energy > 40;
  const limitCalCm2 = input.max_incident_energy_cal_cm2 ?? null;
  const projectLimitStatus: ArcFlashProjectStatus = limitCalCm2 === null ? "not_set"
    : energy > limitCalCm2 ? "exceeded" : reducedDurationAssumedSame ? "verify_reduced_duration" : "within";
  const ratingText = ratingDecision === "verify_reduced_duration" ? "Verify reduced-current clearing time before selecting a rating."
    : ratingDecision === "assess_task" ? "Below 1.2 cal/cm². Assess task-specific protection."
    : `Use an arc rating of at least ${minimumArcRatingCalCm2} cal/cm² for this exposure.`;
  steps.push({
    label: "Incident energy method at the working distance",
    detail: `${governingCase} energy at ${lengthText(wdMm, "metric")}. Largest boundary from the ${boundaryCase} case: ${lengthText(Math.ceil(boundary.afbMm), "metric")}. ${ratingText} Assess task and shock hazards separately.`,
    cite: [CITE_ENERGY, CITE_AFB, CITE_NFPA70E],
  });

  // Explicit engineering warnings and scope notices
  if (reducedDurationAssumedSame) {
    issues.push({
      severity: "warning",
      message: `reduced_arc_duration_ms was not separately provided; reduced arcing current I_arc_min (${round(iArcMinKa, 3)} kA) was evaluated at arc_duration_ms (${tNomMs} ms). Verify upstream OCPD time-current curve (TCC) clearing time at I_arc_min per IEEE 1584-2018 §4.5.`,
      cite: [CITE_VARCF],
    });
  }
  if (tNomMs > 2000 || tMinMs > 2000) {
    issues.push({
      severity: "warning",
      message: `Arc duration exceeds 2000 ms (2 s). Per IEEE Std 1584-2018 §6.9.1, confirm whether a 2-second egress cutoff is justified by unobstructed escape or whether longer exposure applies.`,
      cite: [CITE_CUTOFF],
    });
  }
  if (enclosure.heightCapped || enclosure.widthCapped) {
    issues.push({
      severity: "info",
      message: `Enclosure dimensions exceeding 1244.6 mm (49 in) were capped at 1244.6 mm per IEEE Std 1584-2018 Table 6.`,
      cite: [CITE_CF],
    });
  }
  if (geometry.gapSource === "table_8_default" || geometry.workingDistanceSource === "table_8_default" || geometry.enclosureSource === "table_8_default") {
    const defaulted = [
      ...(geometry.gapSource === "table_8_default" ? [`gap=${lengthText(gapMm, "metric")}`] : []),
      ...(geometry.workingDistanceSource === "table_8_default" ? [`working_distance=${lengthText(wdMm, "metric")}`] : []),
      ...(geometry.enclosureSource === "table_8_default"
        ? [`enclosure=${lengthText(enclosure.heightMm ?? 0, "metric")} x ${lengthText(enclosure.widthMm ?? 0, "metric")} x ${lengthText(enclosure.depthMm ?? 0, "metric")}`]
        : []),
    ];
    issues.push({
      severity: "info",
      message: `IEEE Std 1584-2018 Table 8 typical defaults applied from equipment_class="${input.equipment_class}": ${defaulted.join(", ")}. Confirm against actual equipment drawings.`,
      cite: [CITE_TABLE8],
    });
  }
  if (vOcKv <= 0.24) {
    const transformer = input.transformer_kva === undefined ? "" : `, ${input.transformer_kva} kVA transformer`;
    issues.push({
      severity: "info",
      message: `At ${Math.round(vOcKv * 1000)} V and ${input.i_bf_ka} kA available fault current${transformer}, assess whether the arc can be sustained. Transformer size alone does not exclude an arc hazard.`,
      cite: [CITE_SCOPE],
    });
  }
  if (exceeds40Cal) {
    issues.push({
      severity: "warning",
      message: "High incident energy above 40 cal/cm². Review de-energization and engineering controls. A thermal rating alone cannot address blast or shock hazards.",
      cite: [CITE_ENERGY],
    });
  }
  if (projectLimitStatus === "exceeded") {
    issues.push({
      severity: "warning",
      message: `Calculated incident energy exceeds the specified project limit of ${limitCalCm2} cal/cm².`,
      cite: [CITE_ENERGY],
    });
  }

  const values: CalcValue[] = [
    { key: "i_arc_ka", label: "Nominal arcing current I_arc", value: round(nominal.arcingCurrentKa, 3), unit: "kA", cite: [CITE_IARC] },
    { key: "var_cf", label: "Arcing current variation factor VarCf", value: round(varCf, 5), unit: "ratio", cite: [CITE_VARCF] },
    { key: "i_arc_min_ka", label: "Reduced arcing current I_arc_min", value: round(reduced.arcingCurrentKa, 3), unit: "kA", cite: [CITE_VARCF] },
    { key: "enclosure_cf", label: "Enclosure size correction factor CF", value: round(cf, 4), unit: "ratio", cite: [CITE_CF] },
    { key: "nominal_incident_energy_cal_cm2", label: "Nominal incident energy (cal/cm²)", value: round(nominal.incidentEnergyCalCm2, 2), unit: null, cite: [CITE_ENERGY] },
    { key: "nominal_afb_mm", label: "Nominal arc-flash boundary", value: Math.ceil(nominal.afbMm), unit: "mm", cite: [CITE_AFB] },
    { key: "reduced_incident_energy_cal_cm2", label: "Reduced-current incident energy (cal/cm²)", value: round(reduced.incidentEnergyCalCm2, 2), unit: null, cite: [CITE_ENERGY, CITE_VARCF] },
    { key: "reduced_afb_mm", label: "Reduced-current arc-flash boundary", value: Math.ceil(reduced.afbMm), unit: "mm", cite: [CITE_AFB, CITE_VARCF] },
    { key: "governing_case", label: "Governing arcing current case", value: governingCase, unit: null, cite: [CITE_VARCF, CITE_ENERGY] },
    { key: "incident_energy_cal_cm2", label: "Governing incident energy (cal/cm²)", value: round(governing.incidentEnergyCalCm2, 2), unit: null, cite: [CITE_ENERGY] },
    { key: "incident_energy_j_cm2", label: "Governing incident energy (J/cm²)", value: round(governing.incidentEnergyJCm2, 2), unit: null, cite: [CITE_ENERGY] },
    { key: "boundary_case", label: "Largest arc-flash boundary case", value: boundaryCase, unit: null, cite: [CITE_AFB] },
    { key: "afb_mm", label: "Largest arc-flash boundary (mm)", value: Math.ceil(boundary.afbMm), unit: "mm", cite: [CITE_AFB] },
    { key: "afb_in", label: "Largest arc-flash boundary (in)", value: Math.ceil(boundary.afbIn * 10) / 10, unit: "in", cite: [CITE_AFB] },
    { key: "afb_ft", label: "Largest arc-flash boundary (ft)", value: Math.ceil(boundary.afbFt * 100) / 100, unit: "ft", cite: [CITE_AFB] },
    { key: "rating_decision", label: ratingText, value: ratingDecision, unit: null, cite: [CITE_NFPA70E] },
    { key: "exceeds_40_cal", label: "Incident energy above 40 cal/cm²", value: exceeds40Cal, unit: null, cite: [CITE_ENERGY] },
    { key: "project_limit_status", label: limitCalCm2 === null ? "No project limit supplied" : `Project limit ${limitCalCm2} cal/cm²`, value: projectLimitStatus, unit: null, cite: [CITE_ENERGY] },
  ];
  if (minimumArcRatingCalCm2 !== null) {
    values.push({ key: "minimum_arc_rating_cal_cm2", label: "Minimum thermal arc rating (cal/cm²)", value: minimumArcRatingCalCm2, unit: null, cite: [CITE_NFPA70E] });
  }

  return {
    values,
    steps,
    issues,
    detail: {
      equipmentLabel: input.equipment_label ?? null,
      equipmentClass: input.equipment_class ?? null,
      vOcKv,
      iBfKa,
      electrodeConfig: config,
      gapMm,
      gapSource: geometry.gapSource,
      workingDistanceMm: wdMm,
      workingDistanceSource: geometry.workingDistanceSource,
      enclosure,
      iArc600Ka,
      iArc2700Ka,
      iArc14300Ka,
      varCf,
      reducedDurationAssumedSame,
      nominal,
      reduced,
      governingCase,
      governing,
      boundaryCase,
      boundary,
      ratingDecision,
      minimumArcRatingCalCm2,
      exceeds40Cal,
      limitCalCm2,
      projectLimitStatus,
    },
  };
}
