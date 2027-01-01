// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, methodCite, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import { CLEANROOM_ISO14644_CALC_ID, CLEANROOM_ISO14644_VERSION } from "./cleanroom-iso14644-id";
import { CLEANROOM_ISO14644_REFERENCES } from "./cleanroom-iso14644-references";

/**
 * ISO 14644-1 / IEST-RP-CC012 / ASHRAE Handbook—HVAC Applications Ch. 19
 * Cleanroom Air Changes (ACH), HEPA/ULPA Fan Filter Unit (FFU) Ceiling Coverage,
 * Door-Crack Pressurization Exfiltration, Makeup Air Balance, and ISO 14644-3
 * 100:1 Particle Recovery Time calculator (`mech.cleanroom_iso14644`).
 */

/** Conventional inch of water (4 °C) to Pascals conversion factor (matches `@permitzip/bim-units`). */
export const PA_PER_INWC = 249.0889;
/** Standard air velocity pressure constant (fpm / sqrt(in. w.g.) at 0.075 lb/ft³). */
export const STANDARD_AIR_VELOCITY_COEFF = 4005;
/** Sharp-edged door crack orifice discharge coefficient C_d (ASHRAE Fundamentals Ch. 16 / Applications Ch. 19). */
export const CRACK_DISCHARGE_COEFF_CD = 0.65;
/** Exact orifice exfiltration coefficient 4005 × C_d = 2603.25 cfm / (ft² · sqrt(in. w.g.)) (handbook rounded ~2610). */
export const ORIFICE_FLOW_COEFF = STANDARD_AIR_VELOCITY_COEFF * CRACK_DISCHARGE_COEFF_CD;

export const DEFAULT_PROCESS_EXHAUST_CFM = 0;
export const DEFAULT_OCCUPANTS = 4;
export const DEFAULT_OA_PER_PERSON_CFM = 20;
export const DEFAULT_TARGET_PRESSURE_DIFF_INWC = 0.05;
export const DEFAULT_DOOR_COUNT = 1;
export const SINGLE_DOOR_PERIMETER_FT = 20;
export const DEFAULT_DOOR_CRACK_WIDTH_IN = 0.125;
export const DEFAULT_FILTER_FACE_VELOCITY_FPM = 90;
export const DEFAULT_FFU_MODULE_AREA_SF = 8.0;

/** Minimum recommended cascade pressure differential across cleanroom boundaries (ISO 14644-4: ~5 Pa). */
export const MIN_CASCADE_PRESSURE_DIFF_INWC = 0.02;
/** Upper differential pressure advisory threshold for ADA / IBC door-opening force (~25 Pa). */
export const MAX_ADA_DOOR_FORCE_PRESSURE_DIFF_INWC = 0.1;
/** Typical HEPA/ULPA FFU face velocity operating envelope (fpm). */
export const MIN_TYPICAL_FFU_FACE_VELOCITY_FPM = 50;
export const MAX_TYPICAL_FFU_FACE_VELOCITY_FPM = 110;
/** ISO 14644-3 / cGMP 100:1 particle recovery time benchmark (minutes). */
export const RECOVERY_TIME_BENCHMARK_MIN = 20;

export type CleanroomIsoClass = 5 | 6 | 7 | 8;
export type CleanroomFlowRegime = "unidirectional" | "non_unidirectional";
export type CleanroomStatus = "pass" | "fail";
export type MakeupAirGoverningBasis = "exhaust_plus_exfiltration" | "occupant_ventilation";

export interface IsoCleanroomClassCriteria {
  readonly isoClass: CleanroomIsoClass;
  readonly flowRegime: CleanroomFlowRegime;
  readonly minAch: number;
  readonly designAch: number;
  readonly maxAch: number;
  readonly minCeilingCoveragePct: number;
  readonly maxCeilingCoveragePct: number;
  readonly maxParticles05UmPerM3: number;
  readonly recommendedFilterGrade: string;
}

/**
 * ISO 14644-1:2015 Table 1 particle limits (0.5 µm) paired with
 * IEST-RP-CC012.3 / ASHRAE Applications Ch. 19 design ACH and ceiling coverage
 * criteria for ISO Classes 5 through 8.
 */
