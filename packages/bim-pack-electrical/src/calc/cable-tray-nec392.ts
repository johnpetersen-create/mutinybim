// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { CABLE_TRAY_NEC392_CALC_ID, CABLE_TRAY_NEC392_CALC_VERSION } from "./cable-tray-nec392-id";
import { CABLE_TRAY_NEC392_REFERENCES } from "./cable-tray-nec392-references";

/**
 * `electrical.cable_tray_nec392`: NFPA 70 (NEC 2023) Article 392 Cable Tray Fill,
 * Table 392.22(A) & Table 392.22(B) multi-conductor and single-conductor sizing,
 * §392.20 voltage separation barrier check, §392.80 ampacity adjustment, and
 * NEMA VE 1 / VE 2 structural working load class & support span selection.
 */

export { CABLE_TRAY_NEC392_CALC_ID, CABLE_TRAY_NEC392_CALC_VERSION, CABLE_TRAY_NEC392_SHEET_ID } from "./cable-tray-nec392-id";

export const CABLE_TRAY_TYPES = [
  "ladder",
  "ventilated_trough",
  "solid_bottom",
  "ventilated_channel",
] as const;
export type CableTrayType = (typeof CABLE_TRAY_TYPES)[number];

export const CABLE_TRAY_TYPE_LABELS: Readonly<Record<CableTrayType, string>> = {
  ladder: "Ladder",
  ventilated_trough: "Ventilated Trough",
  solid_bottom: "Solid Bottom",
  ventilated_channel: "Ventilated Channel",
};

export const CABLE_TRAY_CATEGORIES = [
  "multiconductor_4_0_and_larger",
  "multiconductor_smaller_than_4_0",
  "control_signal",
  "single_conductor_1_0_to_4_0",
  "single_conductor_250_to_900_kcmil",
  "single_conductor_1000_kcmil_and_larger",
] as const;
export type CableTrayCategory = (typeof CABLE_TRAY_CATEGORIES)[number];

export const CABLE_TRAY_CATEGORY_LABELS: Readonly<Record<CableTrayCategory, string>> = {
  multiconductor_4_0_and_larger: "Multiconductor >= 4/0 AWG",
  multiconductor_smaller_than_4_0: "Multiconductor < 4/0 AWG",
  control_signal: "Control / Signal",
  single_conductor_1_0_to_4_0: "Single Conductor 1/0-4/0 AWG",
  single_conductor_250_to_900_kcmil: "Single Conductor 250-900 kcmil",
  single_conductor_1000_kcmil_and_larger: "Single Conductor >= 1000 kcmil",
};

export const CABLE_VOLTAGE_CLASSES = [
  "power_600v",
  "mv_over_2000v",
  "control_signal",
] as const;
export type CableVoltageClass = (typeof CABLE_VOLTAGE_CLASSES)[number];

export const CABLE_VOLTAGE_CLASS_LABELS: Readonly<Record<CableVoltageClass, string>> = {
  power_600v: "Power <= 600V",
  mv_over_2000v: "Medium Voltage > 2000V",
  control_signal: "Control / Signal",
};

export const STANDARD_TRAY_WIDTHS_IN = [6, 9, 12, 18, 24, 30, 36] as const;
export const CHANNEL_TRAY_WIDTHS_IN = [3, 4, 6] as const;
export const STANDARD_TRAY_DEPTHS_IN = [3, 4, 5, 6] as const;

export const NEMA_LOAD_CLASSES = [
  "8A", "8B", "8C",
  "12A", "12B", "12C",
  "16A", "16B", "16C",
  "20A", "20B", "20C",
] as const;
export type NemaLoadClass = (typeof NEMA_LOAD_CLASSES)[number];

export const NEMA_SAFETY_FACTOR = 1.5;
export const COVERED_UNVENTILATED_DERATING = 0.95;

/** NEC 2023 Table 392.22(A) Column 1: Ladder / Ventilated Trough allowable fill area (in²) for multiconductor < 4/0 AWG. */
export const NEC_392_22_A_COL1_IN2: Readonly<Record<number, number>> = {
  6: 7.0,
  9: 10.5,
  12: 14.0,
  18: 21.0,
  24: 28.0,
  30: 35.0,
  36: 42.0,
};

/** NEC 2023 Table 392.22(A) Column 3: Solid Bottom allowable fill area (in²) for multiconductor < 4/0 AWG. */
export const NEC_392_22_A_COL3_IN2: Readonly<Record<number, number>> = {
  6: 5.5,
  9: 8.0,
  12: 11.0,
  18: 16.5,
  24: 22.0,
  30: 27.5,
  36: 33.0,
};

/** NEC 2023 Table 392.22(A)(6): Ventilated Channel allowable fill area (in²) for one cable vs more than one cable. */
export const NEC_392_22_A_CHANNEL_IN2: Readonly<Record<number, { readonly oneCable: number; readonly multiCable: number }>> = {
  3: { oneCable: 2.3, multiCable: 1.3 },
  4: { oneCable: 4.5, multiCable: 2.5 },
  6: { oneCable: 7.0, multiCable: 3.8 },
};

/** NEC 2023 Table 392.22(B) Column 1: Ladder / Ventilated Trough allowable fill area (in²) for single-conductor 250-900 kcmil. */
export const NEC_392_22_B_COL1_IN2: Readonly<Record<number, number>> = {
  6: 6.5,
  9: 9.5,
  12: 13.0,
  18: 19.5,
  24: 26.0,
  30: 32.5,
  36: 39.0,
};

/** NEMA VE 1 working load tiers (lb/ft) with 1.5 destruction safety factor. */
const NEMA_LOAD_TIERS: readonly { readonly letter: "A" | "B" | "C"; readonly workingLbPerFt: number; readonly destructionLbPerFt: number }[] = [
  { letter: "A", workingLbPerFt: 50, destructionLbPerFt: 75 },
  { letter: "B", workingLbPerFt: 75, destructionLbPerFt: 112.5 },
  { letter: "C", workingLbPerFt: 100, destructionLbPerFt: 150 },
];

const NEMA_SPANS_FT = [8, 12, 16, 20] as const;

const nec392 = (clause: string, detail: string): Citation => ({
  source: "code",
  code: "NFPA 70 (NEC)",
  edition: "2023",
  clause,
  detail,
  text: `NEC 2023 ${clause}: ${detail}`,
});

const nemaVe1 = (clause: string, detail: string): Citation => ({
  source: "code",
  code: "NEMA VE 1",
  edition: "2017",
  clause,
  detail,
  text: `NEMA VE 1 ${clause}: ${detail}`,
});

const CITE_392_22_A = nec392("Table 392.22(A)", "Allowable cable fill area for multiconductor cables in cable trays");
const CITE_392_22_A1 = nec392("§392.22(A)(1)", "Multiconductor cables 4/0 AWG and larger installed in a single layer");
const CITE_392_22_A2 = nec392("§392.22(A)(2)", "Multiconductor cables smaller than 4/0 AWG fill area limit");
const CITE_392_22_A3 = nec392("§392.22(A)(3)", "Mixed 4/0 AWG and larger with smaller than 4/0 AWG (Column 2 / Column 4 formula)");
const CITE_392_22_A4 = nec392("§392.22(A)(4)", "Solid-bottom cable tray multiconductor fill limits (90% single-layer / Col 3 / Col 4)");
const CITE_392_22_A5 = nec392("§392.22(A)(5)", "Control and/or signal cables only (50% ladder/trough or 40% solid bottom, max 6 in depth)");
const CITE_392_22_A6 = nec392("§392.22(A)(6)", "Ventilated channel cable tray allowable fill area");
const CITE_392_22_B = nec392("Table 392.22(B)", "Allowable cable fill area for single-conductor cables (1/0 AWG and larger) in ladder or ventilated trough trays");
const CITE_392_20 = nec392("§392.20(A)-(B)", "Separation and solid fixed barrier requirements for mixed voltage classes in cable trays");
const CITE_392_80 = nec392("§392.80(A)(1)-(2)", "Ampacity adjustment factors for multiconductor and single-conductor cables in cable trays");
const CITE_392_80_COVER = nec392("§392.80(A)(1)(c)", "0.95 ampacity multiplier for cable trays continuously covered > 6 ft with solid unventilated covers");
const CITE_NEMA_VE1 = nemaVe1("Table 3-1 & §4.8", "Metal cable tray working load classes (8A-20C: 50/75/100 lb/ft working load, 1.5 safety factor)");

