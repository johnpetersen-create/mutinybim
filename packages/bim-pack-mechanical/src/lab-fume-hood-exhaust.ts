// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import { LAB_FUME_HOOD_EXHAUST_CALC_ID, LAB_FUME_HOOD_EXHAUST_VERSION } from "./lab-fume-hood-exhaust-id";
import { LAB_FUME_HOOD_EXHAUST_REFERENCES } from "./lab-fume-hood-exhaust-references";

/**
 * ANSI/ASSP Z9.5 / NFPA 45 / ASHRAE Laboratory Design Guide (2nd Ed.) / IMC §510
 * Laboratory Fume Hood Exhaust, VAV Sash Diversity, Room Negative Pressurization
 * Makeup Air Offset, Exhaust Header Duct Velocity, Rooftop Stack Exit Velocity,
 * Briggs Momentum Plume Rise, and Fan Power Calculator (`mech.lab_fume_hood_exhaust`).
 */

export const LAB_HOOD_TYPES = [
  "standard_vav",
  "high_performance_low_flow",
  "cav_bypass",
  "walk_in",
] as const;
export type LabHoodType = (typeof LAB_HOOD_TYPES)[number];

export const LAB_ROOM_PRESSURE_MODES = [
  "negative_standard",
  "negative_containment",
  "custom",
] as const;
export type LabRoomPressureMode = (typeof LAB_ROOM_PRESSURE_MODES)[number];

export type LabExhaustDriver = "fume_hoods" | "room_ach";
export type LabFumeHoodExhaustStatus = "pass" | "fail";

/** Standard side-post deduction from nominal hood width (10 in = 0.833 ft). */
export const DEFAULT_SIDE_POST_DEDUCTION_FT = 0.833;
/** Default bench fume hood interior work-surface depth (30 in = 2.5 ft). */
export const DEFAULT_BENCH_HOOD_DEPTH_FT = 2.5;
/** Default walk-in fume hood interior work-surface depth (42 in = 3.5 ft). */
export const DEFAULT_WALK_IN_HOOD_DEPTH_FT = 3.5;
/** ANSI/ASSP Z9.5 minimum hood exhaust per interior work-surface area (cfm/ft²). */
export const ANSI_Z95_MIN_HOOD_CFM_PER_SF = 25;
/** ANSI/ASSP Z9.5 minimum capture face velocity (fpm). */
export const ANSI_Z95_MIN_FACE_VELOCITY_FPM = 60;
/** ANSI/ASSP Z9.5 upper recommended face velocity band (fpm). */
export const ANSI_Z95_RECOMMENDED_MAX_FACE_VELOCITY_FPM = 120;
/** ANSI/ASSP Z9.5 hard upper face velocity limit before wake turbulence degrades containment (fpm). */
export const ANSI_Z95_MAX_TURBULENCE_FACE_VELOCITY_FPM = 150;
/** Minimum VAV sash diversity warning threshold per ASHRAE Lab Design Guide. */
export const ASHRAE_MIN_DIVERSITY_ADVISORY = 0.6;
/** Default occupied minimum room ventilation rate (ACH, ANSI/ASSP Z9.5). */
export const DEFAULT_MIN_OCCUPIED_ACH = 6;
/** Default unoccupied minimum room ventilation rate (ACH, ANSI/ASSP Z9.5). */
export const DEFAULT_MIN_UNOCCUPIED_ACH = 4;
/** IMC §510 minimum hazardous exhaust duct transport velocity (fpm). */
export const IMC_510_MIN_DUCT_VELOCITY_FPM = 1000;
/** ASHRAE Lab Design Guide target exhaust header duct velocity band lower bound (fpm). */
export const ASHRAE_TARGET_DUCT_VELOCITY_MIN_FPM = 1500;
/** ASHRAE Lab Design Guide target exhaust header duct velocity band upper bound (fpm). */
export const ASHRAE_TARGET_DUCT_VELOCITY_MAX_FPM = 2000;
/** Default target exhaust header duct velocity for auto-sizing (fpm). */
export const DEFAULT_TARGET_DUCT_VELOCITY_FPM = 1800;
/** ANSI/ASSP Z9.5 & NFPA 45 minimum rooftop stack discharge height above adjacent roof line (ft). */
export const ANSI_Z95_MIN_STACK_HEIGHT_FT = 10;
/** ANSI/ASSP Z9.5 minimum stack exit velocity to avoid building roof wake downwash (fpm). */
export const ANSI_Z95_MIN_STACK_EXIT_VELOCITY_FPM = 3000;
/** Default design crosswind speed for Briggs momentum plume rise (mph; 10 mph = 880 fpm). */
export const DEFAULT_DESIGN_WIND_MPH = 10;
/** Conversion factor from mph to fpm (5,280 ft/mi / 60 min/hr). */
export const FPM_PER_MPH = 88;
/** Default lab exhaust fan total static pressure (in. w.c.). */
export const DEFAULT_FAN_TSP_IN_WC = 4.0;
/** Default lab exhaust fan total mechanical efficiency (fraction). */
export const DEFAULT_FAN_EFFICIENCY = 0.65;
/** Fan power constant (33,000 ft·lbf/min/HP / 5.192 lbf/ft² per in. w.c. = 6,356). */
export const FAN_POWER_CONSTANT = 6356;
/** Standard NEMA motor horsepower steps. */
export const STANDARD_MOTOR_HP_STEPS = [
  0.5, 0.75, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200,
] as const;
/** Standard round hazardous exhaust duct diameters (in). */
export const STANDARD_ROUND_DUCT_IN = [
  6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46, 48, 52, 56, 60, 66, 72,
] as const;

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const labHoodGroupInputSchema = z
  .object({
    label: trimmedText(120).optional().describe("Optional hood group label (e.g. '6 ft High-Performance VAV Hoods')."),
    hood_type: z
      .enum(LAB_HOOD_TYPES)
      .describe("Fume hood airflow family: standard_vav, high_performance_low_flow, cav_bypass, or walk_in."),
    hood_count: z.number().int().min(1, "hood_count must be an integer >= 1.").max(100, "hood_count must be <= 100."),
    nominal_width_ft: z
      .number()
      .finite()
      .positive("nominal_width_ft must be positive (ft).")
      .max(20, "nominal_width_ft must be <= 20 ft.")
      .describe("Nominal exterior hood width in feet (typical: 4, 5, 6, or 8 ft)."),
    clear_sash_width_ft: z
      .number()
      .finite()
      .positive("clear_sash_width_ft must be positive (ft).")
      .max(20, "clear_sash_width_ft must be <= 20 ft.")
      .optional()
      .describe("Explicit clear interior sash width in ft (default: max(1, nominal_width_ft - 0.833))."),
    interior_depth_ft: z
      .number()
      .finite()
      .positive("interior_depth_ft must be positive (ft).")
      .max(10, "interior_depth_ft must be <= 10 ft.")
      .optional()
      .describe("Interior work surface depth in ft for ANSI Z9.5 25 cfm/sf minimum (default 2.5 ft bench / 3.5 ft walk-in)."),
    design_sash_height_in: z
      .number()
      .finite()
      .positive("design_sash_height_in must be positive (in).")
      .max(84, "design_sash_height_in must be <= 84 in.")
      .optional()
      .describe("Design working sash opening height in inches (default 18 in bench / 28 in walk-in; 28 in full open)."),
    min_sash_height_in: z
      .number()
      .finite()
      .nonnegative("min_sash_height_in must be >= 0 in.")
      .max(84, "min_sash_height_in must be <= 84 in.")
      .optional()
      .describe("Minimum closed/bypass sash slot height in inches (default 2 in)."),
    face_velocity_fpm: z
      .number()
      .finite()
      .positive("face_velocity_fpm must be positive (fpm).")
      .max(400, "face_velocity_fpm must be <= 400 fpm.")
      .optional()
      .describe("Design sash face velocity in fpm (default 100 fpm standard / 80 fpm high-performance; ANSI Z9.5 band 60-120 fpm, <= 150 fpm max)."),
  })
  .strict()
  .superRefine((group, ctx) => {
    const designH = group.design_sash_height_in ?? (group.hood_type === "walk_in" ? 28 : 18);
    const minH = group.min_sash_height_in ?? 2;
    if (minH > designH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["min_sash_height_in"],
        message: `min_sash_height_in (${minH} in) cannot exceed design_sash_height_in (${designH} in).`,
      });
    }
    if (group.clear_sash_width_ft !== undefined && group.clear_sash_width_ft > group.nominal_width_ft) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["clear_sash_width_ft"],
        message: `clear_sash_width_ft (${group.clear_sash_width_ft} ft) cannot exceed nominal_width_ft (${group.nominal_width_ft} ft).`,
      });
    }
  });