export const ISO_CLEANROOM_CLASSES: Readonly<Record<CleanroomIsoClass, IsoCleanroomClassCriteria>> = Object.freeze({
  5: Object.freeze({
    isoClass: 5,
    flowRegime: "unidirectional",
    minAch: 240,
    designAch: 300,
    maxAch: 360,
    minCeilingCoveragePct: 60,
    maxCeilingCoveragePct: 100,
    maxParticles05UmPerM3: 3_520,
    recommendedFilterGrade: "HEPA H14 / ULPA U15 (99.995%–99.9995% @ MPPS)",
  }),
  6: Object.freeze({
    isoClass: 6,
    flowRegime: "non_unidirectional",
    minAch: 90,
    designAch: 150,
    maxAch: 180,
    minCeilingCoveragePct: 25,
    maxCeilingCoveragePct: 40,
    maxParticles05UmPerM3: 35_200,
    recommendedFilterGrade: "HEPA H14 (99.995% @ MPPS)",
  }),
  7: Object.freeze({
    isoClass: 7,
    flowRegime: "non_unidirectional",
    minAch: 30,
    designAch: 60,
    maxAch: 60,
    minCeilingCoveragePct: 15,
    maxCeilingCoveragePct: 25,
    maxParticles05UmPerM3: 352_000,
    recommendedFilterGrade: "HEPA H13 / H14 (99.95%–99.995% @ MPPS)",
  }),
  8: Object.freeze({
    isoClass: 8,
    flowRegime: "non_unidirectional",
    minAch: 10,
    designAch: 20,
    maxAch: 25,
    minCeilingCoveragePct: 5,
    maxCeilingCoveragePct: 15,
    maxParticles05UmPerM3: 3_520_000,
    recommendedFilterGrade: "HEPA H13 (99.95% @ MPPS)",
  }),
});

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const cleanroomIso14644InputSchema = z
  .object({
    room_name: trimmedText(160).optional().describe("Optional cleanroom suite or bay name for reporting."),
    basis: trimmedText(500).optional().describe("Optional project design basis note."),
    iso_class: z
      .union([z.literal(5), z.literal(6), z.literal(7), z.literal(8)])
      .describe("ISO 14644-1 cleanroom classification (5, 6, 7, or 8)."),
    floor_area_sf: z
      .number()
      .finite()
      .positive("Floor area must be positive (ft²).")
      .describe("Cleanroom net floor area in square feet (ft²)."),
    ceiling_height_ft: z
      .number()
      .finite()
      .positive("Ceiling height must be positive (ft).")
      .max(100, "Ceiling height must be <= 100 ft.")
      .describe("Cleanroom ceiling height in feet (ft)."),
    target_ach: z
      .number()
      .finite()
      .positive("Target air changes per hour (ACH) must be positive.")
      .optional()
      .describe("Optional design air change rate override (ACH). Defaults to ISO class design midpoint (300 / 150 / 60 / 20 ACH)."),
    process_exhaust_cfm: z
      .number()
      .finite()
      .nonnegative("Process exhaust airflow must be >= 0 cfm.")
      .optional()
      .describe("Continuous process, hood, or biosafety cabinet exhaust airflow in cfm (default 0 cfm)."),
    occupants: z
      .number()
      .finite()
      .int("Occupant count must be an integer.")
      .nonnegative("Occupant count must be >= 0.")
      .optional()
      .describe("Design cleanroom occupancy (default 4 persons)."),
    oa_per_person_cfm: z
      .number()
      .finite()
      .nonnegative("Outdoor air per person must be >= 0 cfm/person.")
      .optional()
      .describe("Minimum ventilation outdoor air per occupant in cfm/person (default 20 cfm/person)."),
    target_pressure_diff_inwc: z
      .number()
      .finite()
      .min(0.005, "Target pressure differential must be >= 0.005 in. w.g. (~1.25 Pa).")
      .max(0.25, "Target pressure differential must be <= 0.25 in. w.g. (~62 Pa).")
      .optional()
      .describe("Target room positive cascade pressure differential in inches of water gauge (default 0.05 in. w.g. / 12.45 Pa; typical range 0.02–0.15 in. w.g.)."),
    door_count: z
      .number()
      .finite()
      .int("Door count must be an integer.")
      .nonnegative("Door count must be >= 0.")
      .optional()
      .describe("Number of single personnel doors on the pressurized boundary (default 1; 20 ft perimeter per door when door_perimeter_crack_ft is omitted)."),
    door_perimeter_crack_ft: z
      .number()
      .finite()
      .nonnegative("Door perimeter crack length must be >= 0 ft.")
      .optional()
      .describe("Total perimeter crack length in feet (overrides door_count × 20 ft when provided)."),
    door_crack_width_in: z
      .number()
      .finite()
      .nonnegative("Door crack width must be >= 0 in.")
      .max(2, "Door crack width must be <= 2 in.")
      .optional()
      .describe("Effective door perimeter crack gap width in inches (default 0.125 in. = 1/8 in.)."),
    filter_face_velocity_fpm: z
      .number()
      .finite()
      .positive("Filter face velocity must be positive (fpm).")
      .max(300, "Filter face velocity must be <= 300 fpm.")
      .optional()
      .describe("Design HEPA/ULPA FFU filter face velocity in fpm (default 90 fpm ≈ 0.45 m/s)."),
    ffu_module_area_sf: z
      .number()
      .finite()
      .positive("FFU module area must be positive (ft²).")
      .max(64, "FFU module area must be <= 64 ft².")
      .optional()
      .describe("Nominal face area of one HEPA/ULPA FFU module in ft² (default 8.0 ft² for a 2 ft × 4 ft module)."),
    provided_supply_cfm: z
      .number()
      .finite()
      .positive("Provided supply airflow must be positive (cfm).")
      .optional()
      .describe("Optional provided total supply airflow in cfm to check actual ACH and face velocity against ISO targets."),
    provided_ffu_count: z
      .number()
      .finite()
      .int("Provided FFU count must be an integer.")
      .positive("Provided FFU count must be >= 1.")
      .optional()
      .describe("Optional provided HEPA/ULPA FFU count to check actual ceiling coverage and filter face velocity."),
    provided_makeup_air_cfm: z
      .number()
      .finite()
      .nonnegative("Provided makeup air must be >= 0 cfm.")
      .optional()
      .describe("Optional provided outdoor makeup air (MUA) airflow in cfm to check pressurization and ventilation adequacy."),
  })
  .strict();