export class CableTrayNec392InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CableTrayNec392InputError";
  }
}

export const cableTrayCableEntrySchema = z
  .object({
    label: z.string().trim().min(1).max(160).describe("Cable description or circuit/feeder tag."),
    cable_category: z.enum(CABLE_TRAY_CATEGORIES).describe("NEC 392.22 cable category."),
    count: z.number().int().min(1).max(2000).describe("Number of cables of this type in the tray."),
    outer_diameter_in: z.number().positive().max(12).optional().describe("Overall cable outer diameter in inches."),
    cross_section_in2: z.number().positive().max(120).optional().describe("Cable cross-sectional area in square inches."),
    weight_lb_per_ft: z.number().min(0).max(200).describe("Cable weight per linear foot (lb/ft)."),
    voltage_class: z.enum(CABLE_VOLTAGE_CLASSES).optional().describe("Voltage class for NEC 392.20 separation check."),
  })
  .strict()
  .refine(
    (c) => c.outer_diameter_in !== undefined || c.cross_section_in2 !== undefined,
    "Each cable entry must specify outer_diameter_in or cross_section_in2.",
  );

export const cableTrayNec392InputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional().describe("Optional cable tray designation (e.g. CT-1)."),
    tray_type: z.enum(CABLE_TRAY_TYPES).describe("Cable tray construction type per NEC 392.22."),
    tray_width_in: z.number().positive().max(36).optional().describe("Inside tray width in inches (6, 9, 12, 18, 24, 30, 36 for ladder/trough/solid bottom; 3, 4, 6 for ventilated channel). Omit to auto-size."),
    tray_depth_in: z.number().positive().max(12).default(4).describe("Inside load depth in inches (standard 3, 4, 5, 6 in; capped at 6 in per NEC 392.22(A)(5))."),
    covered_unventilated: z.boolean().default(false).describe("True if tray is continuously covered > 6 ft with solid unventilated cover (NEC 392.80 0.95 derating)."),
    maintained_spacing: z.boolean().default(false).describe("True if installed in a single layer with maintained spacing >= 1 cable diameter (NEC 392.80(A)(1)(b)/(2)(c))."),
    barrier_installed: z.boolean().optional().describe("Whether a solid fixed barrier is installed when mixing voltage classes per NEC 392.20(A)/(B)."),
    future_spare_pct: z.number().min(0).max(80).default(20).describe("Design spare fill reserve percentage (default 20%)."),
    support_span_ft: z.number().positive().max(40).default(12).describe("Support span between hangers/trapezes in feet (standard NEMA VE 1 spans: 8, 12, 16, 20 ft)."),
    specified_nema_load_class: z.enum(NEMA_LOAD_CLASSES).optional().describe("Optional specified NEMA VE 1 tray load class to verify against."),
    cables: z.array(cableTrayCableEntrySchema).min(1).max(200).describe("Cables routed in this cable tray."),
  })
  .strict();

export type CableTrayCableEntryInput = z.input<typeof cableTrayCableEntrySchema>;
export type CableTrayNec392Input = z.input<typeof cableTrayNec392InputSchema>;
export type CableTrayNec392ParsedInput = z.output<typeof cableTrayNec392InputSchema>;

export type CableTrayFillRuleId =
  | "nec_392_22_a_1_single_layer_4_0_plus"
  | "nec_392_22_a_2_area_smaller_than_4_0"
  | "nec_392_22_a_3_mixed_col2_col4"
  | "nec_392_22_a_5_control_signal_only"
  | "nec_392_22_a_6_ventilated_channel"
  | "nec_392_22_b_1_a_single_1000_plus"
  | "nec_392_22_b_1_b_single_250_to_900"
  | "nec_392_22_b_1_c_single_mixed_col2"
  | "nec_392_22_b_1_d_single_1_0_to_4_0"
  | "nec_392_22_combined_conservative";

export interface CableTrayCableBreakdown {
  readonly label: string;
  readonly cableCategory: CableTrayCategory;
  readonly categoryLabel: string;
  readonly voltageClass: CableVoltageClass;
  readonly count: number;
  readonly outerDiameterIn: number;
  readonly areaPerCableIn2: number;
  readonly totalDiameterIn: number;
  readonly totalAreaIn2: number;
  readonly weightPerCableLbPerFt: number;
  readonly totalWeightLbPerFt: number;
}

export interface CableTrayFillEvaluation {
  readonly trayWidthIn: number;
  readonly ruleId: CableTrayFillRuleId;
  readonly ruleLabel: string;
  readonly ruleClause: string;
  readonly formulaSummary: string;
  readonly trayTypePermitted: boolean;
  readonly sumLargeDiametersIn: number;
  readonly allowableDiameterLimitIn: number | null;
  readonly sumSmallAreaIn2: number;
  readonly totalCableAreaIn2: number;
  readonly allowableAreaIn2: number | null;
  readonly remainingAllowableAreaIn2: number | null;
  readonly effectiveCombinedAreaIn2: number | null;
  readonly diameterDeductionFactor: number | null;
  readonly diameterFillRatio: number;
  readonly areaFillRatio: number;
  readonly fillRatio: number;
  readonly fillUtilizationPct: number;
  readonly spareCapacityPct: number;
  readonly fillOk: boolean;
  readonly spareCapacityOk: boolean;
}

export interface CableTrayAmpacityDetail {
  readonly baseFactor: number;
  readonly coverDeratingFactor: number;
  readonly adjustmentFactor: number;
  readonly coveredUnventilated: boolean;
  readonly maintainedSpacing: boolean;
  readonly basis: string;
  readonly clause: string;
}

export interface CableTrayVoltageSeparationDetail {
  readonly voltageClassesPresent: readonly CableVoltageClass[];
  readonly barrierRequired: boolean;
  readonly barrierInstalled: boolean | null;
  readonly voltageSeparationOk: boolean;
  readonly advisory: string;
  readonly clause: string;
}

export interface CableTrayStructuralDetail {
  readonly supportSpanFt: number;
  readonly totalCableWeightLbPerFt: number;
  readonly requiredSpanClassFt: number | null;
  readonly requiredNemaLoadClass: NemaLoadClass | null;
  readonly requiredWorkingLoadLbPerFt: number | null;
  readonly requiredDestructionLoadLbPerFt: number | null;
  readonly specifiedNemaLoadClass: NemaLoadClass | null;
  readonly specifiedWorkingLoadLbPerFt: number | null;
  readonly safetyFactor: number;
  readonly loadUtilizationPct: number | null;
  readonly structuralLoadOk: boolean;
  readonly advisory: string;
}

