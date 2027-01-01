// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import { LIGHTNING_NFPA780_CALC_ID, LIGHTNING_NFPA780_VERSION } from "./lightning-nfpa780-id";
import { LIGHTNING_NFPA780_REFERENCES } from "./lightning-nfpa780-references";

/**
 * NFPA 780-2023 Annex L Lightning Protection System (LPS) Risk Assessment &
 * Chapter 4 Rolling-Sphere, Air Terminal & Down-Conductor Sizing calculation
 * (`electrical.lightning_nfpa780`).
 *
 * Pure deterministic calculation with exact unit conversions, explicit
 * coefficient tables, and zero silent defaults for site exposure or
 * consequence factors.
 */

/** Exact international foot in meters (NIST SP 811). */
export const M_PER_FT = 0.3048;
/** Exact conversion factor from square feet to square meters (0.3048²). */
export const FT2_TO_M2 = M_PER_FT * M_PER_FT;
/** Exact conversion factor from square meters to square kilometers (1e-6). */
export const M2_TO_KM2 = 1e-6;
/** Exact conversion factor from square feet to square kilometers. */
export const FT2_TO_KM2 = FT2_TO_M2 * M2_TO_KM2;

/** NFPA 780-2023 §L.5 base tolerable lightning frequency numerator (strikes/year). */
export const NFPA780_NC_NUMERATOR = 1.5e-3;
/** NFPA 780-2023 §4.1.1.2 Class I / Class II structure height threshold (ft). */
export const NFPA780_CLASS_II_HEIGHT_FT = 75;
/** NFPA 780-2023 §4.7.3.1 standard rolling-sphere radius (ft). */
export const NFPA780_ROLLING_SPHERE_STANDARD_FT = 150;
/** NFPA 780-2023 §7.3.2 hazardous / flammable vapor rolling-sphere radius (ft). */
export const NFPA780_ROLLING_SPHERE_HAZARDOUS_FT = 100;
/** NFPA 780-2023 §4.6.2.1 minimum air terminal tip height (in). */
export const NFPA780_MIN_AIR_TERMINAL_HEIGHT_IN = 10;
/** NFPA 780-2023 §4.8.2.4 air terminal height threshold for 25 ft spacing (in). */
export const NFPA780_TALL_AIR_TERMINAL_HEIGHT_IN = 24;
/** NFPA 780-2023 §4.8.2.4 max perimeter spacing for 10 in to <24 in air terminals (ft). */
export const NFPA780_MAX_PERIMETER_SPACING_SHORT_FT = 20;
/** NFPA 780-2023 §4.8.2.4 max perimeter spacing for >=24 in air terminals (ft). */
export const NFPA780_MAX_PERIMETER_SPACING_TALL_FT = 25;
/** NFPA 780-2023 §4.8.2.4 max mid-roof air terminal spacing (ft). */
export const NFPA780_MAX_MID_ROOF_SPACING_FT = 50;
/** NFPA 780-2023 §4.8.2.1 max air terminal setback from roof ridge/edge (ft). */
export const NFPA780_MAX_EDGE_SETBACK_FT = 2;
/** NFPA 780-2023 §4.9.10 max average perimeter down-conductor spacing (ft). */
export const NFPA780_MAX_DOWN_CONDUCTOR_SPACING_FT = 100;
/** NFPA 780-2023 §4.9.10 minimum number of down conductors for any structure. */
export const NFPA780_MIN_DOWN_CONDUCTORS = 2;

/** NFPA 780-2023 Tables 4.1.1.1.1 & 4.1.1.1.2 minimum main conductor cross-sections (cmil). */
export const NFPA780_MIN_MAIN_CONDUCTOR_CMIL = {
  class_i: { copper: 57_400, aluminum: 98_600 },
  class_ii: { copper: 115_000, aluminum: 192_000 },
} as const;

export const LOCATION_FACTOR_C1_TABLE = {
  surrounded_taller: 0.25,
  surrounded_equal: 0.5,
  isolated: 1.0,
  hilltop: 2.0,
} as const;

export const CONSTRUCTION_FACTOR_C2_TABLE = {
  steel_frame_metal_roof: 0.5,
  reinforced_concrete: 1.0,
  masonry_combustible_roof: 1.5,
  wood_frame_metal_roof: 2.0,
  wood_frame_combustible_roof: 2.5,
} as const;

export const CONTENTS_FACTOR_C3_TABLE = {
  low_value_nonflammable: 0.5,
  standard: 1.0,
  high_value_combustible: 2.0,
  exceptional_or_hazardous: 3.0,
} as const;

export const OCCUPANCY_FACTOR_C4_TABLE = {
  unoccupied: 0.5,
  normally_occupied: 1.0,
  difficult_to_evacuate: 3.0,
} as const;

export const CONSEQUENCE_FACTOR_C5_TABLE = {
  continuity_not_required: 1.0,
  continuity_required: 5.0,
  environmental_hazard: 10.0,
} as const;

export type LightningLocationClass = keyof typeof LOCATION_FACTOR_C1_TABLE;
export type LightningConstructionClass = keyof typeof CONSTRUCTION_FACTOR_C2_TABLE;
export type LightningContentsClass = keyof typeof CONTENTS_FACTOR_C3_TABLE;
export type LightningOccupancyClass = keyof typeof OCCUPANCY_FACTOR_C4_TABLE;
export type LightningConsequenceClass = keyof typeof CONSEQUENCE_FACTOR_C5_TABLE;
export type LightningSystemClass = "class_i" | "class_ii";
export type LightningConductorMaterial = "copper" | "aluminum";