export type CleanroomIso14644Input = z.input<typeof cleanroomIso14644InputSchema>;
export type ParsedCleanroomIso14644Input = z.output<typeof cleanroomIso14644InputSchema>;

export interface CleanroomIso14644Result {
  readonly roomName: string | null;
  readonly basis: string | null;
  readonly status: CleanroomStatus;
  readonly criteria: IsoCleanroomClassCriteria;
  readonly geometry: {
    readonly floorAreaSf: number;
    readonly ceilingHeightFt: number;
    readonly roomVolumeCf: number;
  };
  readonly airflow: {
    readonly designAch: number;
    readonly requiredSupplyCfm: number;
    readonly minRequiredSupplyCfm: number;
    readonly providedSupplyCfm: number | null;
    readonly actualSupplyCfm: number;
    readonly actualAch: number;
    readonly achPass: boolean;
  };
  readonly filtration: {
    readonly designFaceVelocityFpm: number;
    readonly ffuModuleAreaSf: number;
    readonly requiredFilterAreaByFlowSf: number;
    readonly requiredFilterAreaByCoverageSf: number;
    readonly requiredFilterAreaSf: number;
    readonly requiredCeilingCoveragePct: number;
    readonly minFfuCount: number;
    readonly providedFfuCount: number | null;
    readonly actualFfuCount: number;
    readonly actualFilterAreaSf: number;
    readonly actualCeilingCoveragePct: number;
    readonly actualFaceVelocityFpm: number;
    readonly coveragePass: boolean;
  };
  readonly pressurization: {
    readonly targetPressureDiffInwc: number;
    readonly targetPressureDiffPa: number;
    readonly dischargeCoeffCd: number;
    readonly orificeFlowCoeff: number;
    readonly doorCount: number;
    readonly doorPerimeterCrackFt: number;
    readonly doorPerimeterSource: string;
    readonly doorCrackWidthIn: number;
    readonly crackAreaSf: number;
    readonly exfiltrationCfm: number;
    readonly processExhaustCfm: number;
    readonly occupants: number;
    readonly oaPerPersonCfm: number;
    readonly ventilationOaCfm: number;
    readonly requiredMakeupAirCfm: number;
    readonly makeupAirGoverningBasis: MakeupAirGoverningBasis;
    readonly providedMakeupAirCfm: number | null;
    readonly actualMakeupAirCfm: number;
    readonly makeupAirMarginCfm: number;
    readonly makeupAirPass: boolean;
    readonly recirculationCfm: number;
    readonly recirculationRatio: number;
    readonly outdoorAirFraction: number;
    readonly doorForceWarning: boolean;
    readonly lowDifferentialWarning: boolean;
  };
  readonly recovery: {
    readonly cleanUpTime100to1Min: number;
    readonly benchmarkMin: number;
    readonly withinBenchmark: boolean;
  };
  readonly assumptions: readonly string[];
}

const CITE_ISO14644_1 = [
  methodCite("ISO 14644-1:2015", "Table 1 — Classification of air cleanliness by particle concentration (0.5 µm limits)"),
];
const CITE_IEST_CC012 = [
  methodCite("IEST-RP-CC012.3 / ASHRAE Applications Ch. 19", "Cleanroom air change rate (ACH) and HEPA/ULPA ceiling coverage criteria"),
];
const CITE_ASHRAE_CRACK = [
  methodCite("ASHRAE Applications Ch. 19 / Fundamentals Ch. 16", "Pressurization orifice crack exfiltration Q = 4005 × C_d × A_crack × sqrt(ΔP) with C_d = 0.65 (4005 × 0.65 = 2603.25 ≈ 2610)"),
];
const CITE_ISO14644_4 = [
  methodCite("ISO 14644-4:2022 / ASHRAE Applications Ch. 19", "Cleanroom cascade pressure differential (0.02–0.10 in. w.g. / 5–25 Pa) and door-opening force limits"),
];
const CITE_ISO14644_3 = [
  methodCite("ISO 14644-3:2019", "Annex B.12 — Ideal mixed-flow 100:1 particle recovery time t_100:1 = ln(100) / ACH × 60 (≤ 20 min benchmark)"),
];

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