export interface CableTrayNec392Detail {
  readonly mark: string | null;
  readonly trayType: CableTrayType;
  readonly trayTypeLabel: string;
  readonly trayWidthIn: number;
  readonly trayWidthAutoSized: boolean;
  readonly trayDepthIn: number;
  readonly effectiveDepthIn: number;
  readonly futureSparePct: number;
  readonly totalCableCount: number;
  readonly cables: readonly CableTrayCableBreakdown[];
  readonly fill: CableTrayFillEvaluation;
  readonly recommendedTrayWidthIn: number | null;
  readonly ampacity: CableTrayAmpacityDetail;
  readonly voltageSeparation: CableTrayVoltageSeparationDetail;
  readonly structural: CableTrayStructuralDetail;
  readonly compliance: {
    readonly fillOk: boolean;
    readonly spareCapacityOk: boolean;
    readonly voltageSeparationOk: boolean;
    readonly structuralLoadOk: boolean;
    readonly overallPass: boolean;
  };
  readonly status: "PASS" | "FAIL";
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

function isSingleConductorCategory(cat: CableTrayCategory): boolean {
  return (
    cat === "single_conductor_1_0_to_4_0" ||
    cat === "single_conductor_250_to_900_kcmil" ||
    cat === "single_conductor_1000_kcmil_and_larger"
  );
}

function isMulticonductorCategory(cat: CableTrayCategory): boolean {
  return !isSingleConductorCategory(cat);
}

function validWidthsForTray(trayType: CableTrayType): readonly number[] {
  return trayType === "ventilated_channel" ? CHANNEL_TRAY_WIDTHS_IN : STANDARD_TRAY_WIDTHS_IN;
}

function parseNemaClass(code: NemaLoadClass): { readonly spanFt: number; readonly letter: "A" | "B" | "C"; readonly workingLbPerFt: number } {
  const match = /^(8|12|16|20)(A|B|C)$/.exec(code);
  if (!match) throw new CableTrayNec392InputError(`Unrecognized NEMA VE 1 load class "${code}".`);
  const spanFt = Number(match[1]);
  const letter = match[2] as "A" | "B" | "C";
  const tier = NEMA_LOAD_TIERS.find((t) => t.letter === letter);
  if (!tier) throw new CableTrayNec392InputError(`Unrecognized NEMA VE 1 load class "${code}".`);
  return { spanFt, letter, workingLbPerFt: tier.workingLbPerFt };
}

function normalizeCables(cables: CableTrayNec392ParsedInput["cables"]): readonly CableTrayCableBreakdown[] {
  return cables.map((c) => {
    const areaPerCableIn2 =
      c.cross_section_in2 !== undefined
        ? c.cross_section_in2
        : (Math.PI / 4) * (c.outer_diameter_in as number) * (c.outer_diameter_in as number);
    const outerDiameterIn =
      c.outer_diameter_in !== undefined
        ? c.outer_diameter_in
        : Math.sqrt((4 * areaPerCableIn2) / Math.PI);
    const voltageClass: CableVoltageClass =
      c.voltage_class ?? (c.cable_category === "control_signal" ? "control_signal" : "power_600v");
    return {
      label: c.label,
      cableCategory: c.cable_category,
      categoryLabel: CABLE_TRAY_CATEGORY_LABELS[c.cable_category],
      voltageClass,
      count: c.count,
      outerDiameterIn,
      areaPerCableIn2,
      totalDiameterIn: c.count * outerDiameterIn,
      totalAreaIn2: c.count * areaPerCableIn2,
      weightPerCableLbPerFt: c.weight_lb_per_ft,
      totalWeightLbPerFt: c.count * c.weight_lb_per_ft,
    };
  });
}

function evaluateFillAtWidth(
  trayType: CableTrayType,
  trayWidthIn: number,
  trayDepthIn: number,
  futureSparePct: number,
  cables: readonly CableTrayCableBreakdown[],
): CableTrayFillEvaluation {
  const effectiveDepthIn = Math.min(trayDepthIn, 6);
  const totalCount = cables.reduce((s, c) => s + c.count, 0);
  const totalAreaIn2 = cables.reduce((s, c) => s + c.totalAreaIn2, 0);

  const hasSingle = cables.some((c) => isSingleConductorCategory(c.cableCategory));
  const hasMulti = cables.some((c) => isMulticonductorCategory(c.cableCategory));

  const hasMc40Plus = cables.some((c) => c.cableCategory === "multiconductor_4_0_and_larger");
  const hasMcSmall = cables.some((c) => c.cableCategory === "multiconductor_smaller_than_4_0");
  const hasControl = cables.some((c) => c.cableCategory === "control_signal");

  const hasSc1000Plus = cables.some((c) => c.cableCategory === "single_conductor_1000_kcmil_and_larger");
  const hasSc250to900 = cables.some((c) => c.cableCategory === "single_conductor_250_to_900_kcmil");
  const hasSc10to40 = cables.some((c) => c.cableCategory === "single_conductor_1_0_to_4_0");

  const maxAllowedRatioWithSpare = 1 - futureSparePct / 100;

  // Ventilated channel cable tray (NEC 392.22(A)(6))
  if (trayType === "ventilated_channel") {
    const channelLimit = NEC_392_22_A_CHANNEL_IN2[trayWidthIn];
    if (!channelLimit) {
      throw new CableTrayNec392InputError(
        `NEC 392.22(A)(6) ventilated channel trays are listed for inside widths 3, 4, or 6 in (got ${trayWidthIn} in).`,
      );
    }
    const trayTypePermitted = !hasSingle;
    const allowIn2 = totalCount === 1 ? channelLimit.oneCable : channelLimit.multiCable;
    const areaFillRatio = totalAreaIn2 / allowIn2;
    const fillRatio = areaFillRatio;
    const fillUtilizationPct = fillRatio * 100;
    const spareCapacityPct = (1 - fillRatio) * 100;
    const fillOk = trayTypePermitted && fillRatio <= 1 + 1e-9;
    const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
    return {
      trayWidthIn,
      ruleId: "nec_392_22_a_6_ventilated_channel",
      ruleLabel: "Ventilated channel multiconductor fill",
      ruleClause: "NEC 392.22(A)(6)",
      formulaSummary: `Sum(A) = ${round(totalAreaIn2, 3)} in2 <= ${allowIn2.toFixed(1)} in2 (${totalCount === 1 ? "single cable" : "multiple cables"})`,
      trayTypePermitted,
      sumLargeDiametersIn: 0,
      allowableDiameterLimitIn: null,
      sumSmallAreaIn2: totalAreaIn2,
      totalCableAreaIn2: totalAreaIn2,
      allowableAreaIn2: allowIn2,
      remainingAllowableAreaIn2: allowIn2,
      effectiveCombinedAreaIn2: totalAreaIn2,
      diameterDeductionFactor: null,
      diameterFillRatio: 0,
      areaFillRatio,
      fillRatio,
      fillUtilizationPct,
      spareCapacityPct,
      fillOk,
      spareCapacityOk,
    };
  }

  // Standard widths for ladder, ventilated_trough, solid_bottom
  const col1A = NEC_392_22_A_COL1_IN2[trayWidthIn];
  const col3A = NEC_392_22_A_COL3_IN2[trayWidthIn];
  const col1B = NEC_392_22_B_COL1_IN2[trayWidthIn];
  if (col1A === undefined || col3A === undefined || col1B === undefined) {
    throw new CableTrayNec392InputError(
      `NEC Table 392.22 standard widths for ${CABLE_TRAY_TYPE_LABELS[trayType]} trays are 6, 9, 12, 18, 24, 30, or 36 in (got ${trayWidthIn} in).`,
    );
  }

  const isSolidBottom = trayType === "solid_bottom";

  // Pure Multiconductor cases (NEC 392.22(A))
  if (hasMulti && !hasSingle) {
    // Case 4: Control & signal cables ONLY (NEC 392.22(A)(5) / 392.22(A)(4)(d))
    if (hasControl && !hasMc40Plus && !hasMcSmall) {
      const fraction = isSolidBottom ? 0.4 : 0.5;
      const allowIn2 = fraction * trayWidthIn * effectiveDepthIn;
      const areaFillRatio = totalAreaIn2 / allowIn2;
      const fillRatio = areaFillRatio;
      const fillUtilizationPct = fillRatio * 100;
      const spareCapacityPct = (1 - fillRatio) * 100;
      const fillOk = fillRatio <= 1 + 1e-9;
      const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
      return {
        trayWidthIn,
        ruleId: "nec_392_22_a_5_control_signal_only",
        ruleLabel: isSolidBottom ? "Solid-bottom control/signal only (40%)" : "Ladder/trough control/signal only (50%)",
        ruleClause: isSolidBottom ? "NEC 392.22(A)(4)(d) & (A)(5)" : "NEC 392.22(A)(5)",
        formulaSummary: `Sum(A) = ${round(totalAreaIn2, 3)} in2 <= ${Math.round(fraction * 100)}% x ${trayWidthIn} x ${effectiveDepthIn} = ${round(allowIn2, 2)} in2`,
        trayTypePermitted: true,
        sumLargeDiametersIn: 0,
        allowableDiameterLimitIn: null,
        sumSmallAreaIn2: totalAreaIn2,
        totalCableAreaIn2: totalAreaIn2,
        allowableAreaIn2: allowIn2,
        remainingAllowableAreaIn2: allowIn2,
        effectiveCombinedAreaIn2: totalAreaIn2,
        diameterDeductionFactor: null,
        diameterFillRatio: 0,
        areaFillRatio,
        fillRatio,
        fillUtilizationPct,
        spareCapacityPct,
        fillOk,
        spareCapacityOk,
      };
    }

    // Case 1: All 4/0 AWG and larger (NEC 392.22(A)(1) or 392.22(A)(4)(a))
    if (hasMc40Plus && !hasMcSmall && !hasControl) {
      const sumD = cables.reduce((s, c) => s + c.totalDiameterIn, 0);
      const allowWidth = isSolidBottom ? 0.9 * trayWidthIn : trayWidthIn;
      const diameterFillRatio = sumD / allowWidth;
      const fillRatio = diameterFillRatio;
      const fillUtilizationPct = fillRatio * 100;
      const spareCapacityPct = (1 - fillRatio) * 100;
      const fillOk = fillRatio <= 1 + 1e-9;
      const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
      return {
        trayWidthIn,
        ruleId: "nec_392_22_a_1_single_layer_4_0_plus",
        ruleLabel: isSolidBottom ? "Solid-bottom >=4/0 AWG single layer (90% W)" : "Ladder/trough >=4/0 AWG single layer",
        ruleClause: isSolidBottom ? "NEC 392.22(A)(4)(a)" : "NEC 392.22(A)(1)",
        formulaSummary: `Sum(D) = ${round(sumD, 3)} in <= ${round(allowWidth, 2)} in (${isSolidBottom ? "0.90 x W" : "W"})`,
        trayTypePermitted: true,
        sumLargeDiametersIn: sumD,
        allowableDiameterLimitIn: allowWidth,
        sumSmallAreaIn2: 0,
        totalCableAreaIn2: totalAreaIn2,
        allowableAreaIn2: null,
        remainingAllowableAreaIn2: null,
        effectiveCombinedAreaIn2: null,
        diameterDeductionFactor: null,
        diameterFillRatio,
        areaFillRatio: 0,
        fillRatio,
        fillUtilizationPct,
        spareCapacityPct,
        fillOk,
        spareCapacityOk,
      };
    }

    // Case 2: All smaller than 4/0 AWG (including control/signal mixed with <4/0 power) (NEC 392.22(A)(2) or 392.22(A)(4)(b))
    if (!hasMc40Plus) {
      const allowIn2 = isSolidBottom ? col3A : col1A;
      const areaFillRatio = totalAreaIn2 / allowIn2;
      const fillRatio = areaFillRatio;
      const fillUtilizationPct = fillRatio * 100;
      const spareCapacityPct = (1 - fillRatio) * 100;
      const fillOk = fillRatio <= 1 + 1e-9;
      const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
      return {
        trayWidthIn,
        ruleId: "nec_392_22_a_2_area_smaller_than_4_0",
        ruleLabel: isSolidBottom ? "Solid-bottom <4/0 AWG area (Col 3)" : "Ladder/trough <4/0 AWG area (Col 1)",
        ruleClause: isSolidBottom ? "NEC Table 392.22(A) Col 3" : "NEC Table 392.22(A) Col 1",
        formulaSummary: `Sum(A) = ${round(totalAreaIn2, 3)} in2 <= ${allowIn2.toFixed(1)} in2`,
        trayTypePermitted: true,
        sumLargeDiametersIn: 0,
        allowableDiameterLimitIn: null,
        sumSmallAreaIn2: totalAreaIn2,
        totalCableAreaIn2: totalAreaIn2,
        allowableAreaIn2: allowIn2,
        remainingAllowableAreaIn2: allowIn2,
        effectiveCombinedAreaIn2: totalAreaIn2,
        diameterDeductionFactor: null,
        diameterFillRatio: 0,
        areaFillRatio,
        fillRatio,
        fillUtilizationPct,
        spareCapacityPct,
        fillOk,
        spareCapacityOk,
      };
    }

    // Case 3: Mixed 4/0+ and <4/0 (incl. control/signal) (NEC 392.22(A)(3) Col 2 or 392.22(A)(4)(c) Col 4)
    const sumLargeD = cables
      .filter((c) => c.cableCategory === "multiconductor_4_0_and_larger")
      .reduce((s, c) => s + c.totalDiameterIn, 0);
    const sumSmallA = cables
      .filter((c) => c.cableCategory !== "multiconductor_4_0_and_larger")
      .reduce((s, c) => s + c.totalAreaIn2, 0);
    const baseAllowIn2 = isSolidBottom ? col3A : col1A;
    const kFactor = isSolidBottom ? 1.0 : 1.2;
    const allowWidth = isSolidBottom ? 0.9 * trayWidthIn : trayWidthIn;
    const remainingAllowIn2 = baseAllowIn2 - kFactor * sumLargeD;
    const effectiveCombinedAreaIn2 = sumSmallA + kFactor * sumLargeD;
    const diameterFillRatio = sumLargeD / allowWidth;
    const areaFillRatio = effectiveCombinedAreaIn2 / baseAllowIn2;
    const fillRatio = Math.max(diameterFillRatio, areaFillRatio);
    const fillUtilizationPct = fillRatio * 100;
    const spareCapacityPct = (1 - fillRatio) * 100;
    const fillOk = sumLargeD <= allowWidth + 1e-9 && sumSmallA <= remainingAllowIn2 + 1e-9;
    const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
    return {
      trayWidthIn,
      ruleId: "nec_392_22_a_3_mixed_col2_col4",
      ruleLabel: isSolidBottom ? "Solid-bottom mixed >=4/0 & <4/0 (Col 4)" : "Ladder/trough mixed >=4/0 & <4/0 (Col 2)",
      ruleClause: isSolidBottom ? "NEC Table 392.22(A) Col 4" : "NEC Table 392.22(A) Col 2",
      formulaSummary: `Sum(A<4/0) = ${round(sumSmallA, 3)} in2 <= ${baseAllowIn2.toFixed(1)} - ${kFactor.toFixed(1)} x ${round(sumLargeD, 2)} = ${round(remainingAllowIn2, 3)} in2; Sd = ${round(sumLargeD, 2)} <= ${round(allowWidth, 2)} in`,
      trayTypePermitted: true,
      sumLargeDiametersIn: sumLargeD,
      allowableDiameterLimitIn: allowWidth,
      sumSmallAreaIn2: sumSmallA,
      totalCableAreaIn2: totalAreaIn2,
      allowableAreaIn2: baseAllowIn2,
      remainingAllowableAreaIn2: remainingAllowIn2,
      effectiveCombinedAreaIn2,
      diameterDeductionFactor: kFactor,
      diameterFillRatio,
      areaFillRatio,
      fillRatio,
      fillUtilizationPct,
      spareCapacityPct,
      fillOk,
      spareCapacityOk,
    };
  }

  // Pure Single-Conductor cases (NEC 392.22(B) — ladder or ventilated trough ONLY)
  if (hasSingle && !hasMulti) {
    const trayTypePermitted = !isSolidBottom;

    // 1000 kcmil+ only OR 1/0-4/0 only OR mix of 1000+ & 1/0-4/0 (all single layer)
    if (!hasSc250to900) {
      const sumD = cables.reduce((s, c) => s + c.totalDiameterIn, 0);
      const allowWidth = trayWidthIn;
      const diameterFillRatio = sumD / allowWidth;
      const fillRatio = diameterFillRatio;
      const fillUtilizationPct = fillRatio * 100;
      const spareCapacityPct = (1 - fillRatio) * 100;
      const fillOk = trayTypePermitted && fillRatio <= 1 + 1e-9;
      const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
      const isOnly1000Plus = hasSc1000Plus && !hasSc10to40;
      return {
        trayWidthIn,
        ruleId: isOnly1000Plus ? "nec_392_22_b_1_a_single_1000_plus" : "nec_392_22_b_1_d_single_1_0_to_4_0",
        ruleLabel: isOnly1000Plus
          ? "Single conductor >=1000 kcmil single layer"
          : "Single conductor 1/0-4/0 AWG single layer",
        ruleClause: isOnly1000Plus ? "NEC 392.22(B)(1)(a)" : "NEC 392.22(B)(1)(d)",
        formulaSummary: `Sum(D) = ${round(sumD, 3)} in <= ${allowWidth.toFixed(1)} in`,
        trayTypePermitted,
        sumLargeDiametersIn: sumD,
        allowableDiameterLimitIn: allowWidth,
        sumSmallAreaIn2: 0,
        totalCableAreaIn2: totalAreaIn2,
        allowableAreaIn2: null,
        remainingAllowableAreaIn2: null,
        effectiveCombinedAreaIn2: null,
        diameterDeductionFactor: null,
        diameterFillRatio,
        areaFillRatio: 0,
        fillRatio,
        fillUtilizationPct,
        spareCapacityPct,
        fillOk,
        spareCapacityOk,
      };
    }

    // 250-900 kcmil ONLY (NEC 392.22(B)(1)(b) Col 1)
    if (hasSc250to900 && !hasSc1000Plus && !hasSc10to40) {
      const areaFillRatio = totalAreaIn2 / col1B;
      const fillRatio = areaFillRatio;
      const fillUtilizationPct = fillRatio * 100;
      const spareCapacityPct = (1 - fillRatio) * 100;
      const fillOk = trayTypePermitted && fillRatio <= 1 + 1e-9;
      const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
      return {
        trayWidthIn,
        ruleId: "nec_392_22_b_1_b_single_250_to_900",
        ruleLabel: "Single conductor 250-900 kcmil area (Col 1)",
        ruleClause: "NEC Table 392.22(B) Col 1",
        formulaSummary: `Sum(A) = ${round(totalAreaIn2, 3)} in2 <= ${col1B.toFixed(1)} in2`,
        trayTypePermitted,
        sumLargeDiametersIn: 0,
        allowableDiameterLimitIn: null,
        sumSmallAreaIn2: totalAreaIn2,
        totalCableAreaIn2: totalAreaIn2,
        allowableAreaIn2: col1B,
        remainingAllowableAreaIn2: col1B,
        effectiveCombinedAreaIn2: totalAreaIn2,
        diameterDeductionFactor: null,
        diameterFillRatio: 0,
        areaFillRatio,
        fillRatio,
        fillUtilizationPct,
        spareCapacityPct,
        fillOk,
        spareCapacityOk,
      };
    }

    // Mixed 1000+ (and/or 1/0-4/0 single-layer) + 250-900 kcmil (NEC 392.22(B)(1)(c) Col 2)
    const sumSingleLayerD = cables
      .filter((c) => c.cableCategory === "single_conductor_1000_kcmil_and_larger" || c.cableCategory === "single_conductor_1_0_to_4_0")
      .reduce((s, c) => s + c.totalDiameterIn, 0);
    const sum250to900A = cables
      .filter((c) => c.cableCategory === "single_conductor_250_to_900_kcmil")
      .reduce((s, c) => s + c.totalAreaIn2, 0);
    const kFactor = 1.1;
    const allowWidth = trayWidthIn;
    const remainingAllowIn2 = col1B - kFactor * sumSingleLayerD;
    const effectiveCombinedAreaIn2 = sum250to900A + kFactor * sumSingleLayerD;
    const diameterFillRatio = sumSingleLayerD / allowWidth;
    const areaFillRatio = effectiveCombinedAreaIn2 / col1B;
    const fillRatio = Math.max(diameterFillRatio, areaFillRatio);
    const fillUtilizationPct = fillRatio * 100;
    const spareCapacityPct = (1 - fillRatio) * 100;
    const fillOk = trayTypePermitted && sumSingleLayerD <= allowWidth + 1e-9 && sum250to900A <= remainingAllowIn2 + 1e-9;
    const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
    return {
      trayWidthIn,
      ruleId: "nec_392_22_b_1_c_single_mixed_col2",
      ruleLabel: "Single conductor mixed >=1000 & 250-900 kcmil (Col 2)",
      ruleClause: "NEC Table 392.22(B) Col 2",
      formulaSummary: `Sum(A250-900) = ${round(sum250to900A, 3)} in2 <= ${col1B.toFixed(1)} - 1.1 x ${round(sumSingleLayerD, 2)} = ${round(remainingAllowIn2, 3)} in2; Sd = ${round(sumSingleLayerD, 2)} <= ${allowWidth.toFixed(1)} in`,
      trayTypePermitted,
      sumLargeDiametersIn: sumSingleLayerD,
      allowableDiameterLimitIn: allowWidth,
      sumSmallAreaIn2: sum250to900A,
      totalCableAreaIn2: totalAreaIn2,
      allowableAreaIn2: col1B,
      remainingAllowableAreaIn2: remainingAllowIn2,
      effectiveCombinedAreaIn2,
      diameterDeductionFactor: kFactor,
      diameterFillRatio,
      areaFillRatio,
      fillRatio,
      fillUtilizationPct,
      spareCapacityPct,
      fillOk,
      spareCapacityOk,
    };
  }

  // Combined multiconductor + single-conductor tray (conservative envelope using stricter Table 392.22(B) base area and 1.2 deduction)
  const trayTypePermitted = !isSolidBottom;
  const sumSingleLayerD = cables
    .filter(
      (c) =>
        c.cableCategory === "multiconductor_4_0_and_larger" ||
        c.cableCategory === "single_conductor_1000_kcmil_and_larger" ||
        c.cableCategory === "single_conductor_1_0_to_4_0",
    )
    .reduce((s, c) => s + c.totalDiameterIn, 0);
  const sumAreaGroup = cables
    .filter(
      (c) =>
        c.cableCategory === "multiconductor_smaller_than_4_0" ||
        c.cableCategory === "control_signal" ||
        c.cableCategory === "single_conductor_250_to_900_kcmil",
    )
    .reduce((s, c) => s + c.totalAreaIn2, 0);
  const baseAllowIn2 = Math.min(col1A, col1B);
  const kFactor = 1.2;
  const allowWidth = trayWidthIn;
  const remainingAllowIn2 = baseAllowIn2 - kFactor * sumSingleLayerD;
  const effectiveCombinedAreaIn2 = sumAreaGroup + kFactor * sumSingleLayerD;
  const diameterFillRatio = sumSingleLayerD / allowWidth;
  const areaFillRatio = effectiveCombinedAreaIn2 / baseAllowIn2;
  const fillRatio = Math.max(diameterFillRatio, areaFillRatio);
  const fillUtilizationPct = fillRatio * 100;
  const spareCapacityPct = (1 - fillRatio) * 100;
  const fillOk = trayTypePermitted && sumSingleLayerD <= allowWidth + 1e-9 && sumAreaGroup <= remainingAllowIn2 + 1e-9;
  const spareCapacityOk = fillOk && fillRatio <= maxAllowedRatioWithSpare + 1e-9;
  return {
    trayWidthIn,
    ruleId: "nec_392_22_combined_conservative",
    ruleLabel: "Combined multiconductor & single-conductor (conservative)",
    ruleClause: "NEC Table 392.22(A) & (B)",
    formulaSummary: `Sum(A) = ${round(sumAreaGroup, 3)} in2 <= ${baseAllowIn2.toFixed(1)} - 1.2 x ${round(sumSingleLayerD, 2)} = ${round(remainingAllowIn2, 3)} in2`,
    trayTypePermitted,
    sumLargeDiametersIn: sumSingleLayerD,
    allowableDiameterLimitIn: allowWidth,
    sumSmallAreaIn2: sumAreaGroup,
    totalCableAreaIn2: totalAreaIn2,
    allowableAreaIn2: baseAllowIn2,
    remainingAllowableAreaIn2: remainingAllowIn2,
    effectiveCombinedAreaIn2,
    diameterDeductionFactor: kFactor,
    diameterFillRatio,
    areaFillRatio,
    fillRatio,
    fillUtilizationPct,
    spareCapacityPct,
    fillOk,
    spareCapacityOk,
  };
}

function evaluateAmpacity(
  trayType: CableTrayType,
  coveredUnventilated: boolean,
  maintainedSpacing: boolean,
  cables: readonly CableTrayCableBreakdown[],
): CableTrayAmpacityDetail {
  const hasSingle = cables.some((c) => isSingleConductorCategory(c.cableCategory));
  const hasSc1000Plus = cables.some((c) => c.cableCategory === "single_conductor_1000_kcmil_and_larger");
  const hasScSmallerThan1000 = cables.some(
    (c) =>
      c.cableCategory === "single_conductor_1_0_to_4_0" ||
      c.cableCategory === "single_conductor_250_to_900_kcmil",
  );
  const coverDeratingFactor = coveredUnventilated ? COVERED_UNVENTILATED_DERATING : 1.0;

  let baseFactor = 1.0;
  let basis = "Uncovered ladder/ventilated trough multiconductor cables per NEC 392.80(A)(1)(a) (Table 310.16 basis)";
  let clause = "NEC 392.80(A)(1)(a)";

  if (hasSingle) {
    if (maintainedSpacing) {
      baseFactor = 1.0;
      basis = "Single-conductor cables in single layer with >= 1 cable diameter maintained spacing (100% of Table 310.17)";
      clause = "NEC 392.80(A)(2)(c)";
    } else if (hasSc1000Plus && !hasScSmallerThan1000) {
      baseFactor = 0.75;
      basis = "Single-conductor cables >= 600 kcmil in ladder/ventilated trough (75% of Table 310.17)";
      clause = "NEC 392.80(A)(2)(a)";
    } else {
      baseFactor = 0.65;
      basis = hasSc1000Plus
        ? "Governing 65% of Table 310.17 for 1/0-500 kcmil single conductors (75% applies to >=600 kcmil per 392.80(A)(2)(a))"
        : "Single-conductor cables 1/0-500 kcmil in ladder/ventilated trough (65% of Table 310.17)";
      clause = "NEC 392.80(A)(2)(b)";
    }
  } else if (maintainedSpacing) {
    baseFactor = 1.0;
    basis = "Multiconductor cables in single layer with >= 1 cable diameter maintained spacing (NEC 392.80(A)(1)(b))";
    clause = "NEC 392.80(A)(1)(b)";
  } else if (trayType === "solid_bottom") {
    baseFactor = 0.7;
    basis = "Multiconductor cables in solid-bottom tray with reduced heat dissipation (0.70 thermal factor)";
    clause = "NEC 392.80(A)(1) / NEMA VE 2";
  }

  const adjustmentFactor = round(baseFactor * coverDeratingFactor, 4);
  if (coveredUnventilated) {
    basis = `${basis}; multiplied by 0.95 for solid unventilated cover > 6 ft (NEC 392.80(A)(1)(c))`;
    clause = `${clause} & 392.80(A)(1)(c)`;
  }

  return {
    baseFactor,
    coverDeratingFactor,
    adjustmentFactor,
    coveredUnventilated,
    maintainedSpacing,
    basis,
    clause,
  };
}

function evaluateVoltageSeparation(
  cables: readonly CableTrayCableBreakdown[],
  barrierInstalled: boolean | undefined,
): CableTrayVoltageSeparationDetail {
  const presentSet = new Set<CableVoltageClass>(cables.map((c) => c.voltageClass));
  const voltageClassesPresent = CABLE_VOLTAGE_CLASSES.filter((vc) => presentSet.has(vc));
  const hasMv = presentSet.has("mv_over_2000v");
  const hasPower600 = presentSet.has("power_600v");
  const hasControl = presentSet.has("control_signal");

  const mvMixed = hasMv && (hasPower600 || hasControl);
  const powerControlMixed = !mvMixed && hasPower600 && hasControl;
  const barrierRequired = mvMixed || powerControlMixed;

  let clause = "NEC 392.20";
  let advisory = "Single voltage class in tray; no separation barrier required.";
  if (mvMixed) {
    clause = "NEC 392.20(A)";
    advisory =
      barrierInstalled === true
        ? "Solid fixed barrier installed between MV (>2000V) and <=600V cables per NEC 392.20(A)."
        : barrierInstalled === false
          ? "NON-COMPLIANT: NEC 392.20(A) requires a solid fixed barrier between MV (>2000V) and <=600V cables."
          : "Solid fixed barrier REQUIRED between MV (>2000V) and <=600V cables per NEC 392.20(A) (unless >600V is Type MC).";
  } else if (powerControlMixed) {
    clause = "NEC 392.20(B) & 725.136";
    advisory =
      barrierInstalled === true
        ? "Solid divider barrier installed between 600V power and control/signal cables per NEC 392.20(B)."
        : barrierInstalled === false
          ? "NON-COMPLIANT: NEC 392.20(B) / 725.136 requires a solid barrier between power and Class 2/3 control/signal cables."
          : "Solid divider barrier REQUIRED between 600V power and control/signal cables per NEC 392.20(B) unless all cables are rated for highest circuit voltage.";
  }

  const voltageSeparationOk = !barrierRequired || barrierInstalled !== false;

  return {
    voltageClassesPresent,
    barrierRequired,
    barrierInstalled: barrierInstalled ?? null,
    voltageSeparationOk,
    advisory,
    clause,
  };
}

function evaluateStructuralLoad(
  supportSpanFt: number,
  totalCableWeightLbPerFt: number,
  specifiedNemaLoadClass: NemaLoadClass | undefined,
): CableTrayStructuralDetail {
  const spanClass = NEMA_SPANS_FT.find((s) => s >= supportSpanFt) ?? null;
  const requiredTier = NEMA_LOAD_TIERS.find((t) => t.workingLbPerFt >= totalCableWeightLbPerFt) ?? null;
  const requiredNemaLoadClass: NemaLoadClass | null =
    spanClass !== null && requiredTier !== null ? (`${spanClass}${requiredTier.letter}` as NemaLoadClass) : null;

  const specifiedParsed = specifiedNemaLoadClass ? parseNemaClass(specifiedNemaLoadClass) : null;

  let structuralLoadOk = true;
  let advisory = "";
  let loadUtilizationPct: number | null = null;

  if (spanClass === null) {
    structuralLoadOk = false;
    advisory = `Support span ${round(supportSpanFt, 2)} ft exceeds standard NEMA VE 1 maximum 20 ft span; reduce support spacing or use engineered heavy-duty tray.`;
  } else if (requiredTier === null) {
    structuralLoadOk = false;
    advisory = `Cable weight ${round(totalCableWeightLbPerFt, 2)} lb/ft exceeds NEMA VE 1 Class C limit (100 lb/ft working); split cables across trays or reduce span.`;
  } else if (specifiedParsed !== null) {
    loadUtilizationPct = round((totalCableWeightLbPerFt / specifiedParsed.workingLbPerFt) * 100, 2);
    const spanOk = specifiedParsed.spanFt >= supportSpanFt - 1e-9;
    const loadOk = totalCableWeightLbPerFt <= specifiedParsed.workingLbPerFt + 1e-9;
    structuralLoadOk = spanOk && loadOk;
    advisory = structuralLoadOk
      ? `Specified NEMA ${specifiedNemaLoadClass} (${specifiedParsed.workingLbPerFt} lb/ft at ${specifiedParsed.spanFt} ft) satisfies ${round(totalCableWeightLbPerFt, 2)} lb/ft at ${supportSpanFt} ft span (SF 1.5).`
      : `Specified NEMA ${specifiedNemaLoadClass} (${specifiedParsed.workingLbPerFt} lb/ft at ${specifiedParsed.spanFt} ft) is inadequate for ${round(totalCableWeightLbPerFt, 2)} lb/ft at ${supportSpanFt} ft; upgrade to NEMA ${requiredNemaLoadClass}.`;
  } else {
    loadUtilizationPct = round((totalCableWeightLbPerFt / requiredTier.workingLbPerFt) * 100, 2);
    advisory = `Requires NEMA VE 1 Class ${requiredNemaLoadClass} (${requiredTier.workingLbPerFt} lb/ft working load, ${requiredTier.destructionLbPerFt} lb/ft destruction load, SF 1.5) at ${supportSpanFt} ft span.`;
  }

  return {
    supportSpanFt,
    totalCableWeightLbPerFt,
    requiredSpanClassFt: spanClass,
    requiredNemaLoadClass,
    requiredWorkingLoadLbPerFt: requiredTier?.workingLbPerFt ?? null,
    requiredDestructionLoadLbPerFt: requiredTier?.destructionLbPerFt ?? null,
    specifiedNemaLoadClass: specifiedNemaLoadClass ?? null,
    specifiedWorkingLoadLbPerFt: specifiedParsed?.workingLbPerFt ?? null,
    safetyFactor: NEMA_SAFETY_FACTOR,
    loadUtilizationPct,
    structuralLoadOk,
    advisory,
  };
}

/**
 * Executes the NEC 2023 Article 392 & NEMA VE 1 cable tray calculation.
 */
export function runCableTrayNec392(rawInput: CableTrayNec392Input): CalcOutput<CableTrayNec392Detail> {
  const parsed = cableTrayNec392InputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new CableTrayNec392InputError(
      `Invalid cable tray input: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check inputs"}`,
    );
  }
  const input = parsed.data;
  const cables = normalizeCables(input.cables);
  const validWidths = validWidthsForTray(input.tray_type);