const LOCATION_CLASSES = ["surrounded_taller", "surrounded_equal", "isolated", "hilltop"] as const;
const CONSTRUCTION_CLASSES = [
  "steel_frame_metal_roof",
  "reinforced_concrete",
  "masonry_combustible_roof",
  "wood_frame_metal_roof",
  "wood_frame_combustible_roof",
] as const;
const CONTENTS_CLASSES = [
  "low_value_nonflammable",
  "standard",
  "high_value_combustible",
  "exceptional_or_hazardous",
] as const;
const OCCUPANCY_CLASSES = ["unoccupied", "normally_occupied", "difficult_to_evacuate"] as const;
const CONSEQUENCE_CLASSES = ["continuity_not_required", "continuity_required", "environmental_hazard"] as const;

const FACTOR_CONFLICT_TOL = 1e-6;
const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const lightningNfpa780InputSchema = z
  .object({
    structure_name: trimmedText(160).optional().describe("Optional building or structure name for reporting."),
    basis: trimmedText(500).optional().describe("Optional flash density map source and design assumptions note."),
    length_ft: z.number().finite().positive("Building length_ft must be > 0.").max(10_000),
    width_ft: z.number().finite().positive("Building width_ft must be > 0.").max(10_000),
    height_ft: z.number().finite().positive("Building height_ft must be > 0.").max(3_000),
    flash_density_ng: z
      .number()
      .finite()
      .positive("Ground flash density flash_density_ng must be > 0 (flashes/km²/yr).")
      .max(100, "Ground flash density flash_density_ng must be <= 100 flashes/km²/yr.")
      .describe("Local cloud-to-ground lightning flash density Ng in flashes/(km²·yr), from NFPA 780 Fig. L.2(a)/(b)."),
    location_class: z
      .enum(LOCATION_CLASSES)
      .optional()
      .describe("NFPA 780 Table L.4.2 relative location class (sets C1: surrounded_taller=0.25, surrounded_equal=0.5, isolated=1.0, hilltop=2.0)."),
    location_factor_c1: z
      .number()
      .finite()
      .min(0.25, "location_factor_c1 must be between 0.25 and 2.0 (NFPA 780 Table L.4.2).")
      .max(2.0, "location_factor_c1 must be between 0.25 and 2.0 (NFPA 780 Table L.4.2).")
      .optional()
      .describe("Explicit NFPA 780 Table L.4.2 location coefficient C1 (0.25 to 2.0)."),
    construction_class: z
      .enum(CONSTRUCTION_CLASSES)
      .optional()
      .describe("NFPA 780 Table L.5.1 construction class (sets C2: 0.5 to 2.5)."),
    construction_factor_c2: z
      .number()
      .finite()
      .min(0.5, "construction_factor_c2 must be between 0.5 and 2.5 (NFPA 780 Table L.5.1).")
      .max(2.5, "construction_factor_c2 must be between 0.5 and 2.5 (NFPA 780 Table L.5.1).")
      .optional()
      .describe("Explicit NFPA 780 Table L.5.1 construction coefficient C2 (0.5 to 2.5)."),
    contents_class: z
      .enum(CONTENTS_CLASSES)
      .optional()
      .describe("NFPA 780 Table L.5.2 structure contents class (sets C3: 0.5 to 3.0)."),
    contents_factor_c3: z
      .number()
      .finite()
      .min(0.5, "contents_factor_c3 must be between 0.5 and 3.0 (NFPA 780 Table L.5.2).")
      .max(3.0, "contents_factor_c3 must be between 0.5 and 3.0 (NFPA 780 Table L.5.2).")
      .optional()
      .describe("Explicit NFPA 780 Table L.5.2 contents coefficient C3 (0.5 to 3.0)."),
    occupancy_class: z
      .enum(OCCUPANCY_CLASSES)
      .optional()
      .describe("NFPA 780 Table L.5.3 occupancy class (sets C4: 0.5 to 3.0)."),
    occupancy_factor_c4: z
      .number()
      .finite()
      .min(0.5, "occupancy_factor_c4 must be between 0.5 and 3.0 (NFPA 780 Table L.5.3).")
      .max(3.0, "occupancy_factor_c4 must be between 0.5 and 3.0 (NFPA 780 Table L.5.3).")
      .optional()
      .describe("Explicit NFPA 780 Table L.5.3 occupancy coefficient C4 (0.5 to 3.0)."),
    consequence_class: z
      .enum(CONSEQUENCE_CLASSES)
      .optional()
      .describe("NFPA 780 Table L.5.4 lightning consequence class (sets C5: 1.0, 5.0, or 10.0)."),
    consequence_factor_c5: z
      .number()
      .finite()
      .min(1.0, "consequence_factor_c5 must be between 1.0 and 10.0 (NFPA 780 Table L.5.4).")
      .max(10.0, "consequence_factor_c5 must be between 1.0 and 10.0 (NFPA 780 Table L.5.4).")
      .optional()
      .describe("Explicit NFPA 780 Table L.5.4 lightning consequence coefficient C5 (1.0 to 10.0)."),
    hazardous_contents: z
      .boolean()
      .default(false)
      .describe("True for structures containing flammable vapors, gases, or explosives (reduces rolling-sphere radius Rs from 150 ft to 100 ft per NFPA 780 §7.3.2)."),
    lps_provided: z
      .boolean()
      .default(false)
      .describe("Whether an NFPA 780 Chapter 4 Lightning Protection System is provided on the building."),
    system_class: z
      .enum(["class_i", "class_ii"])
      .optional()
      .describe("Selected LPS protection class: class_i (structures <= 75 ft) or class_ii (required for structures > 75 ft per NFPA 780 §4.1.1.2)."),
    conductor_material: z
      .enum(["copper", "aluminum"])
      .default("copper")
      .describe("Main lightning conductor material (copper or aluminum) for NFPA 780 Tables 4.1.1.1.1 / 4.1.1.1.2 sizing."),
    conductor_size_cmil: z
      .number()
      .finite()
      .positive("conductor_size_cmil must be > 0.")
      .max(2_000_000)
      .optional()
      .describe("Provided main conductor cross-sectional area in circular mils (checked against Class I/II minimum)."),
    down_conductors_provided: z
      .number()
      .int("down_conductors_provided must be an integer.")
      .min(0, "down_conductors_provided must be >= 0.")
      .max(500)
      .optional()
      .describe("Number of perimeter down conductors provided (checked against NFPA 780 §4.9.10 minimum max(2, ceil(perimeter/100)))."),
    air_terminal_height_in: z
      .number()
      .finite()
      .positive("air_terminal_height_in must be > 0.")
      .max(240)
      .default(12)
      .describe("Air terminal tip projection height above protected surface in inches (min 10 in per §4.6.2.1; >= 24 in permits 25 ft perimeter spacing per §4.8.2.4)."),
    perimeter_terminal_spacing_ft: z
      .number()
      .finite()
      .positive("perimeter_terminal_spacing_ft must be > 0.")
      .max(500)
      .optional()
      .describe("Provided perimeter/ridge air terminal spacing in feet (max 20 ft for 10-<24 in tips, max 25 ft for >=24 in tips per §4.8.2.4)."),
    mid_roof_terminal_spacing_ft: z
      .number()
      .finite()
      .positive("mid_roof_terminal_spacing_ft must be > 0.")
      .max(500)
      .optional()
      .describe("Provided mid-roof air terminal grid spacing in feet (max 50 ft per §4.8.2.4)."),
    edge_setback_ft: z
      .number()
      .finite()
      .nonnegative("edge_setback_ft must be >= 0.")
      .max(50)
      .optional()
      .describe("Provided air terminal setback distance from roof edge/ridge/corner in feet (max 2 ft per §4.8.2.1)."),
    spd_provided: z
      .boolean()
      .optional()
      .describe("Whether NFPA 780 §4.20 Surge Protective Devices (SPDs) are provided at incoming power and signaling service entrances."),
    potential_equalization_bonded: z
      .boolean()
      .optional()
      .describe("Whether NFPA 780 §4.14 / §4.18 potential equalization bonding of grounded metallic bodies and electrical grounding electrode system is provided."),
  })
  .strict()
  .superRefine((input, ctx) => {
    const checkPair = <T extends string>(
      cls: T | undefined,
      factor: number | undefined,
      table: Readonly<Record<T, number>>,
      clsKey: string,
      factorKey: string,
      label: string,
    ) => {
      if (cls === undefined && factor === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [factorKey],
          message: `Specify ${factorKey} or ${clsKey} for ${label}.`,
        });
      } else if (cls !== undefined && factor !== undefined) {
        const expected = table[cls];
        if (Math.abs(factor - expected) > FACTOR_CONFLICT_TOL) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [factorKey],
            message: `Conflicting ${clsKey} ("${cls}" -> ${expected}) and ${factorKey} (${factor}). Provide one or matching values.`,
          });
        }
      }
    };

    checkPair(input.location_class, input.location_factor_c1, LOCATION_FACTOR_C1_TABLE, "location_class", "location_factor_c1", "location coefficient C1 (NFPA 780 Table L.4.2)");
    checkPair(input.construction_class, input.construction_factor_c2, CONSTRUCTION_FACTOR_C2_TABLE, "construction_class", "construction_factor_c2", "construction coefficient C2 (NFPA 780 Table L.5.1)");
    checkPair(input.contents_class, input.contents_factor_c3, CONTENTS_FACTOR_C3_TABLE, "contents_class", "contents_factor_c3", "contents coefficient C3 (NFPA 780 Table L.5.2)");
    checkPair(input.occupancy_class, input.occupancy_factor_c4, OCCUPANCY_FACTOR_C4_TABLE, "occupancy_class", "occupancy_factor_c4", "occupancy coefficient C4 (NFPA 780 Table L.5.3)");
    checkPair(input.consequence_class, input.consequence_factor_c5, CONSEQUENCE_FACTOR_C5_TABLE, "consequence_class", "consequence_factor_c5", "consequence coefficient C5 (NFPA 780 Table L.5.4)");
  });