/**
 * Pure deterministic solver for `mech.cleanroom_iso14644`.
 * Shared by both `CALC_POINT` (`mech.cleanroom_iso14644`) and the live
 * calculation sheet block (`CALC_SHEET_POINT`).
 */
export function solveCleanroomIso14644(
  input: ParsedCleanroomIso14644Input,
): CalcOutput<CleanroomIso14644Result> & { readonly detail: CleanroomIso14644Result } {
  const criteria = ISO_CLEANROOM_CLASSES[input.iso_class];
  const floorAreaSf = input.floor_area_sf;
  const ceilingHeightFt = input.ceiling_height_ft;
  const roomVolumeCf = floorAreaSf * ceilingHeightFt;

  const designAch = input.target_ach ?? criteria.designAch;
  const requiredSupplyCfm = (designAch * roomVolumeCf) / 60;
  const minRequiredSupplyCfm = (criteria.minAch * roomVolumeCf) / 60;
  const actualSupplyCfm = input.provided_supply_cfm ?? requiredSupplyCfm;
  const actualAch = (actualSupplyCfm * 60) / roomVolumeCf;
  const governingAch = Math.max(criteria.minAch, designAch);
  const achPass = actualAch >= governingAch - 1e-6;

  const designFaceVelocityFpm = input.filter_face_velocity_fpm ?? DEFAULT_FILTER_FACE_VELOCITY_FPM;
  const ffuModuleAreaSf = input.ffu_module_area_sf ?? DEFAULT_FFU_MODULE_AREA_SF;
  const requiredFilterAreaByFlowSf = Math.max(actualSupplyCfm, requiredSupplyCfm) / designFaceVelocityFpm;
  const requiredFilterAreaByCoverageSf = (criteria.minCeilingCoveragePct / 100) * floorAreaSf;
  const requiredFilterAreaSf = Math.max(requiredFilterAreaByFlowSf, requiredFilterAreaByCoverageSf);
  const requiredCeilingCoveragePct = (requiredFilterAreaSf / floorAreaSf) * 100;
  const minFfuCount = Math.ceil(requiredFilterAreaSf / ffuModuleAreaSf);

  const actualFfuCount = input.provided_ffu_count ?? minFfuCount;
  const actualFilterAreaSf = actualFfuCount * ffuModuleAreaSf;
  const actualCeilingCoveragePct = (actualFilterAreaSf / floorAreaSf) * 100;
  const actualFaceVelocityFpm = actualSupplyCfm / actualFilterAreaSf;
  const coveragePass = actualFfuCount >= minFfuCount && actualFilterAreaSf <= floorAreaSf;

  const targetPressureDiffInwc = input.target_pressure_diff_inwc ?? DEFAULT_TARGET_PRESSURE_DIFF_INWC;
  const targetPressureDiffPa = targetPressureDiffInwc * PA_PER_INWC;
  const doorCount = input.door_count ?? DEFAULT_DOOR_COUNT;
  const doorPerimeterCrackFt = input.door_perimeter_crack_ft ?? doorCount * SINGLE_DOOR_PERIMETER_FT;
  const doorPerimeterSource =
    input.door_perimeter_crack_ft !== undefined
      ? "explicit door_perimeter_crack_ft"
      : `${doorCount} door(s) × ${SINGLE_DOOR_PERIMETER_FT} ft single-door perimeter`;
  const doorCrackWidthIn = input.door_crack_width_in ?? DEFAULT_DOOR_CRACK_WIDTH_IN;
  const crackAreaSf = doorPerimeterCrackFt * (doorCrackWidthIn / 12);
  const exfiltrationCfm = ORIFICE_FLOW_COEFF * crackAreaSf * Math.sqrt(targetPressureDiffInwc);

  const processExhaustCfm = input.process_exhaust_cfm ?? DEFAULT_PROCESS_EXHAUST_CFM;
  const occupants = input.occupants ?? DEFAULT_OCCUPANTS;
  const oaPerPersonCfm = input.oa_per_person_cfm ?? DEFAULT_OA_PER_PERSON_CFM;
  const ventilationOaCfm = occupants * oaPerPersonCfm;
  const pressurizationDemandCfm = processExhaustCfm + exfiltrationCfm;
  const requiredMakeupAirCfm = Math.max(pressurizationDemandCfm, ventilationOaCfm);
  const makeupAirGoverningBasis: MakeupAirGoverningBasis =
    pressurizationDemandCfm >= ventilationOaCfm ? "exhaust_plus_exfiltration" : "occupant_ventilation";

  const actualMakeupAirCfm = input.provided_makeup_air_cfm ?? requiredMakeupAirCfm;
  const makeupAirMarginCfm = actualMakeupAirCfm - requiredMakeupAirCfm;
  const makeupAirPass = actualMakeupAirCfm >= requiredMakeupAirCfm - 1e-6 && actualMakeupAirCfm <= actualSupplyCfm;

  const recirculationCfm = Math.max(0, actualSupplyCfm - actualMakeupAirCfm);
  const recirculationRatio = actualSupplyCfm > 0 ? recirculationCfm / actualSupplyCfm : 0;
  const outdoorAirFraction = actualSupplyCfm > 0 ? Math.min(1, actualMakeupAirCfm / actualSupplyCfm) : 0;

  const doorForceWarning = targetPressureDiffInwc > MAX_ADA_DOOR_FORCE_PRESSURE_DIFF_INWC + 1e-9;
  const lowDifferentialWarning = targetPressureDiffInwc < MIN_CASCADE_PRESSURE_DIFF_INWC - 1e-9;

  const cleanUpTime100to1Min = (Math.log(100) / actualAch) * 60;
  const withinBenchmark = cleanUpTime100to1Min <= RECOVERY_TIME_BENCHMARK_MIN + 1e-6;

  const status: CleanroomStatus = achPass && coveragePass && makeupAirPass ? "pass" : "fail";

  const issues: CalcIssue[] = [];
  if (!achPass) {
    issues.push({
      severity: "error",
      message: `Actual air change rate (${actualAch.toFixed(1)} ACH from ${actualSupplyCfm.toFixed(0)} cfm) is below the governing design target of ${governingAch} ACH (minimum supply ${Math.ceil(Math.max(requiredSupplyCfm, minRequiredSupplyCfm))} cfm).`,
      cite: CITE_IEST_CC012,
    });
  }
  if (actualFfuCount < minFfuCount) {
    issues.push({
      severity: "error",
      message: `Actual HEPA/ULPA ceiling coverage (${actualCeilingCoveragePct.toFixed(1)}% from ${actualFfuCount} FFUs × ${ffuModuleAreaSf} ft²) cannot meet the design flow and coverage targets (minimum ${minFfuCount} FFUs).`,
      cite: CITE_IEST_CC012,
    });
  }
  if (actualMakeupAirCfm < requiredMakeupAirCfm - 1e-6) {
    issues.push({
      severity: "error",
      message: `Provided makeup air (${actualMakeupAirCfm.toFixed(1)} cfm) is below the required makeup air (${requiredMakeupAirCfm.toFixed(1)} cfm, governed by ${makeupAirGoverningBasis === "exhaust_plus_exfiltration" ? `process exhaust ${processExhaustCfm.toFixed(0)} + exfiltration ${exfiltrationCfm.toFixed(1)} cfm` : `occupant ventilation ${ventilationOaCfm.toFixed(0)} cfm`}).`,
      cite: CITE_ASHRAE_CRACK,
    });
  }
  if (doorForceWarning) {
    issues.push({
      severity: "warning",
      message: `Target pressure differential (${targetPressureDiffInwc.toFixed(3)} in. w.g. / ${targetPressureDiffPa.toFixed(1)} Pa) exceeds ${MAX_ADA_DOOR_FORCE_PRESSURE_DIFF_INWC.toFixed(2)} in. w.g. (~25 Pa): ADA / IBC door-opening force concern. Consider staged cascade airlocks or barometric relief dampers.`,
      cite: CITE_ISO14644_4,
    });
  }
  if (lowDifferentialWarning) {
    issues.push({
      severity: "warning",
      message: `Target pressure differential (${targetPressureDiffInwc.toFixed(3)} in. w.g. / ${targetPressureDiffPa.toFixed(1)} Pa) is below ${MIN_CASCADE_PRESSURE_DIFF_INWC.toFixed(2)} in. w.g. (~5 Pa): insufficient cascade containment per ISO 14644-4.`,
      cite: CITE_ISO14644_4,
    });
  }
  if (!withinBenchmark) {
    issues.push({
      severity: "warning",
      message: `Ideal mixed-flow 100:1 particle recovery time (${cleanUpTime100to1Min.toFixed(1)} min at ${actualAch.toFixed(1)} ACH) exceeds the ${RECOVERY_TIME_BENCHMARK_MIN} min ISO 14644-3 benchmark.`,
      cite: CITE_ISO14644_3,
    });
  }
  if (actualFilterAreaSf > floorAreaSf) {
    issues.push({
      severity: "error",
      message: `Actual FFU ceiling coverage (${actualCeilingCoveragePct.toFixed(1)}%) exceeds 100% of gross ceiling area (${floorAreaSf.toFixed(0)} ft²); increase filter face velocity or expand plenum layout.`,
      cite: CITE_IEST_CC012,
    });
  }
  if (actualFaceVelocityFpm < MIN_TYPICAL_FFU_FACE_VELOCITY_FPM || actualFaceVelocityFpm > MAX_TYPICAL_FFU_FACE_VELOCITY_FPM) {
    issues.push({
      severity: "warning",
      message: `Actual HEPA/ULPA filter face velocity (${actualFaceVelocityFpm.toFixed(1)} fpm) falls outside the typical ${MIN_TYPICAL_FFU_FACE_VELOCITY_FPM}–${MAX_TYPICAL_FFU_FACE_VELOCITY_FPM} fpm FFU operating range.`,
      cite: CITE_IEST_CC012,
    });
  }
  if (input.target_ach !== undefined && input.target_ach < criteria.minAch) {
    issues.push({
      severity: "warning",
      message: `Requested target_ach (${input.target_ach} ACH) is below the Class ${criteria.isoClass} design criterion (${criteria.minAch} ACH).`,
      cite: CITE_IEST_CC012,
    });
  }
  if (actualMakeupAirCfm > actualSupplyCfm) {
    issues.push({
      severity: "error",
      message: `Actual makeup air (${actualMakeupAirCfm.toFixed(1)} cfm) exceeds total supply airflow (${actualSupplyCfm.toFixed(1)} cfm); room requires once-through supply of at least ${actualMakeupAirCfm.toFixed(1)} cfm.`,
      cite: CITE_ASHRAE_CRACK,
    });
  }

  const assumptions: string[] = [
    "The selected ISO class sets the particle target. Air changes and filter coverage are design criteria. Verify classification by particle testing.",
    `ISO 14644-1:2015 Table 1 Class ${criteria.isoClass} (max ${criteria.maxParticles05UmPerM3.toLocaleString("en-US")} particles/m³ >= 0.5 µm; ${criteria.flowRegime === "unidirectional" ? "unidirectional" : "non-unidirectional"} airflow regime).`,
    `Door-crack exfiltration uses sharp-edged orifice flow at standard air (0.075 lb/ft³): Q_exfil = 4005 × C_d × A_crack × sqrt(ΔP) with C_d = ${CRACK_DISCHARGE_COEFF_CD} (4005 × 0.65 = ${ORIFICE_FLOW_COEFF.toFixed(2)}, handbook rounded ~2610).`,
    "Exfiltration models closed-door perimeter leakage only; add transient door-opening surges, pass-through interlocks, and wall/ceiling penetration leakage in detailed commissioning balance.",
    "100:1 particle recovery time assumes ideal uniform mixing (t_100:1 = ln(100) / ACH × 60); verify actual recovery via ISO 14644-3 Annex B.12 aerosol decay testing.",
    "FFU module count uses gross module area; coordinate ceiling grid T-bar spacing, lighting teardrops, sprinkler penetrations, and structural hangers.",
  ];

  const steps: CalcStep[] = [
    {
      label: `ISO Class ${criteria.isoClass} target airflow & volume`,
      detail: `V = ${floorAreaSf} × ${ceilingHeightFt} = ${roomVolumeCf.toFixed(0)} ft³; ISO Class ${criteria.isoClass} (${criteria.flowRegime}) target = ${designAch} ACH (range ${criteria.minAch}–${criteria.maxAch} ACH) -> Q_req = ${designAch} × ${roomVolumeCf.toFixed(0)} / 60 = ${requiredSupplyCfm.toFixed(1)} cfm. Actual supply = ${actualSupplyCfm.toFixed(1)} cfm (${actualAch.toFixed(1)} ACH).`,
      cite: [...CITE_ISO14644_1, ...CITE_IEST_CC012],
    },
    {
      label: "HEPA/ULPA FFU filter area & ceiling coverage",
      detail: `A_filter,flow = ${Math.max(actualSupplyCfm, requiredSupplyCfm).toFixed(1)} / ${designFaceVelocityFpm} = ${requiredFilterAreaByFlowSf.toFixed(2)} ft²; min coverage ${criteria.minCeilingCoveragePct}% × ${floorAreaSf} = ${requiredFilterAreaByCoverageSf.toFixed(2)} ft² -> A_req = ${requiredFilterAreaSf.toFixed(2)} ft² (${minFfuCount} FFUs @ ${ffuModuleAreaSf} ft²). Actual: ${actualFfuCount} FFUs (${actualFilterAreaSf.toFixed(1)} ft², ${actualCeilingCoveragePct.toFixed(2)}% coverage, ${actualFaceVelocityFpm.toFixed(1)} fpm face velocity).`,
      cite: CITE_IEST_CC012,
    },
    {
      label: "Pressurization exfiltration & makeup air balance (ASHRAE crack method)",
      detail: `ΔP = ${targetPressureDiffInwc.toFixed(3)} in. w.g. (${targetPressureDiffPa.toFixed(2)} Pa); A_crack = ${doorPerimeterCrackFt.toFixed(1)} ft × (${doorCrackWidthIn}/12) = ${crackAreaSf.toFixed(4)} ft²; Q_exfil = 4005 × ${CRACK_DISCHARGE_COEFF_CD} × ${crackAreaSf.toFixed(4)} × sqrt(${targetPressureDiffInwc}) = ${exfiltrationCfm.toFixed(2)} cfm. Process exhaust = ${processExhaustCfm.toFixed(1)} cfm, OA vent = ${occupants} × ${oaPerPersonCfm} = ${ventilationOaCfm.toFixed(1)} cfm -> Q_mua,req = ${requiredMakeupAirCfm.toFixed(2)} cfm; actual MUA = ${actualMakeupAirCfm.toFixed(2)} cfm; recirc = ${recirculationCfm.toFixed(2)} cfm (${(recirculationRatio * 100).toFixed(2)}%).`,
      cite: [...CITE_ASHRAE_CRACK, ...CITE_ISO14644_4],
    },
    {
      label: "Particle recovery time (ISO 14644-3 100:1 clean-up)",
      detail: `t_100:1 = ln(100) / ${actualAch.toFixed(2)} × 60 = ${cleanUpTime100to1Min.toFixed(2)} min (${withinBenchmark ? "<= 20 min benchmark" : "> 20 min benchmark"}).`,
      cite: CITE_ISO14644_3,
    },
  ];

  const values: CalcValue[] = [
    { key: "status", label: "Overall cleanroom sizing status", value: status, unit: null, cite: [...CITE_ISO14644_1, ...CITE_IEST_CC012, ...CITE_ASHRAE_CRACK] },
    { key: "iso_class", label: "ISO 14644-1 class", value: criteria.isoClass, unit: null, cite: CITE_ISO14644_1 },
    { key: "flow_regime", label: "Airflow regime", value: criteria.flowRegime, unit: null, cite: CITE_IEST_CC012 },
    { key: "max_particles_05um_per_m3", label: "ISO 14644-1 max 0.5 µm particles (particles/m³)", value: criteria.maxParticles05UmPerM3, unit: null, cite: CITE_ISO14644_1 },
    { key: "room_volume_cf", label: "Room volume", value: roundTo(roomVolumeCf, 2), unit: "ft3", cite: CITE_IEST_CC012 },
    { key: "min_ach", label: "Minimum design air change rate (ACH)", value: criteria.minAch, unit: null, cite: CITE_IEST_CC012 },
    { key: "design_ach", label: "Design target air change rate (ACH)", value: roundTo(designAch, 2), unit: null, cite: CITE_IEST_CC012 },
    { key: "actual_ach", label: "Actual air change rate (ACH)", value: roundTo(actualAch, 2), unit: null, cite: CITE_IEST_CC012 },
    { key: "required_supply_cfm", label: "Required design supply airflow", value: roundTo(requiredSupplyCfm, 2), unit: "cfm", cite: CITE_IEST_CC012 },
    { key: "actual_supply_cfm", label: "Actual supply airflow", value: roundTo(actualSupplyCfm, 2), unit: "cfm", cite: CITE_IEST_CC012 },
    { key: "required_filter_area_sf", label: "Required HEPA/ULPA filter face area", value: roundTo(requiredFilterAreaSf, 2), unit: "ft2", cite: CITE_IEST_CC012 },
    { key: "min_ffu_count", label: "Minimum HEPA/ULPA FFU count", value: minFfuCount, unit: "ea", cite: CITE_IEST_CC012 },
    { key: "actual_ffu_count", label: "Actual HEPA/ULPA FFU count", value: actualFfuCount, unit: "ea", cite: CITE_IEST_CC012 },
    { key: "actual_ceiling_coverage_pct", label: "Actual FFU ceiling coverage", value: roundTo(actualCeilingCoveragePct, 2), unit: "%", cite: CITE_IEST_CC012 },
    { key: "min_ceiling_coverage_pct", label: "Minimum design ceiling coverage", value: criteria.minCeilingCoveragePct, unit: "%", cite: CITE_IEST_CC012 },
    { key: "actual_face_velocity_fpm", label: "Actual filter face velocity", value: roundTo(actualFaceVelocityFpm, 2), unit: "ft/min", cite: CITE_IEST_CC012 },
    { key: "target_pressure_diff_inwc", label: "Target pressure differential", value: roundTo(targetPressureDiffInwc, 4), unit: "in_wc", cite: CITE_ISO14644_4 },
    { key: "target_pressure_diff_pa", label: "Target pressure differential (Pa)", value: roundTo(targetPressureDiffPa, 2), unit: "Pa", cite: CITE_ISO14644_4 },
    { key: "crack_area_sf", label: "Total door perimeter crack area", value: roundTo(crackAreaSf, 4), unit: "ft2", cite: CITE_ASHRAE_CRACK },
    { key: "exfiltration_cfm", label: "Pressurization exfiltration airflow", value: roundTo(exfiltrationCfm, 2), unit: "cfm", cite: CITE_ASHRAE_CRACK },
    { key: "ventilation_oa_cfm", label: "Minimum occupant ventilation outdoor air", value: roundTo(ventilationOaCfm, 2), unit: "cfm", cite: CITE_ASHRAE_CRACK },
    { key: "required_makeup_air_cfm", label: "Required outdoor makeup air", value: roundTo(requiredMakeupAirCfm, 2), unit: "cfm", cite: CITE_ASHRAE_CRACK },
    { key: "actual_makeup_air_cfm", label: "Actual outdoor makeup air", value: roundTo(actualMakeupAirCfm, 2), unit: "cfm", cite: CITE_ASHRAE_CRACK },
    { key: "recirculation_cfm", label: "Recirculation return airflow", value: roundTo(recirculationCfm, 2), unit: "cfm", cite: CITE_ASHRAE_CRACK },
    { key: "recirculation_ratio", label: "Recirculation airflow ratio", value: roundTo(recirculationRatio, 4), unit: "1", cite: CITE_ASHRAE_CRACK },
    { key: "recovery_time_100to1_min", label: "Ideal 100:1 particle recovery time", value: roundTo(cleanUpTime100to1Min, 2), unit: "min", cite: CITE_ISO14644_3 },
    { key: "ach_pass", label: "Air change rate meets design criteria", value: achPass, unit: null, cite: CITE_IEST_CC012 },
    { key: "coverage_pass", label: "FFUs fit the ceiling and meet design flow and coverage", value: coveragePass, unit: null, cite: CITE_IEST_CC012 },
    { key: "makeup_air_pass", label: "Makeup air meets pressurization & OA requirement", value: makeupAirPass, unit: null, cite: CITE_ASHRAE_CRACK },
  ];

  const detail: CleanroomIso14644Result = {
    roomName: input.room_name ?? null,
    basis: input.basis ?? null,
    status,
    criteria,
    geometry: {
      floorAreaSf,
      ceilingHeightFt,
      roomVolumeCf,
    },
    airflow: {
      designAch,
      requiredSupplyCfm,
      minRequiredSupplyCfm,
      providedSupplyCfm: input.provided_supply_cfm ?? null,
      actualSupplyCfm,
      actualAch,
      achPass,
    },
    filtration: {
      designFaceVelocityFpm,
      ffuModuleAreaSf,
      requiredFilterAreaByFlowSf,
      requiredFilterAreaByCoverageSf,
      requiredFilterAreaSf,
      requiredCeilingCoveragePct,
      minFfuCount,
      providedFfuCount: input.provided_ffu_count ?? null,
      actualFfuCount,
      actualFilterAreaSf,
      actualCeilingCoveragePct,
      actualFaceVelocityFpm,
      coveragePass,
    },
    pressurization: {
      targetPressureDiffInwc,
      targetPressureDiffPa,
      dischargeCoeffCd: CRACK_DISCHARGE_COEFF_CD,
      orificeFlowCoeff: ORIFICE_FLOW_COEFF,
      doorCount,
      doorPerimeterCrackFt,
      doorPerimeterSource,
      doorCrackWidthIn,
      crackAreaSf,
      exfiltrationCfm,
      processExhaustCfm,
      occupants,
      oaPerPersonCfm,
      ventilationOaCfm,
      requiredMakeupAirCfm,
      makeupAirGoverningBasis,
      providedMakeupAirCfm: input.provided_makeup_air_cfm ?? null,
      actualMakeupAirCfm,
      makeupAirMarginCfm,
      makeupAirPass,
      recirculationCfm,
      recirculationRatio,
      outdoorAirFraction,
      doorForceWarning,
      lowDifferentialWarning,
    },
    recovery: {
      cleanUpTime100to1Min,
      benchmarkMin: RECOVERY_TIME_BENCHMARK_MIN,
      withinBenchmark,
    },
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const cleanroomIso14644Calc = defineCalc({
  id: CLEANROOM_ISO14644_CALC_ID,
  version: CLEANROOM_ISO14644_VERSION,
  domain: "mechanical",
  title: "Cleanroom ACH, HEPA FFU coverage & cascade pressurization (ISO 14644-1 / IEST-RP-CC012 / ASHRAE Ch. 19)",
  summary:
    "Sizes cleanroom supply airflow (ACH), HEPA/ULPA fan filter unit (FFU) ceiling coverage and face velocity, door-crack pressurization exfiltration (ASHRAE orifice method with C_d = 0.65), outdoor makeup air and recirculation balance, ADA door-opening force differential advisories, and ISO 14644-3 100:1 particle recovery time for ISO Classes 5 through 8.",
  codeFamily: null,
  needsModel: false,
  input: cleanroomIso14644InputSchema,
  example: {
    room_name: "ISO 7 Compounding Suite",
    basis: "ISO 14644-1 Class 7 pharmaceutical compounding suite (60 ACH, 0.05 in. w.g. cascade differential, 2 single doors, 500 cfm BSC exhaust)",
    iso_class: 7,
    floor_area_sf: 1200,
    ceiling_height_ft: 10,
    process_exhaust_cfm: 500,
    occupants: 4,
    oa_per_person_cfm: 20,
    target_pressure_diff_inwc: 0.05,
    door_count: 2,
    door_crack_width_in: 0.125,
    filter_face_velocity_fpm: 90,
    ffu_module_area_sf: 8.0,
  },
  references: CLEANROOM_ISO14644_REFERENCES,
  run(input) {
    return solveCleanroomIso14644(input);
  },
});

export const CLEANROOM_ISO14644_CALCS = [cleanroomIso14644Calc] as const;