export const labFumeHoodExhaustInputSchema = z
  .object({
    mark: trimmedText(40).optional().describe("Optional lab or exhaust system mark (e.g. 'LAB-1')."),
    lab_name: trimmedText(160).optional().describe("Optional laboratory room or zone name."),
    basis: trimmedText(500).optional().describe("Optional design basis note."),
    hood_groups: z
      .array(labHoodGroupInputSchema)
      .min(1, "hood_groups must contain at least one fume hood group.")
      .max(20, "At most 20 fume hood groups are supported.")
      .optional()
      .describe("One or more fume hood groups in the laboratory. Provide either hood_groups or single-group shorthand fields."),
    // Single-group shorthand fields (mutually exclusive with hood_groups)
    hood_type: z.enum(LAB_HOOD_TYPES).optional().describe("Single-group shorthand: hood airflow family."),
    hood_count: z.number().int().min(1).max(100).optional().describe("Single-group shorthand: number of identical hoods."),
    nominal_width_ft: z.number().finite().positive().max(20).optional().describe("Single-group shorthand: nominal width (ft)."),
    clear_sash_width_ft: z.number().finite().positive().max(20).optional().describe("Single-group shorthand: clear sash width (ft)."),
    interior_depth_ft: z.number().finite().positive().max(10).optional().describe("Single-group shorthand: interior work-surface depth (ft)."),
    design_sash_height_in: z.number().finite().positive().max(84).optional().describe("Single-group shorthand: design sash height (in)."),
    min_sash_height_in: z.number().finite().nonnegative().max(84).optional().describe("Single-group shorthand: minimum closed sash slot (in)."),
    face_velocity_fpm: z.number().finite().positive().max(400).optional().describe("Single-group shorthand: design face velocity (fpm)."),
    diversity_factor: z
      .number()
      .finite()
      .min(0.1, "diversity_factor must be >= 0.10.")
      .max(1.0, "diversity_factor must be <= 1.00.")
      .optional()
      .describe("VAV simultaneous sash diversity factor (default 1.0 for CAV or <= 2 hoods; 0.75 for multi-hood VAV labs)."),
    aux_general_exhaust_cfm: z
      .number()
      .finite()
      .nonnegative("aux_general_exhaust_cfm must be >= 0 cfm.")
      .optional()
      .describe("Auxiliary laboratory exhaust in cfm (biosafety cabinets, snorkels, flammable storage cabinets; default 0)."),
    lab_area_sf: z
      .number()
      .finite()
      .positive("lab_area_sf must be positive (sf).")
      .describe("Laboratory net floor area in square feet (sf)."),
    ceiling_height_ft: z
      .number()
      .finite()
      .positive("ceiling_height_ft must be positive (ft).")
      .max(60, "ceiling_height_ft must be <= 60 ft.")
      .optional()
      .describe("Laboratory ceiling height in feet (default 10 ft)."),
    min_occupied_ach: z
      .number()
      .finite()
      .positive("min_occupied_ach must be positive (ACH).")
      .max(60, "min_occupied_ach must be <= 60 ACH.")
      .optional()
      .describe("Minimum occupied room ventilation rate in air changes per hour (default 6 ACH per ANSI/ASSP Z9.5)."),
    min_unoccupied_ach: z
      .number()
      .finite()
      .positive("min_unoccupied_ach must be positive (ACH).")
      .max(60, "min_unoccupied_ach must be <= 60 ACH.")
      .optional()
      .describe("Minimum unoccupied setback room ventilation rate in ACH (default 4 ACH per ANSI/ASSP Z9.5)."),
    room_pressure_mode: z
      .enum(LAB_ROOM_PRESSURE_MODES)
      .optional()
      .describe("Negative pressurization offset mode: negative_standard (-10% or -100 cfm), negative_containment (-15% or -150 cfm), or custom."),
    min_makeup_offset_cfm: z
      .number()
      .finite()
      .positive("min_makeup_offset_cfm must be positive (cfm).")
      .optional()
      .describe("Minimum negative pressurization exhaust-over-supply offset in cfm (default 100 standard / 150 containment)."),
    custom_offset_pct: z
      .number()
      .finite()
      .min(0, "custom_offset_pct must be >= 0%.")
      .max(50, "custom_offset_pct must be <= 50%.")
      .optional()
      .describe("Custom percentage exhaust-over-supply offset when room_pressure_mode is 'custom'."),
    supplied_makeup_cfm: z
      .number()
      .finite()
      .nonnegative("supplied_makeup_cfm must be >= 0 cfm.")
      .optional()
      .describe("Optional explicit conditioned makeup supply airflow in cfm to audit against required negative offset; omitted auto-balances to Q_exhaust - offset."),
    header_duct_diameter_in: z
      .number()
      .finite()
      .positive("header_duct_diameter_in must be positive (in).")
      .max(120, "header_duct_diameter_in must be <= 120 in.")
      .optional()
      .describe("Explicit main hazardous exhaust header round duct diameter in inches (auto-sized for target_duct_velocity_fpm if omitted)."),
    target_duct_velocity_fpm: z
      .number()
      .finite()
      .min(1000, "target_duct_velocity_fpm must be >= 1000 fpm.")
      .max(3500, "target_duct_velocity_fpm must be <= 3500 fpm.")
      .optional()
      .describe("Target header duct transport velocity for auto-sizing in fpm (default 1800 fpm; IMC §510 / ASHRAE Lab Guide target 1500-2000 fpm)."),
    stack_height_above_roof_ft: z
      .number()
      .finite()
      .positive("stack_height_above_roof_ft must be positive (ft).")
      .max(120, "stack_height_above_roof_ft must be <= 120 ft.")
      .optional()
      .describe("Exhaust stack discharge height above adjacent roof line in ft (default 10 ft; ANSI Z9.5 & NFPA 45 minimum 10 ft)."),
    stack_diameter_in: z
      .number()
      .finite()
      .positive("stack_diameter_in must be positive (in).")
      .max(120, "stack_diameter_in must be <= 120 in.")
      .optional()
      .describe("Rooftop exhaust stack nozzle diameter in inches (auto-sized for >= 3000 fpm exit velocity if omitted)."),
    bypass_dilution_air_cfm: z
      .number()
      .finite()
      .nonnegative("bypass_dilution_air_cfm must be >= 0 cfm.")
      .optional()
      .describe("Ambient bypass dilution airflow in cfm inducted at a rooftop high-plume dilution fan (default 0 cfm)."),
    design_wind_mph: z
      .number()
      .finite()
      .positive("design_wind_mph must be positive (mph).")
      .max(60, "design_wind_mph must be <= 60 mph.")
      .optional()
      .describe("Design roof crosswind speed in mph for Briggs momentum plume rise (default 10 mph = 880 fpm)."),
    fan_total_static_pressure_in_wc: z
      .number()
      .finite()
      .positive("fan_total_static_pressure_in_wc must be positive (in. w.c.).")
      .max(25, "fan_total_static_pressure_in_wc must be <= 25 in. w.c.")
      .optional()
      .describe("Exhaust fan total static pressure in in. w.c. for fan BHP estimate (default 4.0 in. w.c.)."),
    fan_efficiency: z
      .number()
      .finite()
      .min(0.2, "fan_efficiency must be >= 0.20.")
      .max(0.95, "fan_efficiency must be <= 0.95.")
      .optional()
      .describe("Exhaust fan total efficiency fraction (default 0.65)."),
    heating_delta_t_f: z
      .number()
      .finite()
      .nonnegative("heating_delta_t_f must be >= 0 degF.")
      .max(150, "heating_delta_t_f must be <= 150 degF.")
      .optional()
      .describe("Optional winter indoor-to-outdoor temperature difference in degF for makeup air sensible heating load (MBH)."),
    cooling_delta_t_f: z
      .number()
      .finite()
      .nonnegative("cooling_delta_t_f must be >= 0 degF.")
      .max(80, "cooling_delta_t_f must be <= 80 degF.")
      .optional()
      .describe("Optional summer outdoor-to-indoor sensible temperature difference in degF for makeup air cooling load (tons)."),
    cooling_enthalpy_delta_btu_lb: z
      .number()
      .finite()
      .nonnegative("cooling_enthalpy_delta_btu_lb must be >= 0 Btu/lb.")
      .max(60, "cooling_enthalpy_delta_btu_lb must be <= 60 Btu/lb.")
      .optional()
      .describe("Optional summer total enthalpy difference in Btu/lb for total (sensible + latent) makeup air cooling load (tons)."),
  })
  .strict()
  .superRefine((input, ctx) => {
    const hasGroups = input.hood_groups !== undefined;
    const hasShorthand =
      input.hood_type !== undefined ||
      input.hood_count !== undefined ||
      input.nominal_width_ft !== undefined ||
      input.clear_sash_width_ft !== undefined ||
      input.interior_depth_ft !== undefined ||
      input.design_sash_height_in !== undefined ||
      input.min_sash_height_in !== undefined ||
      input.face_velocity_fpm !== undefined;

    if (hasGroups && hasShorthand) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hood_groups"],
        message: "Provide either hood_groups or single-group shorthand fields (hood_type, hood_count, nominal_width_ft), not both.",
      });
    } else if (!hasGroups && !hasShorthand) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hood_groups"],
        message: "Provide either hood_groups or single-group shorthand fields (hood_type, hood_count, nominal_width_ft).",
      });
    } else if (!hasGroups && hasShorthand) {
      const check = labHoodGroupInputSchema.safeParse({
        hood_type: input.hood_type,
        hood_count: input.hood_count,
        nominal_width_ft: input.nominal_width_ft,
        ...(input.clear_sash_width_ft !== undefined ? { clear_sash_width_ft: input.clear_sash_width_ft } : {}),
        ...(input.interior_depth_ft !== undefined ? { interior_depth_ft: input.interior_depth_ft } : {}),
        ...(input.design_sash_height_in !== undefined ? { design_sash_height_in: input.design_sash_height_in } : {}),
        ...(input.min_sash_height_in !== undefined ? { min_sash_height_in: input.min_sash_height_in } : {}),
        ...(input.face_velocity_fpm !== undefined ? { face_velocity_fpm: input.face_velocity_fpm } : {}),
      });
      if (!check.success) {
        for (const issue of check.error.issues) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: issue.path,
            message: issue.message,
          });
        }
      }
    }

    const occAch = input.min_occupied_ach ?? DEFAULT_MIN_OCCUPIED_ACH;
    const unoccAch = input.min_unoccupied_ach ?? DEFAULT_MIN_UNOCCUPIED_ACH;
    if (unoccAch > occAch) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["min_unoccupied_ach"],
        message: `min_unoccupied_ach (${unoccAch} ACH) cannot exceed min_occupied_ach (${occAch} ACH).`,
      });
    }
  });