  // Recommend smallest standard tray width satisfying NEC fill AND future_spare_pct
  let recommendedTrayWidthIn: number | null = null;
  for (const w of validWidths) {
    const candidate = evaluateFillAtWidth(input.tray_type, w, input.tray_depth_in, input.future_spare_pct, cables);
    if (candidate.fillOk && candidate.spareCapacityOk) {
      recommendedTrayWidthIn = w;
      break;
    }
  }

  const trayWidthAutoSized = input.tray_width_in === undefined;
  const largestWidthIn = validWidths[validWidths.length - 1] ?? 36;
  const selectedWidthIn = input.tray_width_in ?? recommendedTrayWidthIn ?? largestWidthIn;
  if (!validWidths.includes(selectedWidthIn)) {
    throw new CableTrayNec392InputError(
      `Inside width ${selectedWidthIn} in is not a standard NEC 392.22 width for ${CABLE_TRAY_TYPE_LABELS[input.tray_type]} trays (${validWidths.join(", ")} in).`,
    );
  }

  const fill = evaluateFillAtWidth(input.tray_type, selectedWidthIn, input.tray_depth_in, input.future_spare_pct, cables);
  const ampacity = evaluateAmpacity(input.tray_type, input.covered_unventilated, input.maintained_spacing, cables);
  const voltageSeparation = evaluateVoltageSeparation(cables, input.barrier_installed);
  const totalCableWeightLbPerFt = cables.reduce((s, c) => s + c.totalWeightLbPerFt, 0);
  const structural = evaluateStructuralLoad(input.support_span_ft, totalCableWeightLbPerFt, input.specified_nema_load_class);