export type LightningNfpa780Input = z.infer<typeof lightningNfpa780InputSchema>;

export interface LightningChapter4Check {
  readonly key: string;
  readonly label: string;
  readonly passed: boolean;
  readonly provided: string;
  readonly required: string;
  readonly clause: string;
}

export interface LightningNfpa780Result {
  readonly structureName: string | null;
  readonly basis: string | null;
  readonly status: "pass" | "fail";
  readonly geometry: {
    readonly lengthFt: number;
    readonly widthFt: number;
    readonly heightFt: number;
    readonly footprintAreaFt2: number;
    readonly perimeterFt: number;
    readonly equivalentCollectionAreaFt2: number;
    readonly equivalentCollectionAreaM2: number;
    readonly equivalentCollectionAreaKm2: number;
  };
  readonly risk: {
    readonly flashDensityNg: number;
    readonly locationClass: LightningLocationClass | null;
    readonly c1: number;
    readonly constructionClass: LightningConstructionClass | null;
    readonly c2: number;
    readonly contentsClass: LightningContentsClass | null;
    readonly c3: number;
    readonly occupancyClass: LightningOccupancyClass | null;
    readonly c4: number;
    readonly consequenceClass: LightningConsequenceClass | null;
    readonly c5: number;
    readonly environmentCoefficientC: number;
    readonly annualStrikeFrequencyNd: number;
    readonly tolerableFrequencyNc: number;
    readonly riskRatio: number;
    readonly lpsRequired: boolean;
    readonly lpsProvided: boolean;
  };
  readonly chapter4: {
    readonly requiredSystemClass: LightningSystemClass;
    readonly selectedSystemClass: LightningSystemClass;
    readonly hazardousContents: boolean;
    readonly rollingSphereRadiusFt: number;
    readonly airTerminalHeightIn: number;
    readonly maxPerimeterTerminalSpacingFt: number;
    readonly maxMidRoofTerminalSpacingFt: number;
    readonly maxEdgeSetbackFt: number;
    readonly minPerimeterTerminals: number;
    readonly perimeterTerminalSpacingFt: number | null;
    readonly midRoofTerminalSpacingFt: number | null;
    readonly edgeSetbackFt: number | null;
    readonly sagEvaluationSpacingFt: number;
    readonly rollingSphereSagFt: number | null;
    readonly rollingSphereSagIn: number | null;
    readonly conductorMaterial: LightningConductorMaterial;
    readonly minConductorSizeCmil: number;
    readonly conductorSizeProvidedCmil: number | null;
    readonly minDownConductors: number;
    readonly maxDownConductorSpacingFt: number;
    readonly downConductorsProvided: number | null;
    readonly actualAvgDownConductorSpacingFt: number | null;
    readonly compliant: boolean;
    readonly checks: readonly LightningChapter4Check[];
  };
  readonly advisories: {
    readonly spdProvided: boolean | null;
    readonly spdAdvisory: string;
    readonly potentialEqualizationBonded: boolean | null;
    readonly bondingAdvisory: string;
  };
}