export type LabHoodGroupInput = z.input<typeof labHoodGroupInputSchema>;
export type LabFumeHoodExhaustInput = z.input<typeof labFumeHoodExhaustInputSchema>;
export type ParsedLabFumeHoodExhaustInput = z.output<typeof labFumeHoodExhaustInputSchema>;

export interface LabHoodGroupResult {
  readonly index: number;
  readonly label: string;
  readonly hoodType: LabHoodType;
  readonly hoodCount: number;
  readonly nominalWidthFt: number;
  readonly clearSashWidthFt: number;
  readonly interiorDepthFt: number;
  readonly interiorWorkAreaSf: number;
  readonly designSashHeightIn: number;
  readonly minSashHeightIn: number;
  readonly designSashAreaSf: number;
  readonly minSashAreaSf: number;
  readonly faceVelocityFpm: number;
  readonly faceVelocityWithinRecommendedBand: boolean;
  readonly faceVelocityOk: boolean;
  readonly minZ95FloorPerHoodCfm: number;
  readonly designPerHoodCfm: number;
  readonly minStandbyPerHoodCfm: number;
  readonly groupPeakCfm: number;
  readonly groupMinStandbyCfm: number;
}

export interface LabFumeHoodExhaustResult {
  readonly mark: string | null;
  readonly labName: string | null;
  readonly basis: string | null;
  readonly status: LabFumeHoodExhaustStatus;
  readonly overallPass: boolean;
  readonly failedChecks: readonly string[];
  readonly compliance: {
    readonly faceVelocityOk: boolean;
    readonly minAchOk: boolean;
    readonly negativePressureOk: boolean;
    readonly stackHeightOk: boolean;
    readonly stackExitVelocityOk: boolean;
    readonly ductTransportVelocityOk: boolean;
    readonly overallPass: boolean;
  };
  readonly hoodGroups: readonly LabHoodGroupResult[];
  readonly exhaustDemand: {
    readonly totalHoodCount: number;
    readonly hasCavHood: boolean;
    readonly allCavHoods: boolean;
    readonly diversityFactor: number;
    readonly diversityDefaulted: boolean;
    readonly totalPeakHoodCfm: number;
    readonly diversifiedHoodExhaustCfm: number;
    readonly minimumHoodExhaustCfm: number;
    readonly auxGeneralExhaustCfm: number;
  };
  readonly roomBalance: {
    readonly labAreaSf: number;
    readonly ceilingHeightFt: number;
    readonly labVolumeCf: number;
    readonly minOccupiedAch: number;
    readonly minUnoccupiedAch: number;
    readonly minOccupiedAchCfm: number;
    readonly minUnoccupiedAchCfm: number;
    readonly occupiedExhaustCfm: number;
    readonly unoccupiedExhaustCfm: number;
    readonly governingExhaustDriver: LabExhaustDriver;
    readonly actualOccupiedAch: number;
    readonly actualUnoccupiedAch: number;
    readonly roomPressureMode: LabRoomPressureMode;
    readonly requiredOffsetCfm: number;
    readonly actualOffsetCfm: number;
    readonly actualOffsetPct: number;
    readonly supplyMakeupCfm: number;
    readonly supplyAutoBalanced: boolean;
    readonly heatingDeltaTF: number | null;
    readonly coolingDeltaTF: number | null;
    readonly coolingEnthalpyDeltaBtuLb: number | null;
    readonly heatingMbh: number | null;
    readonly coolingTons: number | null;
  };
  readonly ductAndStack: {
    readonly headerDuctDiameterIn: number;
    readonly headerDuctAutoSized: boolean;
    readonly targetDuctVelocityFpm: number;
    readonly headerDuctAreaSf: number;
    readonly headerDuctVelocityFpm: number;
    readonly headerDuctTurndownVelocityFpm: number;
    readonly stackHeightAboveRoofFt: number;
    readonly stackDiameterIn: number;
    readonly stackAutoSized: boolean;
    readonly stackAreaSf: number;
    readonly bypassDilutionAirCfm: number;
    readonly stackDesignCfm: number;
    readonly stackTurndownCfm: number;
    readonly stackExitVelocityFpm: number;
    readonly stackTurndownExitVelocityFpm: number;
    readonly designWindMph: number;
    readonly windVelocityFpm: number;
    readonly plumeRiseFt: number;
    readonly effectiveStackHeightFt: number;
  };
  readonly fanPower: {
    readonly fanTotalStaticPressureInWc: number;
    readonly fanEfficiency: number;
    readonly fanBhp: number;
    readonly fanMotorHp: number;
    readonly redundantFanRequired: boolean;
    readonly redundancyBasis: string;
  };
  readonly assumptions: readonly string[];
}