  const overallPass =
    fill.fillOk &&
    fill.spareCapacityOk &&
    voltageSeparation.voltageSeparationOk &&
    structural.structuralLoadOk;
  const status: "PASS" | "FAIL" = overallPass ? "PASS" : "FAIL";

  const warnings: string[] = [];
  const issues: CalcIssue[] = [];

  if (!fill.trayTypePermitted) {
    const msg = `NEC 392.22(B) restricts single-conductor cables (1/0 AWG and larger) to ladder or ventilated trough cable trays; ${CABLE_TRAY_TYPE_LABELS[input.tray_type]} is not permitted.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_392_22_B] });
  }
  if (fill.ruleId === "nec_392_22_combined_conservative") {
    const msg = "Tray mixes multiconductor and single-conductor cables; NEC 392.22 specifies separate tables (392.22(A) vs 392.22(B)). Evaluated conservatively — consider dedicated trays or a divider.";
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_392_22_A, CITE_392_22_B] });
  }
  if (!fill.fillOk && fill.trayTypePermitted) {
    const recNote = recommendedTrayWidthIn !== null ? ` Recommended minimum width with ${input.future_spare_pct}% spare: ${recommendedTrayWidthIn} in.` : " Exceeds maximum 36 in standard tray width; split into multiple trays.";
    const msg = `Cable fill (${round(fill.fillUtilizationPct, 2)}%) exceeds NEC ${fill.ruleClause} allowable limit for ${selectedWidthIn} in ${CABLE_TRAY_TYPE_LABELS[input.tray_type]} tray.${recNote}`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_392_22_A, CITE_392_22_B] });
  } else if (!fill.spareCapacityOk && fill.fillOk) {
    const recNote = recommendedTrayWidthIn !== null ? ` Upsize to ${recommendedTrayWidthIn} in for >= ${input.future_spare_pct}% spare.` : " Exceeds 36 in tray with requested spare reserve.";
    const msg = `Available spare capacity (${round(fill.spareCapacityPct, 2)}%) is below the ${input.future_spare_pct}% design reserve.${recNote}`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_392_22_A] });
  }
  if (voltageSeparation.barrierRequired) {
    warnings.push(voltageSeparation.advisory);
    issues.push({ severity: "warning", message: voltageSeparation.advisory, cite: [CITE_392_20] });
  }
  if (!structural.structuralLoadOk) {
    warnings.push(structural.advisory);
    issues.push({ severity: "warning", message: structural.advisory, cite: [CITE_NEMA_VE1] });
  }
  if (input.tray_depth_in > 6) {
    const msg = `Tray depth ${input.tray_depth_in} in exceeds 6 in; NEC 392.22(A)(5) caps effective depth at 6.0 in for control/signal fill.`;
    warnings.push(msg);
    issues.push({ severity: "info", message: msg, cite: [CITE_392_22_A5] });
  }

  const assumptions: string[] = [
    "Cable cross-sectional area uses catalog cross_section_in2 when supplied, otherwise pi/4 * OD^2.",
    `Design spare capacity reserve of ${input.future_spare_pct}% limits target fill to ${round(100 - input.future_spare_pct, 1)}% of NEC 392.22 allowable capacity.`,
    "NEMA VE 1 structural load class is evaluated on installed cable weight only (verify tray self-weight, ice/wind/seismic loads, and concentrated loads separately per NEMA VE 2).",
    "Conductor ampacity adjustment factor reflects NEC 392.80 tray installation basis; verify ambient temperature correction (Table 310.15(B)(1)) and termination rating (110.14(C)) separately.",
  ];

  const totalCableCount = cables.reduce((s, c) => s + c.count, 0);
  const detail: CableTrayNec392Detail = {
    mark: input.mark ?? null,
    trayType: input.tray_type,
    trayTypeLabel: CABLE_TRAY_TYPE_LABELS[input.tray_type],
    trayWidthIn: selectedWidthIn,
    trayWidthAutoSized,
    trayDepthIn: input.tray_depth_in,
    effectiveDepthIn: Math.min(input.tray_depth_in, 6),
    futureSparePct: input.future_spare_pct,
    totalCableCount,
    cables,
    fill,
    recommendedTrayWidthIn,
    ampacity,
    voltageSeparation,
    structural,
    compliance: {
      fillOk: fill.fillOk,
      spareCapacityOk: fill.spareCapacityOk,
      voltageSeparationOk: voltageSeparation.voltageSeparationOk,
      structuralLoadOk: structural.structuralLoadOk,
      overallPass,
    },
    status,
    warnings,
    assumptions,
  };

  const fillCite: Citation[] = (() => {
    switch (fill.ruleId) {
      case "nec_392_22_a_1_single_layer_4_0_plus":
        return [input.tray_type === "solid_bottom" ? CITE_392_22_A4 : CITE_392_22_A1];
      case "nec_392_22_a_2_area_smaller_than_4_0":
        return [input.tray_type === "solid_bottom" ? CITE_392_22_A4 : CITE_392_22_A2, CITE_392_22_A];
      case "nec_392_22_a_3_mixed_col2_col4":
        return [input.tray_type === "solid_bottom" ? CITE_392_22_A4 : CITE_392_22_A3, CITE_392_22_A];
      case "nec_392_22_a_5_control_signal_only":
        return [CITE_392_22_A5];
      case "nec_392_22_a_6_ventilated_channel":
        return [CITE_392_22_A6];
      default:
        return [CITE_392_22_B];
    }
  })();
  const ampCite = input.covered_unventilated ? [CITE_392_80, CITE_392_80_COVER] : [CITE_392_80];

  // All CalcValue keys are strictly alphabetical snake_case with ZERO digits.
  const values: CalcValue[] = [
    { key: "tray_width_in", label: "Tray inside width", value: selectedWidthIn, unit: "in", cite: fillCite },
    { key: "tray_depth_in", label: "Tray inside load depth", value: input.tray_depth_in, unit: "in", cite: fillCite },
    { key: "cable_count", label: "Total cables in tray", value: totalCableCount, unit: null, cite: fillCite },
    { key: "sum_large_diameters_in", label: "Sum of single-layer cable diameters (Sd)", value: round(fill.sumLargeDiametersIn, 4), unit: "in", cite: fillCite },
    { key: "allowable_diameter_limit_in", label: "Allowable single-layer width", value: fill.allowableDiameterLimitIn === null ? null : round(fill.allowableDiameterLimitIn, 3), unit: "in", cite: fillCite },
    { key: "sum_area_sqin", label: "Sum of area-governed cable cross-sections", value: round(fill.sumSmallAreaIn2, 4), unit: "in2", cite: fillCite },
    { key: "allowable_area_sqin", label: "Table allowable base fill area", value: fill.allowableAreaIn2 === null ? null : round(fill.allowableAreaIn2, 3), unit: "in2", cite: fillCite },
    { key: "remaining_allowable_area_sqin", label: "Remaining allowable area after Sd deduction", value: fill.remainingAllowableAreaIn2 === null ? null : round(fill.remainingAllowableAreaIn2, 4), unit: "in2", cite: fillCite },
    { key: "fill_utilization_pct", label: "Tray fill utilization", value: round(fill.fillUtilizationPct, 2), unit: "pct", cite: fillCite },
    { key: "spare_capacity_pct", label: "Available spare capacity", value: round(fill.spareCapacityPct, 2), unit: "pct", cite: fillCite },
    { key: "ampacity_adjustment_factor", label: "NEC 392.80 ampacity adjustment factor", value: ampacity.adjustmentFactor, unit: "ratio", cite: ampCite },
    { key: "total_cable_weight_lb_per_ft", label: "Total installed cable weight", value: round(totalCableWeightLbPerFt, 3), unit: "plf", cite: [CITE_NEMA_VE1] },
    { key: "recommended_tray_width_in", label: "Recommended tray width (incl. spare)", value: recommendedTrayWidthIn, unit: "in", cite: fillCite },
    { key: "required_nema_load_class", label: "Required NEMA VE 1 load class", value: structural.requiredNemaLoadClass, unit: null, cite: [CITE_NEMA_VE1] },
    { key: "nema_working_load_lb_per_ft", label: "NEMA VE 1 working load rating", value: structural.requiredWorkingLoadLbPerFt, unit: "plf", cite: [CITE_NEMA_VE1] },
    { key: "barrier_required", label: "Voltage separation barrier required", value: voltageSeparation.barrierRequired, unit: null, cite: [CITE_392_20] },
    { key: "fill_ok", label: "NEC 392.22 fill check", value: fill.fillOk, unit: null, cite: fillCite },
    { key: "spare_capacity_ok", label: "Future spare capacity check", value: fill.spareCapacityOk, unit: null, cite: fillCite },
    { key: "voltage_separation_ok", label: "NEC 392.20 voltage separation check", value: voltageSeparation.voltageSeparationOk, unit: null, cite: [CITE_392_20] },
    { key: "structural_load_ok", label: "NEMA VE 1 structural load & span check", value: structural.structuralLoadOk, unit: null, cite: [CITE_NEMA_VE1] },
    { key: "overall_pass", label: "Overall compliance", value: overallPass, unit: null, cite: [...fillCite, CITE_392_20, CITE_NEMA_VE1] },
    { key: "status", label: "Cable tray check status", value: status, unit: null, cite: [...fillCite, CITE_392_20, CITE_NEMA_VE1] },
  ];

  const steps: CalcStep[] = [
    {
      label: `Fill check (${fill.ruleClause})`,
      detail: `${fill.formulaSummary} -> ${round(fill.fillUtilizationPct, 2)}% fill, ${round(fill.spareCapacityPct, 2)}% spare (target >= ${input.future_spare_pct}%)${recommendedTrayWidthIn !== null ? `; recommended width ${recommendedTrayWidthIn} in` : ""}`,
      cite: fillCite,
    },
    {
      label: `Ampacity adjustment (${ampacity.clause})`,
      detail: `Base factor ${ampacity.baseFactor} x cover factor ${ampacity.coverDeratingFactor} = ${ampacity.adjustmentFactor} (${ampacity.basis})`,
      cite: ampCite,
    },
    {
      label: `Voltage separation (${voltageSeparation.clause})`,
      detail: voltageSeparation.advisory,
      cite: [CITE_392_20],
    },
    {
      label: "NEMA VE 1 load class & span",
      detail: `${round(totalCableWeightLbPerFt, 2)} lb/ft over ${input.support_span_ft} ft span -> ${structural.advisory}`,
      cite: [CITE_NEMA_VE1],
    },
  ];

  return { values, steps, issues, detail };
}

export const CABLE_TRAY_NEC392_EXAMPLE: CableTrayNec392Input = {
  mark: "CT-1",
  tray_type: "ladder",
  tray_width_in: 18,
  tray_depth_in: 4,
  covered_unventilated: false,
  future_spare_pct: 20,
  support_span_ft: 12,
  cables: [
    {
      label: "3/C 250 kcmil Cu Type TC-ER",
      cable_category: "multiconductor_4_0_and_larger",
      count: 4,
      outer_diameter_in: 1.65,
      weight_lb_per_ft: 2.95,
      voltage_class: "power_600v",
    },
    {
      label: "4/C #10 AWG Cu Type TC",
      cable_category: "multiconductor_smaller_than_4_0",
      count: 24,
      outer_diameter_in: 0.56,
      weight_lb_per_ft: 0.25,
      voltage_class: "power_600v",
    },
  ],
};

export const cableTrayNec392Calc = defineCalc({
  id: CABLE_TRAY_NEC392_CALC_ID,
  version: CABLE_TRAY_NEC392_CALC_VERSION,
  domain: "electrical",
  title: "Cable tray fill, ampacity adjustment, and NEMA VE 1 load class (NEC Article 392)",
  summary:
    "NFPA 70 (NEC 2023) Article 392 cable tray sizing: Table 392.22(A) multiconductor and Table 392.22(B) single-conductor fill rules (including Column 2 / Column 4 mixed formulas and control/signal 50%/40% rules), §392.20 voltage separation barrier check, §392.80 ampacity adjustment with 0.95 solid-cover derating, future spare capacity sizing, and NEMA VE 1 working load class (8A-20C) at the support span.",
  codeFamily: null,
  needsModel: false,
  input: cableTrayNec392InputSchema,
  example: CABLE_TRAY_NEC392_EXAMPLE,
  references: CABLE_TRAY_NEC392_REFERENCES,
  run: (input): CalcOutput<CableTrayNec392Detail | null> => {
    try {
      return runCableTrayNec392(input);
    } catch (error) {
      if (error instanceof CableTrayNec392InputError) {
        return {
          values: [],
          steps: [],
          issues: [{ severity: "error", message: error.message, cite: [CITE_392_22_A] }],
          detail: null,
        };
      }
      throw error;
    }
  },
});