const CITE_COLLECTION_AREA = [methodCite("NFPA 780-2023", "Annex L §L.3", "Equivalent collection area Ae = LW + 6H(L+W) + 9πH²")];
const CITE_STRIKE_FREQ = [methodCite("NFPA 780-2023", "Annex L §L.2 & Table L.4.2", "Annual strike frequency Nd = Ng × Ae × C1")];
const CITE_TOLERABLE_FREQ = [methodCite("NFPA 780-2023", "Annex L §L.5 & Tables L.5.1–L.5.4", "Tolerable lightning frequency Nc = 1.5×10⁻³ / (C2×C3×C4×C5)")];
const CITE_SYSTEM_CLASS = [methodCite("NFPA 780-2023", "§4.1.1.2 & Tables 4.1.1.1.1 / 4.1.1.1.2", "Class I (<=75 ft) vs Class II (>75 ft) conductor requirements")];
const CITE_ROLLING_SPHERE = [methodCite("NFPA 780-2023", "§4.7.3 & §7.3.2", "Rolling-sphere striking distance Rs (150 ft standard, 100 ft hazardous) and penetration sag")];
const CITE_AIR_TERMINALS = [methodCite("NFPA 780-2023", "§4.6.2.1 & §4.8.2", "Air terminal height (>=10 in), perimeter spacing (20/25 ft), mid-roof (<=50 ft), and edge setback (<=2 ft)")];
const CITE_DOWN_CONDUCTORS = [methodCite("NFPA 780-2023", "§4.9.10", "Minimum down conductors max(2, ceil(perimeter/100)) spaced <=100 ft on center")];
const CITE_SPD = [methodCite("NFPA 780-2023", "§4.20", "Surge Protective Devices (SPDs) at incoming power and communications service entrances")];
const CITE_BONDING = [methodCite("NFPA 780-2023", "§4.14 & §4.18", "Common grounding electrode interconnection and potential equalization of metallic bodies")];

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function solveLightningNfpa780(input: LightningNfpa780Input): CalcOutput<LightningNfpa780Result> {
  const L = input.length_ft;
  const W = input.width_ft;
  const H = input.height_ft;

  // 1. Equivalent Collection Area Ae (NFPA 780 §L.3)
  const footprintAreaFt2 = L * W;
  const perimeterFt = 2 * (L + W);
  const equivalentCollectionAreaFt2 = L * W + 6 * H * (L + W) + 9 * Math.PI * H * H;
  const equivalentCollectionAreaM2 = equivalentCollectionAreaFt2 * FT2_TO_M2;
  const equivalentCollectionAreaKm2 = equivalentCollectionAreaM2 * M2_TO_KM2;

  // 2. Annual Strike Frequency Nd (NFPA 780 §L.2 / §L.4)
  const c1 = input.location_factor_c1 ?? (input.location_class ? LOCATION_FACTOR_C1_TABLE[input.location_class] : 1.0);
  const annualStrikeFrequencyNd = input.flash_density_ng * equivalentCollectionAreaKm2 * c1;

  // 3. Tolerable Lightning Frequency Nc (NFPA 780 §L.5)
  const c2 = input.construction_factor_c2 ?? (input.construction_class ? CONSTRUCTION_FACTOR_C2_TABLE[input.construction_class] : 1.0);
  const c3 = input.contents_factor_c3 ?? (input.contents_class ? CONTENTS_FACTOR_C3_TABLE[input.contents_class] : 1.0);
  const c4 = input.occupancy_factor_c4 ?? (input.occupancy_class ? OCCUPANCY_FACTOR_C4_TABLE[input.occupancy_class] : 1.0);
  const c5 = input.consequence_factor_c5 ?? (input.consequence_class ? CONSEQUENCE_FACTOR_C5_TABLE[input.consequence_class] : 1.0);
  const environmentCoefficientC = c2 * c3 * c4 * c5;
  const tolerableFrequencyNc = NFPA780_NC_NUMERATOR / environmentCoefficientC;
  const riskRatio = annualStrikeFrequencyNd / tolerableFrequencyNc;
  const lpsRequired = annualStrikeFrequencyNd > tolerableFrequencyNc;

  // 4. Chapter 4 System Class, Rolling-Sphere, Air Terminals & Down-Conductors
  const requiredSystemClass: LightningSystemClass = H > NFPA780_CLASS_II_HEIGHT_FT ? "class_ii" : "class_i";
  const selectedSystemClass: LightningSystemClass = input.system_class ?? requiredSystemClass;
  const rollingSphereRadiusFt = input.hazardous_contents
    ? NFPA780_ROLLING_SPHERE_HAZARDOUS_FT
    : NFPA780_ROLLING_SPHERE_STANDARD_FT;

  const airTerminalHeightIn = input.air_terminal_height_in;
  const maxPerimeterTerminalSpacingFt =
    airTerminalHeightIn >= NFPA780_TALL_AIR_TERMINAL_HEIGHT_IN
      ? NFPA780_MAX_PERIMETER_SPACING_TALL_FT
      : NFPA780_MAX_PERIMETER_SPACING_SHORT_FT;
  const minPerimeterTerminals = Math.ceil(perimeterFt / maxPerimeterTerminalSpacingFt);

  const sagEvaluationSpacingFt = input.perimeter_terminal_spacing_ft ?? maxPerimeterTerminalSpacingFt;
  const halfSpan = sagEvaluationSpacingFt / 2;
  const rollingSphereSagFt =
    halfSpan <= rollingSphereRadiusFt
      ? rollingSphereRadiusFt - Math.sqrt(rollingSphereRadiusFt * rollingSphereRadiusFt - halfSpan * halfSpan)
      : null;
  const rollingSphereSagIn = rollingSphereSagFt !== null ? rollingSphereSagFt * 12 : null;

  const minDownConductors = Math.max(
    NFPA780_MIN_DOWN_CONDUCTORS,
    Math.ceil(perimeterFt / NFPA780_MAX_DOWN_CONDUCTOR_SPACING_FT),
  );
  const conductorMaterial = input.conductor_material;
  const minConductorSizeCmil = NFPA780_MIN_MAIN_CONDUCTOR_CMIL[requiredSystemClass][conductorMaterial];
  const downConductorsProvided = input.down_conductors_provided ?? null;
  const actualAvgDownConductorSpacingFt =
    downConductorsProvided !== null && downConductorsProvided > 0 ? perimeterFt / downConductorsProvided : null;

  const issues: CalcIssue[] = [];
  const checks: LightningChapter4Check[] = [];

  if (lpsRequired && !input.lps_provided) {
    issues.push({
      severity: "error",
      message: `Lightning Protection System required: annual strike frequency Nd (${annualStrikeFrequencyNd.toExponential(3)} strikes/yr) exceeds tolerable frequency Nc (${tolerableFrequencyNc.toExponential(3)} strikes/yr; Nd/Nc = ${roundTo(riskRatio, 2)}), and lps_provided is false.`,
      cite: [...CITE_STRIKE_FREQ, ...CITE_TOLERABLE_FREQ],
    });
  }

  // Evaluate Chapter 4 checks (enforced when lps_provided is true; also shown as design criteria when false)
  const classPass = !(H > NFPA780_CLASS_II_HEIGHT_FT && selectedSystemClass === "class_i");
  checks.push({
    key: "system_class",
    label: "LPS Protection Class",
    passed: classPass,
    provided: selectedSystemClass === "class_ii" ? "Class II" : "Class I",
    required: requiredSystemClass === "class_ii" ? "Class II (H > 75 ft)" : "Class I (H <= 75 ft)",
    clause: "NFPA 780 §4.1.1.2",
  });
  if (input.lps_provided && !classPass) {
    issues.push({
      severity: "error",
      message: `Structure height (${H} ft) exceeds 75 ft: NFPA 780 §4.1.1.2 requires a Class II system, not Class I.`,
      cite: CITE_SYSTEM_CLASS,
    });
  }

  const tipHeightPass = airTerminalHeightIn >= NFPA780_MIN_AIR_TERMINAL_HEIGHT_IN;
  checks.push({
    key: "air_terminal_height",
    label: "Air Terminal Projection Height",
    passed: tipHeightPass,
    provided: `${roundTo(airTerminalHeightIn, 2)} in`,
    required: `>= ${NFPA780_MIN_AIR_TERMINAL_HEIGHT_IN} in`,
    clause: "NFPA 780 §4.6.2.1",
  });
  if (input.lps_provided && !tipHeightPass) {
    issues.push({
      severity: "error",
      message: `Air terminal projection height (${airTerminalHeightIn} in) is below the 10 in minimum per NFPA 780 §4.6.2.1.`,
      cite: CITE_AIR_TERMINALS,
    });
  }

  const perimSpacingProvided = input.perimeter_terminal_spacing_ft ?? null;
  const perimSpacingPass =
    perimSpacingProvided === null
      ? true
      : perimSpacingProvided <= maxPerimeterTerminalSpacingFt && rollingSphereSagFt !== null;
  checks.push({
    key: "perimeter_terminal_spacing",
    label: "Perimeter Air Terminal Spacing",
    passed: perimSpacingPass,
    provided: perimSpacingProvided !== null ? `${roundTo(perimSpacingProvided, 2)} ft` : "Not specified",
    required: `<= ${maxPerimeterTerminalSpacingFt} ft (${airTerminalHeightIn >= 24 ? ">=24 in tips" : "10-<24 in tips"})`,
    clause: "NFPA 780 §4.8.2.4",
  });
  if (input.lps_provided && !perimSpacingPass) {
    issues.push({
      severity: "error",
      message: `Perimeter air terminal spacing (${perimSpacingProvided} ft) exceeds NFPA 780 §4.8.2.4 limit of ${maxPerimeterTerminalSpacingFt} ft for ${airTerminalHeightIn} in tips.`,
      cite: CITE_AIR_TERMINALS,
    });
  }

  const midRoofProvided = input.mid_roof_terminal_spacing_ft ?? null;
  const midRoofPass = midRoofProvided === null || midRoofProvided <= NFPA780_MAX_MID_ROOF_SPACING_FT;
  checks.push({
    key: "mid_roof_terminal_spacing",
    label: "Mid-Roof Air Terminal Spacing",
    passed: midRoofPass,
    provided: midRoofProvided !== null ? `${roundTo(midRoofProvided, 2)} ft` : "Not specified",
    required: `<= ${NFPA780_MAX_MID_ROOF_SPACING_FT} ft`,
    clause: "NFPA 780 §4.8.2.4",
  });
  if (input.lps_provided && !midRoofPass) {
    issues.push({
      severity: "error",
      message: `Mid-roof air terminal spacing (${midRoofProvided} ft) exceeds NFPA 780 §4.8.2.4 limit of ${NFPA780_MAX_MID_ROOF_SPACING_FT} ft.`,
      cite: CITE_AIR_TERMINALS,
    });
  }

  const setbackProvided = input.edge_setback_ft ?? null;
  const setbackPass = setbackProvided === null || setbackProvided <= NFPA780_MAX_EDGE_SETBACK_FT;
  checks.push({
    key: "edge_setback",
    label: "Ridge / Roof-Edge Setback",
    passed: setbackPass,
    provided: setbackProvided !== null ? `${roundTo(setbackProvided, 2)} ft` : "Not specified",
    required: `<= ${NFPA780_MAX_EDGE_SETBACK_FT} ft`,
    clause: "NFPA 780 §4.8.2.1",
  });
  if (input.lps_provided && !setbackPass) {
    issues.push({
      severity: "error",
      message: `Air terminal edge setback (${setbackProvided} ft) exceeds NFPA 780 §4.8.2.1 limit of ${NFPA780_MAX_EDGE_SETBACK_FT} ft.`,
      cite: CITE_AIR_TERMINALS,
    });
  }

  const downConductorPass = downConductorsProvided !== null && downConductorsProvided >= minDownConductors;
  checks.push({
    key: "down_conductors",
    label: "Perimeter Down-Conductor Count",
    passed: input.lps_provided ? downConductorPass : true,
    provided:
      downConductorsProvided !== null
        ? `${downConductorsProvided} ea (${actualAvgDownConductorSpacingFt !== null ? `${roundTo(actualAvgDownConductorSpacingFt, 1)} ft avg` : "n/a"})`
        : "Not specified",
    required: `>= ${minDownConductors} ea (<= 100 ft avg on ${roundTo(perimeterFt, 1)} ft perimeter)`,
    clause: "NFPA 780 §4.9.10",
  });
  if (input.lps_provided && !downConductorPass) {
    issues.push({
      severity: "error",
      message:
        downConductorsProvided === null
          ? `lps_provided is true: specify down_conductors_provided (>= ${minDownConductors} ea for ${roundTo(perimeterFt, 1)} ft perimeter) to verify NFPA 780 §4.9.10.`
          : `Down-conductor count (${downConductorsProvided}) is below the NFPA 780 §4.9.10 minimum of ${minDownConductors} for a ${roundTo(perimeterFt, 1)} ft perimeter (average spacing ${actualAvgDownConductorSpacingFt !== null ? `${roundTo(actualAvgDownConductorSpacingFt, 1)} ft` : "∞"} > 100 ft).`,
      cite: CITE_DOWN_CONDUCTORS,
    });
  }

  const condSizeProvided = input.conductor_size_cmil ?? null;
  const condSizePass = condSizeProvided === null || condSizeProvided >= minConductorSizeCmil;
  checks.push({
    key: "conductor_size",
    label: `Main ${conductorMaterial === "copper" ? "Copper" : "Aluminum"} Conductor Size`,
    passed: condSizePass,
    provided: condSizeProvided !== null ? `${Math.round(condSizeProvided).toLocaleString("en-US")} cmil` : "Not specified",
    required: `>= ${minConductorSizeCmil.toLocaleString("en-US")} cmil (${requiredSystemClass === "class_ii" ? "Class II" : "Class I"} ${conductorMaterial})`,
    clause: requiredSystemClass === "class_ii" ? "NFPA 780 Table 4.1.1.1.2" : "NFPA 780 Table 4.1.1.1.1",
  });
  if (input.lps_provided && !condSizePass) {
    issues.push({
      severity: "error",
      message: `Main ${conductorMaterial} conductor size (${condSizeProvided} cmil) is below the ${requiredSystemClass === "class_ii" ? "Class II" : "Class I"} minimum of ${minConductorSizeCmil.toLocaleString("en-US")} cmil.`,
      cite: CITE_SYSTEM_CLASS,
    });
  }

  const chapter4Compliant =
    input.lps_provided &&
    classPass &&
    tipHeightPass &&
    perimSpacingPass &&
    midRoofPass &&
    setbackPass &&
    downConductorPass &&
    condSizePass;

  const status: "pass" | "fail" = input.lps_provided
    ? chapter4Compliant
      ? "pass"
      : "fail"
    : lpsRequired
      ? "fail"
      : "pass";

  // SPD & Bonding advisories
  const spdAdvisory =
    input.spd_provided === true
      ? "Surge Protective Devices (SPDs) confirmed at incoming power and signaling service entrances per NFPA 780 §4.20."
      : "NFPA 780 §4.20 requires listed Type 1 or Type 2 Surge Protective Devices (SPDs) at all incoming electrical power, communications, and signaling service entrances whenever an LPS is installed.";

  const bondingAdvisory =
    input.potential_equalization_bonded === true
      ? "Common grounding electrode interconnection and potential equalization bonding confirmed per NFPA 780 §4.14 & §4.18."
      : "NFPA 780 §4.14 & §4.18 require interconnecting the LPS grounding system with the electrical grounding electrode system, metallic piping, and structural steel to prevent sideflash.";

  if (input.lps_provided && input.spd_provided !== true) {
    issues.push({
      severity: "warning",
      message: spdAdvisory,
      cite: CITE_SPD,
    });
  }
  if (input.lps_provided && input.potential_equalization_bonded !== true) {
    issues.push({
      severity: "warning",
      message: bondingAdvisory,
      cite: CITE_BONDING,
    });
  }

  const steps: CalcStep[] = [
    {
      label: "Equivalent collection area Ae",
      detail: `Ae = (${L}×${W}) + 6×${H}×(${L}+${W}) + 9π×${H}² = ${roundTo(equivalentCollectionAreaFt2, 2)} ft² = ${roundTo(equivalentCollectionAreaM2, 2)} m² = ${equivalentCollectionAreaKm2.toFixed(6)} km²`,
      cite: CITE_COLLECTION_AREA,
    },
    {
      label: "Annual strike frequency Nd",
      detail: `Nd = Ng × Ae(km²) × C1 = ${input.flash_density_ng} × ${equivalentCollectionAreaKm2.toFixed(6)} × ${c1} = ${annualStrikeFrequencyNd.toExponential(4)} strikes/yr`,
      cite: CITE_STRIKE_FREQ,
    },
    {
      label: "Tolerable lightning frequency Nc & risk ratio",
      detail: `C = ${c2} × ${c3} × ${c4} × ${c5} = ${roundTo(environmentCoefficientC, 4)}; Nc = 1.5×10⁻³ / ${roundTo(environmentCoefficientC, 4)} = ${tolerableFrequencyNc.toExponential(4)} strikes/yr; Nd/Nc = ${roundTo(riskRatio, 3)} -> LPS ${lpsRequired ? "REQUIRED" : "not required"}`,
      cite: CITE_TOLERABLE_FREQ,
    },
    {
      label: "Chapter 4 protection class, rolling sphere & down-conductors",
      detail: `H = ${H} ft -> ${requiredSystemClass === "class_ii" ? "Class II" : "Class I"} required (selected ${selectedSystemClass === "class_ii" ? "Class II" : "Class I"}), Rs = ${rollingSphereRadiusFt} ft (sag ${rollingSphereSagFt !== null && rollingSphereSagIn !== null ? `${roundTo(rollingSphereSagFt, 4)} ft / ${roundTo(rollingSphereSagIn, 2)} in` : "exceeds Rs"} at ${sagEvaluationSpacingFt} ft spacing), perimeter ${roundTo(perimeterFt, 1)} ft -> >= ${minDownConductors} down conductors, min ${conductorMaterial} main conductor ${minConductorSizeCmil.toLocaleString("en-US")} cmil`,
      cite: [...CITE_SYSTEM_CLASS, ...CITE_ROLLING_SPHERE, ...CITE_DOWN_CONDUCTORS],
    },
  ];

  const values: CalcValue[] = [
    { key: "status", label: "Overall NFPA 780 status", value: status, unit: null, cite: [...CITE_TOLERABLE_FREQ, ...CITE_SYSTEM_CLASS] },
    { key: "footprint_area_ft2", label: "Building footprint area", value: roundTo(footprintAreaFt2, 2), unit: "ft2", cite: CITE_COLLECTION_AREA },
    { key: "perimeter_ft", label: "Building perimeter", value: roundTo(perimeterFt, 2), unit: "ft", cite: CITE_DOWN_CONDUCTORS },
    { key: "equivalent_collection_area_ft2", label: "Equivalent collection area Ae", value: roundTo(equivalentCollectionAreaFt2, 2), unit: "ft2", cite: CITE_COLLECTION_AREA },
    { key: "equivalent_collection_area_m2", label: "Equivalent collection area Ae (metric)", value: roundTo(equivalentCollectionAreaM2, 2), unit: "m2", cite: CITE_COLLECTION_AREA },
    { key: "equivalent_collection_area_km2", label: "Equivalent collection area Ae (km²)", value: roundTo(equivalentCollectionAreaKm2, 8), unit: null, cite: CITE_COLLECTION_AREA },
    { key: "annual_strike_frequency_nd", label: "Annual strike frequency Nd (strikes/yr)", value: roundTo(annualStrikeFrequencyNd, 8), unit: null, cite: CITE_STRIKE_FREQ },
    { key: "environment_coefficient_c", label: "Combined environment coefficient C", value: roundTo(environmentCoefficientC, 4), unit: "1", cite: CITE_TOLERABLE_FREQ },
    { key: "tolerable_frequency_nc", label: "Tolerable lightning frequency Nc (strikes/yr)", value: roundTo(tolerableFrequencyNc, 8), unit: null, cite: CITE_TOLERABLE_FREQ },
    { key: "risk_ratio", label: "Lightning risk ratio Nd / Nc", value: roundTo(riskRatio, 4), unit: "1", cite: CITE_TOLERABLE_FREQ },
    { key: "lps_required", label: "LPS required (Nd > Nc)", value: lpsRequired, unit: null, cite: CITE_TOLERABLE_FREQ },
    { key: "lps_provided", label: "LPS provided", value: input.lps_provided, unit: null, cite: CITE_SYSTEM_CLASS },
    { key: "chapter4_compliant", label: "Chapter 4 LPS layout compliant", value: chapter4Compliant, unit: null, cite: [...CITE_SYSTEM_CLASS, ...CITE_AIR_TERMINALS, ...CITE_DOWN_CONDUCTORS] },
    { key: "required_system_class", label: "Required LPS protection class", value: requiredSystemClass, unit: null, cite: CITE_SYSTEM_CLASS },
    { key: "selected_system_class", label: "Selected LPS protection class", value: selectedSystemClass, unit: null, cite: CITE_SYSTEM_CLASS },
    { key: "rolling_sphere_radius_ft", label: "Rolling-sphere radius Rs", value: rollingSphereRadiusFt, unit: "ft", cite: CITE_ROLLING_SPHERE },
    { key: "rolling_sphere_sag_ft", label: "Rolling-sphere penetration sag", value: rollingSphereSagFt !== null ? roundTo(rollingSphereSagFt, 4) : null, unit: "ft", cite: CITE_ROLLING_SPHERE },
    { key: "rolling_sphere_sag_in", label: "Rolling-sphere penetration sag (in)", value: rollingSphereSagIn !== null ? roundTo(rollingSphereSagIn, 3) : null, unit: "in", cite: CITE_ROLLING_SPHERE },
    { key: "max_perimeter_terminal_spacing_ft", label: "Max perimeter air terminal spacing", value: maxPerimeterTerminalSpacingFt, unit: "ft", cite: CITE_AIR_TERMINALS },
    { key: "min_perimeter_terminals", label: "Minimum perimeter air terminals", value: minPerimeterTerminals, unit: "ea", cite: CITE_AIR_TERMINALS },
    { key: "min_down_conductors", label: "Minimum perimeter down conductors", value: minDownConductors, unit: "ea", cite: CITE_DOWN_CONDUCTORS },
    { key: "min_conductor_size_cmil", label: "Minimum main conductor size", value: minConductorSizeCmil, unit: "cmil", cite: CITE_SYSTEM_CLASS },
  ];

  const detail: LightningNfpa780Result = {
    structureName: input.structure_name ?? null,
    basis: input.basis ?? null,
    status,
    geometry: {
      lengthFt: L,
      widthFt: W,
      heightFt: H,
      footprintAreaFt2: roundTo(footprintAreaFt2, 2),
      perimeterFt: roundTo(perimeterFt, 2),
      equivalentCollectionAreaFt2: roundTo(equivalentCollectionAreaFt2, 2),
      equivalentCollectionAreaM2: roundTo(equivalentCollectionAreaM2, 2),
      equivalentCollectionAreaKm2: roundTo(equivalentCollectionAreaKm2, 8),
    },
    risk: {
      flashDensityNg: input.flash_density_ng,
      locationClass: input.location_class ?? null,
      c1,
      constructionClass: input.construction_class ?? null,
      c2,
      contentsClass: input.contents_class ?? null,
      c3,
      occupancyClass: input.occupancy_class ?? null,
      c4,
      consequenceClass: input.consequence_class ?? null,
      c5,
      environmentCoefficientC: roundTo(environmentCoefficientC, 4),
      annualStrikeFrequencyNd: roundTo(annualStrikeFrequencyNd, 8),
      tolerableFrequencyNc: roundTo(tolerableFrequencyNc, 8),
      riskRatio: roundTo(riskRatio, 4),
      lpsRequired,
      lpsProvided: input.lps_provided,
    },
    chapter4: {
      requiredSystemClass,
      selectedSystemClass,
      hazardousContents: input.hazardous_contents,
      rollingSphereRadiusFt,
      airTerminalHeightIn,
      maxPerimeterTerminalSpacingFt,
      maxMidRoofTerminalSpacingFt: NFPA780_MAX_MID_ROOF_SPACING_FT,
      maxEdgeSetbackFt: NFPA780_MAX_EDGE_SETBACK_FT,
      minPerimeterTerminals,
      perimeterTerminalSpacingFt: perimSpacingProvided,
      midRoofTerminalSpacingFt: midRoofProvided,
      edgeSetbackFt: setbackProvided,
      sagEvaluationSpacingFt,
      rollingSphereSagFt: rollingSphereSagFt !== null ? roundTo(rollingSphereSagFt, 4) : null,
      rollingSphereSagIn: rollingSphereSagIn !== null ? roundTo(rollingSphereSagIn, 3) : null,
      conductorMaterial,
      minConductorSizeCmil,
      conductorSizeProvidedCmil: condSizeProvided,
      minDownConductors,
      maxDownConductorSpacingFt: NFPA780_MAX_DOWN_CONDUCTOR_SPACING_FT,
      downConductorsProvided,
      actualAvgDownConductorSpacingFt:
        actualAvgDownConductorSpacingFt !== null ? roundTo(actualAvgDownConductorSpacingFt, 2) : null,
      compliant: chapter4Compliant,
      checks,
    },
    advisories: {
      spdProvided: input.spd_provided ?? null,
      spdAdvisory,
      potentialEqualizationBonded: input.potential_equalization_bonded ?? null,
      bondingAdvisory,
    },
  };

  return { values, steps, issues, detail };
}