const CITE_Z95_HOOD = [
  methodCite(
    "ANSI/ASSP Z9.5-2022 §4 & §5",
    "Laboratory chemical fume hood face velocity band (60-120 fpm recommended, <= 150 fpm turbulence limit) and minimum 25 cfm/ft² interior work-surface exhaust",
  ),
];
const CITE_ASHRAE_DIVERSITY = [
  methodCite(
    "ASHRAE Laboratory Design Guide (2nd Ed.) Ch. 3 & Ch. 4",
    "VAV sash diversity factor for multi-hood laboratories and simultaneous peak vs. minimum standby demand",
  ),
];
const CITE_ROOM_BALANCE = [
  methodCite(
    "ANSI/ASSP Z9.5-2022 §5.2 / NFPA 45-2024 Ch. 7",
    "Minimum laboratory room air change rates (6 ACH occupied / 4 ACH unoccupied default) and continuous negative room pressurization offset relative to adjacent spaces",
  ),
];
const CITE_IMC_DUCT = [
  methodCite(
    "IMC §510 / ASHRAE Laboratory Design Guide (2nd Ed.)",
    "Hazardous exhaust header duct transport velocity (>= 1,000 fpm minimum; 1,500-2,000 fpm design target)",
  ),
];
const CITE_STACK_PLUME = [
  methodCite(
    "ANSI/ASSP Z9.5-2022 §5.4 / NFPA 45-2024 / ASHRAE Handbook—Fundamentals Ch. 24",
    "Rooftop hazardous exhaust stack >= 10 ft above adjacent roof line, >= 3,000 fpm exit velocity to avoid wake downwash, and Briggs momentum plume rise Δh = 3·d_s·(V_e / U_wind)",
  ),
];
const CITE_FAN_POWER = [
  methodCite(
    "ASHRAE Handbook—HVAC Systems & Equipment / NFPA 45-2024",
    "Exhaust fan brake horsepower BHP = (CFM * TSP) / (6356 * eta), NEMA motor sizing, and N+1 exhaust fan redundancy advisory for hazardous chemical labs",
  ),
];

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function roundDuctAreaSf(diameterIn: number): number {
  const radiusFt = diameterIn / 24;
  return Math.PI * radiusFt * radiusFt;
}

function autoSizeHeaderDuctIn(cfm: number, targetFpm: number): number {
  const idealIn = 12 * Math.sqrt((4 * cfm) / (Math.PI * targetFpm));
  let best: number = STANDARD_ROUND_DUCT_IN[STANDARD_ROUND_DUCT_IN.length - 1] ?? 72;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const d of STANDARD_ROUND_DUCT_IN) {
    const v = cfm / roundDuctAreaSf(d);
    if (v < IMC_510_MIN_DUCT_VELOCITY_FPM) continue;
    const diff = Math.abs(d - idealIn);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = d;
    }
  }
  if (bestDiff === Number.POSITIVE_INFINITY) {
    return STANDARD_ROUND_DUCT_IN[0] ?? 6;
  }
  return best;
}

function autoSizeStackDiameterIn(cfm: number): number {
  const maxDiaFor3000 = 12 * Math.sqrt((4 * cfm) / (Math.PI * ANSI_Z95_MIN_STACK_EXIT_VELOCITY_FPM));
  return Math.max(4, Math.floor(maxDiaFor3000));
}

function nextStandardMotorHp(requiredHp: number): number {
  for (const hp of STANDARD_MOTOR_HP_STEPS) {
    if (hp >= requiredHp - 1e-9) return hp;
  }
  return Math.ceil(requiredHp / 25) * 25;
}

function defaultFaceVelocity(hoodType: LabHoodType): number {
  return hoodType === "high_performance_low_flow" ? 80 : 100;
}

function hoodTypeLabel(hoodType: LabHoodType): string {
  switch (hoodType) {
    case "standard_vav":
      return "Standard VAV";
    case "high_performance_low_flow":
      return "High-Performance Low-Flow";
    case "cav_bypass":
      return "CAV Bypass";
    case "walk_in":
      return "Walk-In";
  }
}

export function normalizeHoodGroups(input: ParsedLabFumeHoodExhaustInput): readonly LabHoodGroupInput[] {
  if (input.hood_groups !== undefined) return input.hood_groups;
  if (input.hood_type === undefined || input.hood_count === undefined || input.nominal_width_ft === undefined) {
    throw new Error("Single-group shorthand requires hood_type, hood_count, and nominal_width_ft.");
  }
  return [
    {
      hood_type: input.hood_type,
      hood_count: input.hood_count,
      nominal_width_ft: input.nominal_width_ft,
      ...(input.clear_sash_width_ft !== undefined ? { clear_sash_width_ft: input.clear_sash_width_ft } : {}),
      ...(input.interior_depth_ft !== undefined ? { interior_depth_ft: input.interior_depth_ft } : {}),
      ...(input.design_sash_height_in !== undefined ? { design_sash_height_in: input.design_sash_height_in } : {}),
      ...(input.min_sash_height_in !== undefined ? { min_sash_height_in: input.min_sash_height_in } : {}),
      ...(input.face_velocity_fpm !== undefined ? { face_velocity_fpm: input.face_velocity_fpm } : {}),
    },
  ];
}

/**
 * Pure ANSI/ASSP Z9.5 / NFPA 45 / ASHRAE Lab Design Guide / IMC §510 solver.
 * Shared by both `mech.lab_fume_hood_exhaust` (`CALC_POINT`) and the live
 * calculation sheet block (`CALC_SHEET_POINT`) so their outputs cannot diverge.
 */
export function solveLabFumeHoodExhaust(
  input: ParsedLabFumeHoodExhaustInput,
): CalcOutput<LabFumeHoodExhaustResult> {
  const rawGroups = normalizeHoodGroups(input);

  const hoodGroups: LabHoodGroupResult[] = rawGroups.map((g, idx) => {
    const clearSashWidthFt =
      g.clear_sash_width_ft ?? Math.max(1, roundTo(g.nominal_width_ft - DEFAULT_SIDE_POST_DEDUCTION_FT, 4));
    const interiorDepthFt =
      g.interior_depth_ft ?? (g.hood_type === "walk_in" ? DEFAULT_WALK_IN_HOOD_DEPTH_FT : DEFAULT_BENCH_HOOD_DEPTH_FT);
    const designSashHeightIn = g.design_sash_height_in ?? (g.hood_type === "walk_in" ? 28 : 18);
    const minSashHeightIn = g.min_sash_height_in ?? 2;
    const faceVelocityFpm = g.face_velocity_fpm ?? defaultFaceVelocity(g.hood_type);

    const interiorWorkAreaSf = clearSashWidthFt * interiorDepthFt;
    const designSashAreaSf = clearSashWidthFt * (designSashHeightIn / 12);
    const minSashAreaSf = clearSashWidthFt * (minSashHeightIn / 12);

    const minZ95FloorPerHoodCfm = ANSI_Z95_MIN_HOOD_CFM_PER_SF * interiorWorkAreaSf;
    const designPerHoodCfm = Math.max(designSashAreaSf * faceVelocityFpm, minZ95FloorPerHoodCfm);
    const minStandbyPerHoodCfm =
      g.hood_type === "cav_bypass"
        ? designPerHoodCfm
        : Math.max(minSashAreaSf * faceVelocityFpm, minZ95FloorPerHoodCfm);

    const groupPeakCfm = g.hood_count * designPerHoodCfm;
    const groupMinStandbyCfm = g.hood_count * minStandbyPerHoodCfm;

    const faceVelocityWithinRecommendedBand =
      faceVelocityFpm >= ANSI_Z95_MIN_FACE_VELOCITY_FPM &&
      faceVelocityFpm <= ANSI_Z95_RECOMMENDED_MAX_FACE_VELOCITY_FPM;
    const faceVelocityOk =
      faceVelocityFpm >= ANSI_Z95_MIN_FACE_VELOCITY_FPM &&
      faceVelocityFpm <= ANSI_Z95_MAX_TURBULENCE_FACE_VELOCITY_FPM;

    return {
      index: idx + 1,
      label: g.label ?? `${g.nominal_width_ft} ft ${hoodTypeLabel(g.hood_type)}`,
      hoodType: g.hood_type,
      hoodCount: g.hood_count,
      nominalWidthFt: g.nominal_width_ft,
      clearSashWidthFt,
      interiorDepthFt,
      interiorWorkAreaSf,
      designSashHeightIn,
      minSashHeightIn,
      designSashAreaSf,
      minSashAreaSf,
      faceVelocityFpm,
      faceVelocityWithinRecommendedBand,
      faceVelocityOk,
      minZ95FloorPerHoodCfm,
      designPerHoodCfm,
      minStandbyPerHoodCfm,
      groupPeakCfm,
      groupMinStandbyCfm,
    };
  });

  const totalHoodCount = hoodGroups.reduce((s, g) => s + g.hoodCount, 0);
  const hasCavHood = hoodGroups.some((g) => g.hoodType === "cav_bypass");
  const allCavHoods = hoodGroups.every((g) => g.hoodType === "cav_bypass");
  const diversityDefaulted = input.diversity_factor === undefined;
  const diversityFactor = input.diversity_factor ?? (allCavHoods || totalHoodCount <= 2 ? 1.0 : 0.75);

  const totalPeakHoodCfm = hoodGroups.reduce((s, g) => s + g.groupPeakCfm, 0);
  const minimumHoodExhaustCfm = hoodGroups.reduce((s, g) => s + g.groupMinStandbyCfm, 0);
  const diversifiedHoodExhaustCfm = totalPeakHoodCfm * diversityFactor;
  const auxGeneralExhaustCfm = input.aux_general_exhaust_cfm ?? 0;

  // Room ACH & negative pressurization balance
  const labAreaSf = input.lab_area_sf;
  const ceilingHeightFt = input.ceiling_height_ft ?? 10;
  const labVolumeCf = labAreaSf * ceilingHeightFt;
  const minOccupiedAch = input.min_occupied_ach ?? DEFAULT_MIN_OCCUPIED_ACH;
  const minUnoccupiedAch = input.min_unoccupied_ach ?? DEFAULT_MIN_UNOCCUPIED_ACH;
  const minOccupiedAchCfm = (minOccupiedAch * labVolumeCf) / 60;
  const minUnoccupiedAchCfm = (minUnoccupiedAch * labVolumeCf) / 60;

  const occupiedHoodPlusAuxCfm = Math.max(diversifiedHoodExhaustCfm, minimumHoodExhaustCfm) + auxGeneralExhaustCfm;
  const occupiedExhaustCfm = Math.max(occupiedHoodPlusAuxCfm, minOccupiedAchCfm);
  const unoccupiedExhaustCfm = Math.max(minimumHoodExhaustCfm + auxGeneralExhaustCfm, minUnoccupiedAchCfm);
  const governingExhaustDriver: LabExhaustDriver =
    occupiedHoodPlusAuxCfm >= minOccupiedAchCfm ? "fume_hoods" : "room_ach";

  const actualOccupiedAch = (occupiedExhaustCfm * 60) / labVolumeCf;
  const actualUnoccupiedAch = (unoccupiedExhaustCfm * 60) / labVolumeCf;

  const roomPressureMode: LabRoomPressureMode = input.room_pressure_mode ?? "negative_standard";
  const defaultMinOffset = roomPressureMode === "negative_containment" ? 150 : 100;
  const minOffsetFloor = input.min_makeup_offset_cfm ?? defaultMinOffset;
  const offsetPctFraction =
    roomPressureMode === "negative_containment"
      ? 0.15
      : roomPressureMode === "negative_standard"
        ? 0.1
        : (input.custom_offset_pct ?? 0) / 100;
  const requiredOffsetCfm = Math.max(minOffsetFloor, offsetPctFraction * occupiedExhaustCfm);

  const supplyAutoBalanced = input.supplied_makeup_cfm === undefined;
  const supplyMakeupCfm =
    input.supplied_makeup_cfm !== undefined
      ? input.supplied_makeup_cfm
      : Math.max(0, occupiedExhaustCfm - requiredOffsetCfm);
  const actualOffsetCfm = occupiedExhaustCfm - supplyMakeupCfm;
  const actualOffsetPct = occupiedExhaustCfm > 0 ? (actualOffsetCfm / occupiedExhaustCfm) * 100 : 0;

  const heatingDeltaTF = input.heating_delta_t_f ?? null;
  const coolingDeltaTF = input.cooling_delta_t_f ?? null;
  const coolingEnthalpyDeltaBtuLb = input.cooling_enthalpy_delta_btu_lb ?? null;
  const heatingMbh = heatingDeltaTF !== null ? (1.08 * supplyMakeupCfm * heatingDeltaTF) / 1000 : null;
  const coolingTons =
    coolingEnthalpyDeltaBtuLb !== null
      ? (4.5 * supplyMakeupCfm * coolingEnthalpyDeltaBtuLb) / 12000
      : coolingDeltaTF !== null
        ? (1.08 * supplyMakeupCfm * coolingDeltaTF) / 12000
        : null;

  // Hazardous exhaust header duct & rooftop stack
  const targetDuctVelocityFpm = input.target_duct_velocity_fpm ?? DEFAULT_TARGET_DUCT_VELOCITY_FPM;
  const headerDuctAutoSized = input.header_duct_diameter_in === undefined;
  const headerDuctDiameterIn =
    input.header_duct_diameter_in ?? autoSizeHeaderDuctIn(occupiedExhaustCfm, targetDuctVelocityFpm);
  const headerDuctAreaSf = roundDuctAreaSf(headerDuctDiameterIn);
  const headerDuctVelocityFpm = occupiedExhaustCfm / headerDuctAreaSf;
  const headerDuctTurndownVelocityFpm = unoccupiedExhaustCfm / headerDuctAreaSf;

  const stackHeightAboveRoofFt = input.stack_height_above_roof_ft ?? ANSI_Z95_MIN_STACK_HEIGHT_FT;
  const bypassDilutionAirCfm = input.bypass_dilution_air_cfm ?? 0;
  const stackDesignCfm = occupiedExhaustCfm + bypassDilutionAirCfm;
  const stackTurndownCfm = unoccupiedExhaustCfm + bypassDilutionAirCfm;
  const stackAutoSized = input.stack_diameter_in === undefined;
  const stackDiameterIn = input.stack_diameter_in ?? autoSizeStackDiameterIn(stackDesignCfm);
  const stackAreaSf = roundDuctAreaSf(stackDiameterIn);
  const stackExitVelocityFpm = stackDesignCfm / stackAreaSf;
  const stackTurndownExitVelocityFpm = stackTurndownCfm / stackAreaSf;

  const designWindMph = input.design_wind_mph ?? DEFAULT_DESIGN_WIND_MPH;
  const windVelocityFpm = designWindMph * FPM_PER_MPH;
  const stackDiameterFt = stackDiameterIn / 12;
  const plumeRiseFt = 3 * stackDiameterFt * (stackExitVelocityFpm / windVelocityFpm);
  const effectiveStackHeightFt = stackHeightAboveRoofFt + plumeRiseFt;

  // Exhaust fan BHP, motor HP & N+1 redundancy advisory
  const fanTotalStaticPressureInWc = input.fan_total_static_pressure_in_wc ?? DEFAULT_FAN_TSP_IN_WC;
  const fanEfficiency = input.fan_efficiency ?? DEFAULT_FAN_EFFICIENCY;
  const fanBhp = (stackDesignCfm * fanTotalStaticPressureInWc) / (FAN_POWER_CONSTANT * fanEfficiency);
  const fanMotorHp = nextStandardMotorHp(fanBhp * 1.1);
  const redundantFanRequired = true;
  const redundancyBasis =
    "N+1 exhaust fan redundancy recommended (1 active + 1 standby manifolded fan with isolation dampers) per ANSI/ASSP Z9.5 & NFPA 45 for hazardous chemical laboratories.";

  // Compliance checks
  const faceVelocityOk = hoodGroups.every((g) => g.faceVelocityOk);
  const minAchOk =
    actualOccupiedAch >= minOccupiedAch - 1e-9 && actualUnoccupiedAch >= minUnoccupiedAch - 1e-9;
  const negativePressureOk =
    actualOffsetCfm > 0 &&
    actualOffsetCfm >= requiredOffsetCfm - 1e-6 &&
    supplyMakeupCfm < occupiedExhaustCfm;
  const stackHeightOk = stackHeightAboveRoofFt >= ANSI_Z95_MIN_STACK_HEIGHT_FT - 1e-9;
  const stackExitVelocityOk = stackExitVelocityFpm >= ANSI_Z95_MIN_STACK_EXIT_VELOCITY_FPM - 1e-6;
  const ductTransportVelocityOk = headerDuctVelocityFpm >= IMC_510_MIN_DUCT_VELOCITY_FPM - 1e-6;

  const failedChecks: string[] = [];
  if (!faceVelocityOk) failedChecks.push("face_velocity");
  if (!minAchOk) failedChecks.push("min_ach");
  if (!negativePressureOk) failedChecks.push("negative_pressure");
  if (!stackHeightOk) failedChecks.push("stack_height");
  if (!stackExitVelocityOk) failedChecks.push("stack_exit_velocity");
  if (!ductTransportVelocityOk) failedChecks.push("duct_transport_velocity");

  const overallPass = failedChecks.length === 0;
  const status: LabFumeHoodExhaustStatus = overallPass ? "pass" : "fail";

  // Engineering issues & advisories
  const issues: CalcIssue[] = [];

  for (const g of hoodGroups) {
    if (g.faceVelocityFpm < ANSI_Z95_MIN_FACE_VELOCITY_FPM) {
      issues.push({
        severity: "error",
        message: `Hood group "${g.label}": face velocity ${roundTo(g.faceVelocityFpm, 1)} fpm is below ANSI/ASSP Z9.5 minimum ${ANSI_Z95_MIN_FACE_VELOCITY_FPM} fpm (inadequate containment capture).`,
        cite: CITE_Z95_HOOD,
      });
    } else if (g.faceVelocityFpm > ANSI_Z95_MAX_TURBULENCE_FACE_VELOCITY_FPM) {
      issues.push({
        severity: "error",
        message: `Hood group "${g.label}": face velocity ${roundTo(g.faceVelocityFpm, 1)} fpm exceeds ANSI/ASSP Z9.5 maximum ${ANSI_Z95_MAX_TURBULENCE_FACE_VELOCITY_FPM} fpm turbulence limit (wake eddy rollback degrades containment).`,
        cite: CITE_Z95_HOOD,
      });
    } else if (g.faceVelocityFpm > ANSI_Z95_RECOMMENDED_MAX_FACE_VELOCITY_FPM) {
      issues.push({
        severity: "warning",
        message: `Hood group "${g.label}": face velocity ${roundTo(g.faceVelocityFpm, 1)} fpm exceeds ANSI/ASSP Z9.5 recommended 60-120 fpm band (excessive conditioned air energy penalty).`,
        cite: CITE_Z95_HOOD,
      });
    }
  }

  if (diversityFactor < ASHRAE_MIN_DIVERSITY_ADVISORY) {
    issues.push({
      severity: "warning",
      message: `VAV sash diversity factor ${roundTo(diversityFactor, 2)} is below ${ASHRAE_MIN_DIVERSITY_ADVISORY.toFixed(2)}: verify simultaneous sash usage diversity to avoid exhaust starvation under peak research occupancy.`,
      cite: CITE_ASHRAE_DIVERSITY,
    });
  }
  if (hasCavHood && diversityFactor < 1.0) {
    issues.push({
      severity: "warning",
      message: `diversity_factor ${roundTo(diversityFactor, 2)} < 1.00 applied to a lab containing CAV bypass fume hood(s): CAV hoods cannot diversify exhaust airflow; use 1.00 or convert hoods to VAV.`,
      cite: CITE_ASHRAE_DIVERSITY,
    });
  }
  if (minOccupiedAch < DEFAULT_MIN_OCCUPIED_ACH) {
    issues.push({
      severity: "warning",
      message: `Specified min_occupied_ach (${roundTo(minOccupiedAch, 1)} ACH) is below the typical ${DEFAULT_MIN_OCCUPIED_ACH} ACH occupied lab baseline; confirm hazard risk assessment per ANSI/ASSP Z9.5.`,
      cite: CITE_ROOM_BALANCE,
    });
  }
  if (!negativePressureOk) {
    issues.push({
      severity: "error",
      message: `Negative room pressurization failed: supply makeup ${roundTo(supplyMakeupCfm, 1)} cfm vs. exhaust ${roundTo(occupiedExhaustCfm, 1)} cfm yields offset ${roundTo(actualOffsetCfm, 1)} cfm (required >= ${roundTo(requiredOffsetCfm, 1)} cfm negative offset so lab stays negative to adjacent corridor).`,
      cite: CITE_ROOM_BALANCE,
    });
  }
  if (!ductTransportVelocityOk) {
    issues.push({
      severity: "error",
      message: `Main hazardous exhaust header velocity ${roundTo(headerDuctVelocityFpm, 1)} fpm in ${headerDuctDiameterIn} in duct is below IMC §510 minimum transport velocity (${IMC_510_MIN_DUCT_VELOCITY_FPM} fpm).`,
      cite: CITE_IMC_DUCT,
    });
  } else if (
    headerDuctVelocityFpm < ASHRAE_TARGET_DUCT_VELOCITY_MIN_FPM ||
    headerDuctVelocityFpm > ASHRAE_TARGET_DUCT_VELOCITY_MAX_FPM
  ) {
    issues.push({
      severity: "warning",
      message: `Header exhaust duct velocity ${roundTo(headerDuctVelocityFpm, 1)} fpm in ${headerDuctDiameterIn} in duct is outside the ASHRAE Lab Design Guide 1,500-2,000 fpm target band.`,
      cite: CITE_IMC_DUCT,
    });
  }
  if (headerDuctTurndownVelocityFpm < IMC_510_MIN_DUCT_VELOCITY_FPM) {
    issues.push({
      severity: "warning",
      message: `Unoccupied turndown header duct velocity drops to ${roundTo(headerDuctTurndownVelocityFpm, 1)} fpm (< ${IMC_510_MIN_DUCT_VELOCITY_FPM} fpm); evaluate minimum branch velocity or corrosion-resistant drain slope for condensable vapors.`,
      cite: CITE_IMC_DUCT,
    });
  }
  if (!stackHeightOk) {
    issues.push({
      severity: "error",
      message: `Rooftop exhaust stack height ${roundTo(stackHeightAboveRoofFt, 2)} ft is below ANSI/ASSP Z9.5 & NFPA 45 minimum ${ANSI_Z95_MIN_STACK_HEIGHT_FT} ft above adjacent roof line.`,
      cite: CITE_STACK_PLUME,
    });
  }
  if (!stackExitVelocityOk) {
    issues.push({
      severity: "error",
      message: `Rooftop stack exit velocity ${roundTo(stackExitVelocityFpm, 1)} fpm is below ANSI/ASSP Z9.5 minimum ${ANSI_Z95_MIN_STACK_EXIT_VELOCITY_FPM} fpm (roof wake downwash and outdoor-air intake re-entrainment risk).`,
      cite: CITE_STACK_PLUME,
    });
  } else if (stackTurndownExitVelocityFpm < ANSI_Z95_MIN_STACK_EXIT_VELOCITY_FPM) {
    issues.push({
      severity: "warning",
      message: `Unoccupied turndown stack exit velocity drops to ${roundTo(stackTurndownExitVelocityFpm, 1)} fpm (< ${ANSI_Z95_MIN_STACK_EXIT_VELOCITY_FPM} fpm); consider a high-plume bypass dilution damper or staged fan manifold to maintain exit momentum.`,
      cite: CITE_STACK_PLUME,
    });
  }

  issues.push({
    severity: "info",
    message: redundancyBasis,
    cite: CITE_FAN_POWER,
  });

  const steps: CalcStep[] = [
    {
      label: "Fume hood face velocity and peak / standby exhaust",
      detail: `${totalHoodCount} hood(s) across ${hoodGroups.length} group(s): peak = ${roundTo(totalPeakHoodCfm, 1)} cfm, diversity = ${roundTo(diversityFactor, 2)} -> diversified hood exhaust = ${roundTo(diversifiedHoodExhaustCfm, 1)} cfm; standby floor (>= 25 cfm/sf work surface) = ${roundTo(minimumHoodExhaustCfm, 1)} cfm; aux exhaust = ${roundTo(auxGeneralExhaustCfm, 1)} cfm.`,
      cite: [...CITE_Z95_HOOD, ...CITE_ASHRAE_DIVERSITY],
    },
    {
      label: "Room ACH, negative pressurization offset, and makeup air",
      detail: `Room volume = ${roundTo(labVolumeCf, 0)} cf (${roundTo(labAreaSf, 0)} sf x ${roundTo(ceilingHeightFt, 1)} ft). Min occupied (${minOccupiedAch} ACH) = ${roundTo(minOccupiedAchCfm, 1)} cfm; governing occupied exhaust = ${roundTo(occupiedExhaustCfm, 1)} cfm (${governingExhaustDriver}, ${roundTo(actualOccupiedAch, 2)} ACH); unoccupied = ${roundTo(unoccupiedExhaustCfm, 1)} cfm (${roundTo(actualUnoccupiedAch, 2)} ACH). Mode ${roomPressureMode}: offset = ${roundTo(actualOffsetCfm, 1)} cfm (${roundTo(actualOffsetPct, 1)}%), conditioned makeup supply = ${roundTo(supplyMakeupCfm, 1)} cfm.`,
      cite: CITE_ROOM_BALANCE,
    },
    {
      label: "Hazardous exhaust header duct and rooftop stack plume rise",
      detail: `${headerDuctDiameterIn} in header duct (${headerDuctAutoSized ? "auto-sized" : "specified"}) -> ${roundTo(headerDuctVelocityFpm, 1)} fpm design (${roundTo(headerDuctTurndownVelocityFpm, 1)} fpm turndown). ${stackDiameterIn} in stack (${stackAutoSized ? "auto-sized" : "specified"}) at ${roundTo(stackHeightAboveRoofFt, 1)} ft above roof with ${roundTo(bypassDilutionAirCfm, 0)} cfm bypass dilution -> ${roundTo(stackDesignCfm, 1)} cfm, V_exit = ${roundTo(stackExitVelocityFpm, 1)} fpm (turndown ${roundTo(stackTurndownExitVelocityFpm, 1)} fpm). Briggs plume rise at ${designWindMph} mph (${roundTo(windVelocityFpm, 0)} fpm) = ${roundTo(plumeRiseFt, 2)} ft -> H_eff = ${roundTo(effectiveStackHeightFt, 2)} ft.`,
      cite: [...CITE_IMC_DUCT, ...CITE_STACK_PLUME],
    },
    {
      label: "Exhaust fan brake horsepower and N+1 redundancy",
      detail: `Fan flow = ${roundTo(stackDesignCfm, 1)} cfm at ${fanTotalStaticPressureInWc} in. w.c. TSP and ${roundTo(fanEfficiency * 100, 1)}% efficiency -> ${roundTo(fanBhp, 2)} BHP (select ${fanMotorHp} HP NEMA motor with 10% margin; N+1 redundant fan arrangement advised).`,
      cite: CITE_FAN_POWER,
    },
  ];

  // NOTE: Every CalcValue key is strictly alphabetical snake_case with ZERO digits.
  const values: CalcValue[] = [
    { key: "status", label: "Overall compliance status", value: status, unit: null, cite: [...CITE_Z95_HOOD, ...CITE_STACK_PLUME] },
    { key: "overall_pass", label: "All lab exhaust compliance checks pass", value: overallPass, unit: null, cite: [...CITE_Z95_HOOD, ...CITE_ROOM_BALANCE, ...CITE_IMC_DUCT, ...CITE_STACK_PLUME] },
    { key: "face_velocity_ok", label: "Face velocity within ANSI Z9.5 limits (60-150 fpm)", value: faceVelocityOk, unit: null, cite: CITE_Z95_HOOD },
    { key: "min_ach_ok", label: "Occupied and unoccupied minimum ACH met", value: minAchOk, unit: null, cite: CITE_ROOM_BALANCE },
    { key: "negative_pressure_ok", label: "Negative room pressurization offset met", value: negativePressureOk, unit: null, cite: CITE_ROOM_BALANCE },
    { key: "stack_height_ok", label: "Rooftop stack height >= 10 ft above roof", value: stackHeightOk, unit: null, cite: CITE_STACK_PLUME },
    { key: "stack_exit_velocity_ok", label: "Stack exit velocity >= 3,000 fpm", value: stackExitVelocityOk, unit: null, cite: CITE_STACK_PLUME },
    { key: "duct_transport_velocity_ok", label: "Header duct transport velocity >= 1,000 fpm", value: ductTransportVelocityOk, unit: null, cite: CITE_IMC_DUCT },
    { key: "total_hood_count", label: "Total fume hoods", value: totalHoodCount, unit: "ea", cite: CITE_Z95_HOOD },
    { key: "diversity_factor", label: "Applied sash diversity factor", value: roundTo(diversityFactor, 3), unit: "ratio", cite: CITE_ASHRAE_DIVERSITY },
    { key: "total_peak_hood_cfm", label: "Total undiversified peak hood exhaust", value: roundTo(totalPeakHoodCfm, 2), unit: "cfm", cite: CITE_Z95_HOOD },
    { key: "diversified_hood_exhaust_cfm", label: "Diversified fume hood exhaust", value: roundTo(diversifiedHoodExhaustCfm, 2), unit: "cfm", cite: CITE_ASHRAE_DIVERSITY },
    { key: "minimum_hood_exhaust_cfm", label: "Minimum standby fume hood exhaust", value: roundTo(minimumHoodExhaustCfm, 2), unit: "cfm", cite: CITE_Z95_HOOD },
    { key: "aux_general_exhaust_cfm", label: "Auxiliary lab general exhaust", value: roundTo(auxGeneralExhaustCfm, 2), unit: "cfm", cite: CITE_ROOM_BALANCE },
    { key: "occupied_exhaust_cfm", label: "Governing occupied room exhaust", value: roundTo(occupiedExhaustCfm, 2), unit: "cfm", cite: CITE_ROOM_BALANCE },
    { key: "unoccupied_exhaust_cfm", label: "Governing unoccupied room exhaust", value: roundTo(unoccupiedExhaustCfm, 2), unit: "cfm", cite: CITE_ROOM_BALANCE },
    { key: "governing_exhaust_driver", label: "Governing exhaust driver", value: governingExhaustDriver, unit: null, cite: CITE_ROOM_BALANCE },
    { key: "supply_makeup_cfm", label: "Required conditioned makeup supply air", value: roundTo(supplyMakeupCfm, 2), unit: "cfm", cite: CITE_ROOM_BALANCE },
    { key: "exhaust_offset_cfm", label: "Negative pressurization exhaust offset", value: roundTo(actualOffsetCfm, 2), unit: "cfm", cite: CITE_ROOM_BALANCE },
    { key: "occupied_ach", label: "Actual occupied air changes per hour (ACH)", value: roundTo(actualOccupiedAch, 2), unit: null, cite: CITE_ROOM_BALANCE },
    { key: "unoccupied_ach", label: "Actual unoccupied air changes per hour (ACH)", value: roundTo(actualUnoccupiedAch, 2), unit: null, cite: CITE_ROOM_BALANCE },
    { key: "header_duct_diameter_in", label: "Main exhaust header round duct diameter", value: headerDuctDiameterIn, unit: "in", cite: CITE_IMC_DUCT },
    { key: "header_duct_velocity_fpm", label: "Main exhaust header velocity (design)", value: roundTo(headerDuctVelocityFpm, 2), unit: "fpm", cite: CITE_IMC_DUCT },
    { key: "stack_height_above_roof_ft", label: "Rooftop exhaust stack height", value: roundTo(stackHeightAboveRoofFt, 2), unit: "ft", cite: CITE_STACK_PLUME },
    { key: "stack_diameter_in", label: "Rooftop exhaust stack nozzle diameter", value: stackDiameterIn, unit: "in", cite: CITE_STACK_PLUME },
    { key: "bypass_dilution_air_cfm", label: "Rooftop bypass dilution airflow", value: roundTo(bypassDilutionAirCfm, 2), unit: "cfm", cite: CITE_STACK_PLUME },
    { key: "stack_design_cfm", label: "Total rooftop stack discharge airflow (design)", value: roundTo(stackDesignCfm, 2), unit: "cfm", cite: CITE_STACK_PLUME },
    { key: "stack_exit_velocity_fpm", label: "Rooftop stack exit velocity (design)", value: roundTo(stackExitVelocityFpm, 2), unit: "fpm", cite: CITE_STACK_PLUME },
    { key: "stack_turndown_exit_velocity_fpm", label: "Rooftop stack exit velocity (unoccupied turndown)", value: roundTo(stackTurndownExitVelocityFpm, 2), unit: "fpm", cite: CITE_STACK_PLUME },
    { key: "plume_rise_ft", label: "Briggs momentum plume rise", value: roundTo(plumeRiseFt, 2), unit: "ft", cite: CITE_STACK_PLUME },
    { key: "effective_stack_height_ft", label: "Effective discharge stack height (h_s + plume rise)", value: roundTo(effectiveStackHeightFt, 2), unit: "ft", cite: CITE_STACK_PLUME },
    { key: "fan_bhp", label: "Exhaust fan brake horsepower (BHP)", value: roundTo(fanBhp, 2), unit: null, cite: CITE_FAN_POWER },
    { key: "fan_motor_hp", label: "Selected NEMA exhaust fan motor HP", value: fanMotorHp, unit: null, cite: CITE_FAN_POWER },
    { key: "heating_mbh", label: "Makeup air winter sensible heating load", value: heatingMbh !== null ? roundTo(heatingMbh, 2) : null, unit: "mbh", cite: CITE_ROOM_BALANCE },
    { key: "cooling_tons", label: "Makeup air summer cooling load (tons)", value: coolingTons !== null ? roundTo(coolingTons, 2) : null, unit: null, cite: CITE_ROOM_BALANCE },
    { key: "redundant_fan_required", label: "N+1 redundant exhaust fan arrangement advised", value: redundantFanRequired, unit: null, cite: CITE_FAN_POWER },
  ];

  const assumptions: string[] = [
    "Standard air density (0.075 lb/ft³; 1.08 sensible factor, 4.5 total enthalpy factor, 6,356 fan power constant).",
    "Clear sash width defaults to nominal width minus 0.833 ft (10 in total side posts); interior work-surface depth defaults to 2.5 ft (bench) or 3.5 ft (walk-in) for ANSI/ASSP Z9.5 25 cfm/ft² minimum exhaust floor.",
    "Briggs momentum plume rise Δh = 3·d_s·(V_e / U_wind) estimates neutral-stability momentum rise only; verify downwind intake dilution per ASHRAE Fundamentals Ch. 24 geometric dispersion or wind-tunnel dispersion study for critical toxic/radioactive exhaust.",
    "All chemical fume hood exhaust is 100% single-pass dedicated hazardous exhaust (zero recirculation) per NFPA 45 and IMC §510.",
    "Exhaust fan motor HP includes 10% service/drive margin rounded up to standard NEMA HP steps; N+1 redundant exhaust fan arrangement is advised.",
  ];

  const detail: LabFumeHoodExhaustResult = {
    mark: input.mark ?? null,
    labName: input.lab_name ?? null,
    basis: input.basis ?? null,
    status,
    overallPass,
    failedChecks,
    compliance: {
      faceVelocityOk,
      minAchOk,
      negativePressureOk,
      stackHeightOk,
      stackExitVelocityOk,
      ductTransportVelocityOk,
      overallPass,
    },
    hoodGroups,
    exhaustDemand: {
      totalHoodCount,
      hasCavHood,
      allCavHoods,
      diversityFactor,
      diversityDefaulted,
      totalPeakHoodCfm,
      diversifiedHoodExhaustCfm,
      minimumHoodExhaustCfm,
      auxGeneralExhaustCfm,
    },
    roomBalance: {
      labAreaSf,
      ceilingHeightFt,
      labVolumeCf,
      minOccupiedAch,
      minUnoccupiedAch,
      minOccupiedAchCfm,
      minUnoccupiedAchCfm,
      occupiedExhaustCfm,
      unoccupiedExhaustCfm,
      governingExhaustDriver,
      actualOccupiedAch,
      actualUnoccupiedAch,
      roomPressureMode,
      requiredOffsetCfm,
      actualOffsetCfm,
      actualOffsetPct,
      supplyMakeupCfm,
      supplyAutoBalanced,
      heatingDeltaTF,
      coolingDeltaTF,
      coolingEnthalpyDeltaBtuLb,
      heatingMbh,
      coolingTons,
    },
    ductAndStack: {
      headerDuctDiameterIn,
      headerDuctAutoSized,
      targetDuctVelocityFpm,
      headerDuctAreaSf,
      headerDuctVelocityFpm,
      headerDuctTurndownVelocityFpm,
      stackHeightAboveRoofFt,
      stackDiameterIn,
      stackAutoSized,
      stackAreaSf,
      bypassDilutionAirCfm,
      stackDesignCfm,
      stackTurndownCfm,
      stackExitVelocityFpm,
      stackTurndownExitVelocityFpm,
      designWindMph,
      windVelocityFpm,
      plumeRiseFt,
      effectiveStackHeightFt,
    },
    fanPower: {
      fanTotalStaticPressureInWc,
      fanEfficiency,
      fanBhp,
      fanMotorHp,
      redundantFanRequired,
      redundancyBasis,
    },
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const labFumeHoodExhaustCalc = defineCalc({
  id: LAB_FUME_HOOD_EXHAUST_CALC_ID,
  version: LAB_FUME_HOOD_EXHAUST_VERSION,
  domain: "mechanical",
  title: "Laboratory fume hood exhaust, VAV diversity, makeup air & rooftop stack plume rise (ANSI Z9.5 / NFPA 45)",
  summary:
    "Sizes laboratory chemical fume hood exhaust per ANSI/ASSP Z9.5, NFPA 45, ASHRAE Laboratory Design Guide, and IMC §510: evaluates hood face velocity (60-120 fpm band, <= 150 fpm turbulence limit), 25 cfm/ft² standby floor, VAV sash diversity, occupied/unoccupied room ACH, negative room pressurization makeup air offset and conditioning loads, hazardous exhaust header duct transport velocity (>= 1,000 fpm), rooftop stack height (>= 10 ft), stack exit velocity (>= 3,000 fpm with optional high-plume bypass dilution), Briggs momentum plume rise, and N+1 exhaust fan power.",
  codeFamily: null,
  needsModel: false,
  input: labFumeHoodExhaustInputSchema,
  example: {
    mark: "LAB-1",
    lab_name: "Research Chemistry VAV Lab",
    basis: "ANSI/ASSP Z9.5-2022, NFPA 45, ASHRAE Lab Design Guide (2nd Ed.), IMC §510",
    hood_groups: [
      {
        label: "6 ft High-Performance VAV Hoods",
        hood_type: "high_performance_low_flow",
        hood_count: 6,
        nominal_width_ft: 6,
        design_sash_height_in: 18,
        min_sash_height_in: 2,
        face_velocity_fpm: 80,
      },
    ],
    diversity_factor: 0.75,
    lab_area_sf: 2400,
    ceiling_height_ft: 10,
    min_occupied_ach: 6,
    min_unoccupied_ach: 4,
    room_pressure_mode: "negative_standard",
    header_duct_diameter_in: 18,
    stack_height_above_roof_ft: 12,
    stack_diameter_in: 12.5,
    design_wind_mph: 10,
    fan_total_static_pressure_in_wc: 4.0,
    fan_efficiency: 0.65,
    heating_delta_t_f: 55,
    cooling_delta_t_f: 20,
  },
  references: LAB_FUME_HOOD_EXHAUST_REFERENCES,
  run(input) {
    return solveLabFumeHoodExhaust(input);
  },
});

export const LAB_FUME_HOOD_EXHAUST_CALCS = [labFumeHoodExhaustCalc] as const;