export const lightningNfpa780Calc = defineCalc({
  id: LIGHTNING_NFPA780_CALC_ID,
  version: LIGHTNING_NFPA780_VERSION,
  domain: "electrical",
  title: "Lightning protection risk assessment & LPS sizing (NFPA 780-2023)",
  summary:
    "NFPA 780-2023 Annex L simplified lightning risk assessment (equivalent collection area Ae, annual strike frequency Nd, tolerable frequency Nc, and risk ratio Nd/Nc) paired with Chapter 4 protection class (Class I <= 75 ft vs Class II > 75 ft), rolling-sphere striking distance and penetration sag, air terminal spacing and edge setback, perimeter down-conductor count, minimum main copper/aluminum conductor size, and SPD/bonding advisories.",
  codeFamily: null,
  needsModel: false,
  input: lightningNfpa780InputSchema,
  example: {
    structure_name: "Central Florida Healthcare Pavilion",
    basis: "NFPA 780-2023 Annex L + Ch. 4 Class I LPS design",
    length_ft: 200,
    width_ft: 120,
    height_ft: 40,
    flash_density_ng: 12.0,
    location_class: "isolated",
    construction_class: "reinforced_concrete",
    contents_class: "high_value_combustible",
    occupancy_class: "difficult_to_evacuate",
    consequence_class: "continuity_required",
    lps_provided: true,
    system_class: "class_i",
    conductor_material: "copper",
    conductor_size_cmil: 65300,
    down_conductors_provided: 8,
    air_terminal_height_in: 12,
    perimeter_terminal_spacing_ft: 20,
    mid_roof_terminal_spacing_ft: 45,
    edge_setback_ft: 1.5,
    spd_provided: true,
    potential_equalization_bonded: true,
  },
  references: LIGHTNING_NFPA780_REFERENCES,
  run(input) {
    return solveLightningNfpa780(input);
  },
});
