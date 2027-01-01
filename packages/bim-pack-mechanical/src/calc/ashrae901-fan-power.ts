// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { ASHRAE901_FAN_POWER_CALC_ID, ASHRAE901_FAN_POWER_CALC_VERSION } from "./ashrae901-fan-power-id";
import { ASHRAE901_FAN_POWER_REFERENCES } from "./ashrae901-fan-power-references";

/**
 * `mech.ashrae901_fan_power`: Fan system power limitation and pressure-drop
 * allowance per ANSI/ASHRAE/IES Standard 90.1-2022 §6.5.3.1 (Tables 6.5.3.1-1
 * & 6.5.3.1-2) and IECC 2021 §C403.8.1 (Tables C403.8.1(1) & C403.8.1(2)),
 * with shaft brake horsepower, NEMA MG 1 motor efficiency defaults, VFD losses,
 * electrical input power (kW_e), and specific fan power (W/CFM).
 */

export { ASHRAE901_FAN_POWER_CALC_ID, ASHRAE901_FAN_POWER_CALC_VERSION } from "./ashrae901-fan-power-id";

export const FAN_SYSTEM_TYPES = ["constant_volume", "variable_volume"] as const;
export type FanSystemType = (typeof FAN_SYSTEM_TYPES)[number];

export const FAN_COMPLIANCE_OPTIONS = ["option1_nameplate_hp", "option2_bhp"] as const;
export type FanComplianceOption = (typeof FAN_COMPLIANCE_OPTIONS)[number];

export const FAN_POWER_STANDARDS = ["ashrae_90_1_2022", "iecc_2021"] as const;
export type FanPowerStandard = (typeof FAN_POWER_STANDARDS)[number];

export const FAN_ROLES = ["supply", "return", "relief", "exhaust", "series_fan_powered_box"] as const;
export type FanRole = (typeof FAN_ROLES)[number];

export const FAN_DRIVE_TYPES = ["direct", "belt"] as const;
export type FanDriveType = (typeof FAN_DRIVE_TYPES)[number];

export const PRESSURE_DROP_ADJUSTMENT_KINDS = [
  "fully_ducted_return_or_exhaust",
  "return_exhaust_airflow_control",
  "exhaust_filters_scrubbers_particulate",
  "particulate_filtration_merv9_12",
  "particulate_filtration_merv13_15",
  "particulate_filtration_merv16_hepa",
  "carbon_gas_phase_filtration",
  "biosafety_cabinet_or_fume_hood",
  "energy_recovery_device",
  "coil_runaround_loop",
  "evaporative_humidifier_cooler",
  "sound_attenuation_section",
  "deduction_systems_without_central_heating",
  "deduction_systems_without_central_cooling",
  "deduction_systems_with_electric_resistance_heat",
] as const;
export type PressureDropAdjustmentKind = (typeof PRESSURE_DROP_ADJUSTMENT_KINDS)[number];

/** Table 6.5.3.1-1 / Table C403.8.1(1) base factors (HP or BHP per design supply CFM). */
export const FAN_POWER_BASE_FACTORS: Readonly<Record<FanComplianceOption, Readonly<Record<FanSystemType, number>>>> = {
  option1_nameplate_hp: {
    constant_volume: 0.0011,
    variable_volume: 0.0015,
  },
  option2_bhp: {
    constant_volume: 0.00094,
    variable_volume: 0.0013,
  },
};

/** Pressure drop adjustment divisor per Table 6.5.3.1-1 / Table C403.8.1(1): A = sum(PD * CFM_D / 4131). */
export const PRESSURE_ADJUSTMENT_DIVISOR = 4131;

/** Standard-air shaft brake horsepower denominator: BHP = (CFM * SP_inwg) / (6356 * eta_fan * eta_drive). */
export const STANDARD_AIR_BHP_CONSTANT = 6356;

/** Mechanical horsepower to electrical kilowatts conversion factor. */
export const KW_PER_HP = 0.7457;

/** Small-system motor nameplate threshold per ASHRAE 90.1 §6.5.3.1.1 and IECC §C403.8.1 (applies > 5 hp). */
export const SMALL_SYSTEM_EXEMPT_HP = 5;

/** Default drive efficiencies when omitted. */
export const DEFAULT_DRIVE_EFFICIENCY: Readonly<Record<FanDriveType, number>> = {
  direct: 0.97,
  belt: 0.95,
};

/** Default VFD efficiency when VFD is active and efficiency is omitted. */
export const DEFAULT_VFD_EFFICIENCY = 0.97;

/**
 * NEMA MG 1-2021 Table 12-12 nominal full-load efficiencies for 4-pole (1800 rpm)
 * TEFC NEMA Premium general-purpose induction motors, used as explicit defaults
 * when per-fan `motor_efficiency` is omitted.
 */
export const NEMA_PREMIUM_MOTOR_EFFICIENCY: readonly (readonly [number, number])[] = [
  [1, 0.855],
  [1.5, 0.865],
  [2, 0.865],
  [3, 0.895],
  [5, 0.895],
  [7.5, 0.917],
  [10, 0.917],
  [15, 0.924],
  [20, 0.93],
  [25, 0.936],
  [30, 0.936],
  [40, 0.941],
  [50, 0.945],
  [60, 0.95],
  [75, 0.954],
  [100, 0.954],
  [125, 0.954],
  [150, 0.958],
  [200, 0.962],
  [250, 0.962],
];

/** Default fractional-HP motor efficiency when HP < 1 and motor_efficiency is omitted. */
export const FRACTIONAL_MOTOR_EFFICIENCY = 0.8;

/** Look up NEMA MG 1 Table 12-12 nominal efficiency for a given HP (next standard size >= hp). */
export function nemaPremiumMotorEfficiency(hp: number): { readonly standardHp: number; readonly efficiency: number; readonly fractional: boolean } {
  if (hp < 1) return { standardHp: hp, efficiency: FRACTIONAL_MOTOR_EFFICIENCY, fractional: true };
  for (const [stdHp, eff] of NEMA_PREMIUM_MOTOR_EFFICIENCY) {
    if (hp <= stdHp + 1e-9) return { standardHp: stdHp, efficiency: eff, fractional: false };
  }
  const last = NEMA_PREMIUM_MOTOR_EFFICIENCY[NEMA_PREMIUM_MOTOR_EFFICIENCY.length - 1];
  return last ? { standardHp: last[0], efficiency: last[1], fractional: false } : { standardHp: 250, efficiency: 0.962, fractional: false };
}

const codeRef = (std: FanPowerStandard, clause: string, detail: string): Citation =>
  std === "iecc_2021"
    ? { source: "code", code: "IECC", edition: "2021", clause, detail, text: `IECC 2021 ${clause}: ${detail}` }
    : { source: "code", code: "ANSI/ASHRAE/IES Standard 90.1", edition: "2022", clause, detail, text: `ASHRAE 90.1-2022 ${clause}: ${detail}` };

const CITE_FAN_EQ = methodCite("ASHRAE Handbook—Fundamentals / AMCA 203", "BHP = (CFM × SP) / (6356 × η_fan × η_drive); kW_e = (BHP × 0.7457) / (η_motor × η_vfd)");
const CITE_NEMA = methodCite("NEMA MG 1-2021 Table 12-12", "Nominal full-load efficiency for 4-pole 1800 rpm TEFC NEMA Premium motors (used when motor_efficiency is omitted)");
const CITE_AMCA208 = methodCite("AMCA Standard 208 / ASHRAE 90.1-2022 §6.5.3.1.3", "Fan Energy Index (FEI) and electrical input power cross-check context");

export const ASHRAE901_FAN_POWER_INPUTS_NOTE =
  "Inputs taken as given: design supply airflow CFM_S, per-fan airflows, static pressures, efficiencies, nameplate HP, and Table 6.5.3.1-2 pressure-drop credits come from the mechanical design and fan schedules. Verify selected fan curves, motor/VFD efficiencies, and AMCA 208 FEI >= 1.00 (for applicable fans under ASHRAE 90.1-2022 §6.5.3.1.3) against manufacturer submittals.";

export const ashrae901PressureDropAdjustmentSchema = z
  .object({
    kind: z.enum(PRESSURE_DROP_ADJUSTMENT_KINDS),
    /** Design airflow through the device CFM_D (cfm). Defaults to system design_supply_cfm when omitted. */
    cfm_d: z.number().finite().positive().max(2_000_000).optional(),
    /** Optional custom label printed on the sheet and calculation steps. */
    label: z.string().trim().min(1).max(120).optional(),
    /** For `fully_ducted_return_or_exhaust`: true for laboratory/vivarium high-plume exhaust (+2.15 in. w.g.), false/omitted for standard (+0.5 in. w.g.). */
    laboratory_high_plume: z.boolean().optional(),
    /** Explicit pressure drop in in. w.g. for exhaust_filters_scrubbers_particulate, biosafety_cabinet_or_fume_hood, or evaporative_humidifier_cooler. */
    pressure_drop_inwg: z.number().finite().positive().max(25).optional(),
    /** Clean filter pressure drop in in. w.g. for particulate_filtration_merv16_hepa (credited at 2x clean PD) or carbon_gas_phase_filtration (credited at 1x clean PD). */
    clean_filter_pd_inwg: z.number().finite().positive().max(15).optional(),
    /** Energy recovery device sensible/total effectiveness (0.0 to 0.95) for energy_recovery_device: credit = max(0, 2.2 * eff - 0.5) in. w.g. per airstream. */
    erv_effectiveness: z.number().finite().min(0).max(0.95).optional(),
    /** Number of airstreams passing through energy_recovery_device or coil_runaround_loop (1 or 2, default 1). */
    airstreams: z.union([z.literal(1), z.literal(2)]).optional(),
  })
  .strict()
  .superRefine((adj, ctx) => {
    const needsExplicitPd =
      adj.kind === "exhaust_filters_scrubbers_particulate" ||
      adj.kind === "biosafety_cabinet_or_fume_hood" ||
      adj.kind === "evaporative_humidifier_cooler";
    const needsCleanPd =
      adj.kind === "particulate_filtration_merv16_hepa" ||
      adj.kind === "carbon_gas_phase_filtration";
    const needsErv = adj.kind === "energy_recovery_device";

    if (needsExplicitPd && adj.pressure_drop_inwg === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pressure_drop_inwg"],
        message: `Adjustment "${adj.kind}" requires explicit pressure_drop_inwg (> 0 in. w.g.).`,
      });
    }
    if (!needsExplicitPd && adj.pressure_drop_inwg !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["pressure_drop_inwg"],
        message: `Adjustment "${adj.kind}" uses a fixed code credit or formula and does not accept pressure_drop_inwg.`,
      });
    }
    if (needsCleanPd && adj.clean_filter_pd_inwg === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["clean_filter_pd_inwg"],
        message: `Adjustment "${adj.kind}" requires clean_filter_pd_inwg (> 0 in. w.g.).`,
      });
    }
    if (!needsCleanPd && adj.clean_filter_pd_inwg !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["clean_filter_pd_inwg"],
        message: `Adjustment "${adj.kind}" does not accept clean_filter_pd_inwg.`,
      });
    }
    if (needsErv && adj.erv_effectiveness === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["erv_effectiveness"],
        message: `Adjustment "energy_recovery_device" requires erv_effectiveness (0.0 to 0.95).`,
      });
    }
    if (!needsErv && adj.erv_effectiveness !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["erv_effectiveness"],
        message: `Adjustment "${adj.kind}" does not accept erv_effectiveness.`,
      });
    }
    if (adj.kind !== "fully_ducted_return_or_exhaust" && adj.laboratory_high_plume !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["laboratory_high_plume"],
        message: `laboratory_high_plume applies only to "fully_ducted_return_or_exhaust".`,
      });
    }
    if (adj.kind !== "energy_recovery_device" && adj.kind !== "coil_runaround_loop" && adj.airstreams !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["airstreams"],
        message: `airstreams applies only to "energy_recovery_device" or "coil_runaround_loop".`,
      });
    }
  });

export const ashrae901FanSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    role: z.enum(FAN_ROLES),
    airflow_cfm: z.number().finite().positive().max(2_000_000),
    /** Total static pressure across the fan (in. w.g.), used with fan_total_efficiency when explicit bhp is omitted. */
    total_static_pressure_inwg: z.number().finite().positive().max(40).optional(),
    /** Explicit design shaft brake horsepower (bhp). Overrides total_static_pressure_inwg formula when provided. */
    bhp: z.number().finite().positive().max(10_000).optional(),
    /** Motor nameplate horsepower (hp). Required under Option 1; optional under Option 2 (used for 5 hp threshold and NEMA motor efficiency lookup). */
    nameplate_hp: z.number().finite().positive().max(10_000).optional(),
    /** Fan total efficiency (0.10 to 0.95). Required when computing bhp from total_static_pressure_inwg. */
    fan_total_efficiency: z.number().finite().min(0.1).max(0.95).optional(),
    /** Drive arrangement (`"direct"` defaults to 0.97; `"belt"` defaults to 0.95). */
    drive_type: z.enum(FAN_DRIVE_TYPES).optional(),
    /** Explicit drive efficiency (0.50 to 1.00). Defaults to 0.97 (direct) or 0.95 (belt). */
    drive_efficiency: z.number().finite().min(0.5).max(1.0).optional(),
    /** Explicit motor efficiency (0.50 to 0.99). Defaults to NEMA MG 1 Table 12-12 NEMA Premium 4-pole TEFC by HP. */
    motor_efficiency: z.number().finite().min(0.5).max(0.99).optional(),
    /** Whether the fan motor is driven by a VFD. Defaults to true for variable_volume systems (false for constant_volume) unless vfd_efficiency is supplied. */
    has_vfd: z.boolean().optional(),
    /** Explicit VFD efficiency (0.70 to 1.00). Defaults to 0.97 when has_vfd is true; 1.00 when no VFD. */
    vfd_efficiency: z.number().finite().min(0.7).max(1.0).optional(),
  })
  .strict()
  .superRefine((fan, ctx) => {
    if (fan.bhp === undefined && fan.total_static_pressure_inwg !== undefined && fan.fan_total_efficiency === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fan_total_efficiency"],
        message: `Fan "${fan.name}" provides total_static_pressure_inwg without bhp; supply fan_total_efficiency (0.10–0.95) to compute shaft BHP.`,
      });
    }
    if (fan.bhp === undefined && fan.total_static_pressure_inwg === undefined && fan.nameplate_hp === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["bhp"],
        message: `Fan "${fan.name}" must specify bhp, total_static_pressure_inwg + fan_total_efficiency, or nameplate_hp.`,
      });
    }
    if (fan.has_vfd === false && fan.vfd_efficiency !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["vfd_efficiency"],
        message: `Fan "${fan.name}" sets has_vfd: false and cannot also specify vfd_efficiency.`,
      });
    }
  });

export const ashrae901FanPowerInputSchema = z
  .object({
    /** Optional HVAC system mark or label (e.g. "AHU-1"). */
    system_name: z.string().trim().min(1).max(80).optional(),
    /** Standard basis cited in outputs (both share identical Table 6.5.3.1-1/2 and Table C403.8.1(1)/(2) equations). */
    standard: z.enum(FAN_POWER_STANDARDS).default("ashrae_90_1_2022"),
    /** Air system volume type: constant_volume (CV) or variable_volume (VAV). */
    system_type: z.enum(FAN_SYSTEM_TYPES),
    /** Compliance path: option1_nameplate_hp (motor nameplate HP) or option2_bhp (fan system BHP + A). */
    compliance_option: z.enum(FAN_COMPLIANCE_OPTIONS),
    /** Design supply airflow CFM_S (cfm, strictly positive). */
    design_supply_cfm: z.number().finite().positive().max(2_000_000),
    /** Optional Table 6.5.3.1-2 / Table C403.8.1(2) pressure drop credits and deductions. */
    pressure_drop_adjustments: z.array(ashrae901PressureDropAdjustmentSchema).max(40).default([]),
    /** Optional list of fans serving the air system (supply, return, relief, exhaust, series fan-powered boxes). Omit to calculate allowable limits only. */
    fans: z.array(ashrae901FanSchema).max(40).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    if (!i.fans) return;
    const seen = new Set<string>();
    i.fans.forEach((fan, idx) => {
      const key = fan.name.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fans", idx, "name"],
          message: `Duplicate fan name "${fan.name}". Give each fan in the system a distinct name.`,
        });
      }
      seen.add(key);

      if (i.compliance_option === "option1_nameplate_hp" && fan.nameplate_hp === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fans", idx, "nameplate_hp"],
          message: `Option 1 (motor nameplate HP) requires nameplate_hp on fan "${fan.name}".`,
        });
      }
      if (i.compliance_option === "option2_bhp" && fan.bhp === undefined && fan.total_static_pressure_inwg === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fans", idx, "bhp"],
          message: `Option 2 (fan system BHP) requires bhp or (total_static_pressure_inwg + fan_total_efficiency) on fan "${fan.name}".`,
        });
      }
    });
  });

export type Ashrae901PressureDropAdjustmentInput = z.input<typeof ashrae901PressureDropAdjustmentSchema>;
export type Ashrae901FanInput = z.input<typeof ashrae901FanSchema>;
export type Ashrae901FanPowerInput = z.input<typeof ashrae901FanPowerInputSchema>;

export interface PressureDropAdjustmentResult {
  readonly index: number;
  readonly kind: PressureDropAdjustmentKind;
  readonly label: string;
  readonly pdPerAirstreamInWg: number;
  readonly airstreams: number;
  readonly effectivePdInWg: number;
  readonly cfmD: number;
  readonly cfmDDefaulted: boolean;
  readonly adjustmentBhp: number;
  readonly isDeduction: boolean;
  readonly basis: string;
}

export interface FanPowerBreakdownRow {
  readonly index: number;
  readonly name: string;
  readonly role: FanRole;
  readonly airflowCfm: number;
  readonly totalStaticPressureInWg: number | null;
  readonly fanTotalEfficiency: number | null;
  readonly driveType: FanDriveType;
  readonly driveEfficiency: number;
  readonly driveEfficiencyDefaulted: boolean;
  readonly bhp: number | null;
  readonly bhpSource: "explicit" | "calculated" | "not_given";
  readonly nameplateHp: number | null;
  readonly motorEfficiency: number | null;
  readonly motorEfficiencySource: "explicit" | "nema_premium_default" | "fractional_default" | "not_applicable";
  readonly motorReferenceHp: number | null;
  readonly hasVfd: boolean;
  readonly vfdEfficiency: number;
  readonly electricalKw: number | null;
}

export type FanPowerComplianceStatus = "PASS" | "FAIL" | "NOT_CHECKED";

export interface Ashrae901FanPowerResult {
  readonly systemName: string | null;
  readonly standard: FanPowerStandard;
  readonly systemType: FanSystemType;
  readonly complianceOption: FanComplianceOption;
  readonly designSupplyCfm: number;
  readonly baseFactor: number;
  readonly baseAllowableHp: number;
  readonly positiveCreditBhp: number;
  readonly deductionBhp: number;
  /** Net pressure drop adjustment A = sum(PD * CFM_D / 4131) in BHP (0 applied under Option 1). */
  readonly computedAdjustmentABhp: number;
  /** Applied pressure drop adjustment A included in allowableHp (equals computedAdjustmentABhp for Option 2, 0 for Option 1). */
  readonly appliedAdjustmentABhp: number;
  /** Final allowable fan system HP (Option 1 nameplate HP) or BHP (Option 2 BHP + A). */
  readonly allowableHp: number;
  readonly adjustments: readonly PressureDropAdjustmentResult[];
  readonly fans: readonly FanPowerBreakdownRow[];
  readonly totalBhp: number | null;
  readonly totalNameplateHp: number | null;
  /** Governing actual fan system power compared against allowableHp (totalNameplateHp for Option 1, totalBhp for Option 2). */
  readonly actualHp: number | null;
  readonly totalElectricalKw: number | null;
  readonly wPerCfm: number | null;
  readonly utilization: number | null;
  readonly marginHp: number | null;
  readonly passes: boolean | null;
  readonly status: FanPowerComplianceStatus;
  /** True when total fan system motor nameplate HP <= 5 hp (ASHRAE 90.1 §6.5.3.1.1 / IECC C403.8.1 small-system threshold). */
  readonly smallSystemExempt: boolean | null;
}

function resolveAdjustment(
  adj: z.output<typeof ashrae901PressureDropAdjustmentSchema>,
  idx: number,
  designSupplyCfm: number,
): PressureDropAdjustmentResult {
  const cfmDDefaulted = adj.cfm_d === undefined;
  const cfmD = adj.cfm_d ?? designSupplyCfm;
  let defaultLabel: string;
  let pdPerAirstreamInWg: number;
  let airstreams = 1;
  let basis: string;

  switch (adj.kind) {
    case "fully_ducted_return_or_exhaust":
      if (adj.laboratory_high_plume) {
        defaultLabel = "Fully ducted lab/vivarium high-plume exhaust";
        pdPerAirstreamInWg = 2.15;
        basis = "Table 6.5.3.1-2 / C403.8.1(2): +2.15 in. w.g. (laboratory/vivarium high-plume exhaust)";
      } else {
        defaultLabel = "Fully ducted return and/or exhaust air system";
        pdPerAirstreamInWg = 0.5;
        basis = "Table 6.5.3.1-2 / C403.8.1(2): +0.50 in. w.g.";
      }
      break;
    case "return_exhaust_airflow_control":
      defaultLabel = "Return and/or exhaust airflow control device";
      pdPerAirstreamInWg = 0.5;
      basis = "Table 6.5.3.1-2 / C403.8.1(2): +0.50 in. w.g.";
      break;
    case "exhaust_filters_scrubbers_particulate":
      defaultLabel = "Exhaust filters, scrubbers, or particulate capture";
      pdPerAirstreamInWg = adj.pressure_drop_inwg ?? 0;
      basis = `Table 6.5.3.1-2 / C403.8.1(2): explicit device PD = +${round(pdPerAirstreamInWg, 3)} in. w.g.`;
      break;
    case "particulate_filtration_merv9_12":
      defaultLabel = "Particulate filtration (MERV 9–12)";
      pdPerAirstreamInWg = 0.5;
      basis = "Table 6.5.3.1-2 / C403.8.1(2): +0.50 in. w.g. (MERV 9 through 12)";
      break;
    case "particulate_filtration_merv13_15":
      defaultLabel = "Particulate filtration (MERV 13–15)";
      pdPerAirstreamInWg = 0.9;
      basis = "Table 6.5.3.1-2 / C403.8.1(2): +0.90 in. w.g. (MERV 13 through 15)";
      break;
    case "particulate_filtration_merv16_hepa": {
      const cleanPd = adj.clean_filter_pd_inwg ?? 0;
      defaultLabel = "Particulate filtration (MERV 16+ / HEPA)";
      pdPerAirstreamInWg = 2 * cleanPd;
      basis = `Table 6.5.3.1-2 / C403.8.1(2): 2 × clean filter PD (${round(cleanPd, 3)}) = +${round(pdPerAirstreamInWg, 3)} in. w.g.`;
      break;
    }
    case "carbon_gas_phase_filtration": {
      const cleanPd = adj.clean_filter_pd_inwg ?? 0;
      defaultLabel = "Carbon / gas-phase air cleaner";
      pdPerAirstreamInWg = cleanPd;
      basis = `Table 6.5.3.1-2 / C403.8.1(2): clean filter PD = +${round(pdPerAirstreamInWg, 3)} in. w.g.`;
      break;
    }
    case "biosafety_cabinet_or_fume_hood":
      defaultLabel = "Biosafety cabinet / fume hood exhaust";
      pdPerAirstreamInWg = adj.pressure_drop_inwg ?? 0;
      basis = `Table 6.5.3.1-2 / C403.8.1(2): explicit cabinet/hood PD = +${round(pdPerAirstreamInWg, 3)} in. w.g.`;
      break;
    case "energy_recovery_device": {
      const eff = adj.erv_effectiveness ?? 0;
      airstreams = adj.airstreams ?? 1;
      const rawPd = 2.2 * eff - 0.5;
      pdPerAirstreamInWg = Math.max(0, rawPd);
      defaultLabel = `Energy recovery device (${round(eff * 100, 1)}% eff., ${airstreams} airstream${airstreams > 1 ? "s" : ""})`;
      basis =
        rawPd < 0
          ? `Table 6.5.3.1-2 / C403.8.1(2): (2.2 × ${round(eff, 3)} - 0.5) = ${round(rawPd, 3)} < 0 => clamped to 0.00 in. w.g./airstream`
          : `Table 6.5.3.1-2 / C403.8.1(2): (2.2 × ${round(eff, 3)} - 0.5) = +${round(pdPerAirstreamInWg, 3)} in. w.g./airstream × ${airstreams}`;
      break;
    }
    case "coil_runaround_loop":
      airstreams = adj.airstreams ?? 1;
      defaultLabel = `Coil runaround loop (${airstreams} airstream${airstreams > 1 ? "s" : ""})`;
      pdPerAirstreamInWg = 0.6;
      basis = `Table 6.5.3.1-2 / C403.8.1(2): +0.60 in. w.g./airstream × ${airstreams}`;
      break;
    case "evaporative_humidifier_cooler":
      defaultLabel = "Evaporative humidifier / cooler";
      pdPerAirstreamInWg = adj.pressure_drop_inwg ?? 0;
      basis = `Table 6.5.3.1-2 / C403.8.1(2): explicit device PD = +${round(pdPerAirstreamInWg, 3)} in. w.g.`;
      break;
    case "sound_attenuation_section":
      defaultLabel = "Sound attenuation section";
      pdPerAirstreamInWg = 0.15;
      basis = "Table 6.5.3.1-2 / C403.8.1(2): +0.15 in. w.g.";
      break;
    case "deduction_systems_without_central_heating":
      defaultLabel = "Deduction: system without central heating";
      pdPerAirstreamInWg = -0.3;
      basis = "Table 6.5.3.1-2 / C403.8.1(2): -0.30 in. w.g. deduction";
      break;
    case "deduction_systems_without_central_cooling":
      defaultLabel = "Deduction: system without central cooling";
      pdPerAirstreamInWg = -0.6;
      basis = "Table 6.5.3.1-2 / C403.8.1(2): -0.60 in. w.g. deduction";
      break;
    case "deduction_systems_with_electric_resistance_heat":
      defaultLabel = "Deduction: electric resistance heating coil";
      pdPerAirstreamInWg = -0.2;
      basis = "Table 6.5.3.1-2 / C403.8.1(2): -0.20 in. w.g. deduction";
      break;
  }

  const effectivePdInWg = pdPerAirstreamInWg * airstreams;
  const adjustmentBhp = (effectivePdInWg * cfmD) / PRESSURE_ADJUSTMENT_DIVISOR;

  return {
    index: idx + 1,
    kind: adj.kind,
    label: adj.label ?? defaultLabel,
    pdPerAirstreamInWg,
    airstreams,
    effectivePdInWg,
    cfmD,
    cfmDDefaulted,
    adjustmentBhp,
    isDeduction: effectivePdInWg < 0,
    basis,
  };
}

/** Pure deterministic solver for ASHRAE 90.1-2022 §6.5.3.1 / IECC 2021 §C403.8.1 fan system power limitation. */
export function ashrae901FanPower(i: z.output<typeof ashrae901FanPowerInputSchema>): Ashrae901FanPowerResult {
  const baseFactor = FAN_POWER_BASE_FACTORS[i.compliance_option][i.system_type];
  const baseAllowableHp = i.design_supply_cfm * baseFactor;

  const adjustments = i.pressure_drop_adjustments.map((adj, idx) => resolveAdjustment(adj, idx, i.design_supply_cfm));
  let positiveCreditBhp = 0;
  let deductionBhp = 0;
  for (const adj of adjustments) {
    if (adj.adjustmentBhp >= 0) positiveCreditBhp += adj.adjustmentBhp;
    else deductionBhp += adj.adjustmentBhp;
  }
  const computedAdjustmentABhp = positiveCreditBhp + deductionBhp;
  const appliedAdjustmentABhp = i.compliance_option === "option2_bhp" ? computedAdjustmentABhp : 0;
  const allowableHp = Math.max(0, baseAllowableHp + appliedAdjustmentABhp);

  const fans: FanPowerBreakdownRow[] = (i.fans ?? []).map((fan, idx) => {
    const driveType: FanDriveType = fan.drive_type ?? "direct";
    const driveEfficiencyDefaulted = fan.drive_efficiency === undefined;
    const driveEfficiency = fan.drive_efficiency ?? DEFAULT_DRIVE_EFFICIENCY[driveType];

    let bhp: number | null = null;
    let bhpSource: FanPowerBreakdownRow["bhpSource"] = "not_given";
    if (fan.bhp !== undefined) {
      bhp = fan.bhp;
      bhpSource = "explicit";
    } else if (fan.total_static_pressure_inwg !== undefined && fan.fan_total_efficiency !== undefined) {
      bhp = (fan.airflow_cfm * fan.total_static_pressure_inwg) / (STANDARD_AIR_BHP_CONSTANT * fan.fan_total_efficiency * driveEfficiency);
      bhpSource = "calculated";
    }

    const hasVfd = fan.has_vfd ?? (fan.vfd_efficiency !== undefined ? true : i.system_type === "variable_volume");
    const vfdEfficiency = hasVfd ? (fan.vfd_efficiency ?? DEFAULT_VFD_EFFICIENCY) : 1.0;

    let motorEfficiency: number | null = null;
    let motorEfficiencySource: FanPowerBreakdownRow["motorEfficiencySource"] = "not_applicable";
    let motorReferenceHp: number | null = null;

    if (fan.motor_efficiency !== undefined) {
      motorEfficiency = fan.motor_efficiency;
      motorEfficiencySource = "explicit";
      motorReferenceHp = fan.nameplate_hp ?? bhp;
    } else if (bhp !== null) {
      const refHp = fan.nameplate_hp ?? bhp;
      const nema = nemaPremiumMotorEfficiency(refHp);
      motorEfficiency = nema.efficiency;
      motorEfficiencySource = nema.fractional ? "fractional_default" : "nema_premium_default";
      motorReferenceHp = nema.standardHp;
    }

    const electricalKw = bhp !== null && motorEfficiency !== null ? (bhp * KW_PER_HP) / (motorEfficiency * vfdEfficiency) : null;

    return {
      index: idx + 1,
      name: fan.name,
      role: fan.role,
      airflowCfm: fan.airflow_cfm,
      totalStaticPressureInWg: fan.total_static_pressure_inwg ?? null,
      fanTotalEfficiency: fan.fan_total_efficiency ?? null,
      driveType,
      driveEfficiency,
      driveEfficiencyDefaulted,
      bhp,
      bhpSource,
      nameplateHp: fan.nameplate_hp ?? null,
      motorEfficiency,
      motorEfficiencySource,
      motorReferenceHp,
      hasVfd,
      vfdEfficiency,
      electricalKw,
    };
  });

  const hasFans = fans.length > 0;
  const allHaveBhp = hasFans && fans.every((f) => f.bhp !== null);
  const allHaveNameplate = hasFans && fans.every((f) => f.nameplateHp !== null);
  const allHaveKw = hasFans && fans.every((f) => f.electricalKw !== null);

  const totalBhp = allHaveBhp ? fans.reduce((s, f) => s + (f.bhp ?? 0), 0) : null;
  const totalNameplateHp = allHaveNameplate ? fans.reduce((s, f) => s + (f.nameplateHp ?? 0), 0) : null;
  const totalElectricalKw = allHaveKw ? fans.reduce((s, f) => s + (f.electricalKw ?? 0), 0) : null;
  const wPerCfm = totalElectricalKw !== null ? (totalElectricalKw * 1000) / i.design_supply_cfm : null;

  const actualHp = i.compliance_option === "option1_nameplate_hp" ? totalNameplateHp : totalBhp;
  const utilization = actualHp !== null && allowableHp > 0 ? actualHp / allowableHp : null;
  const marginHp = actualHp !== null ? allowableHp - actualHp : null;
  const passes = actualHp !== null ? actualHp <= allowableHp + 1e-9 : null;
  const status: FanPowerComplianceStatus = passes === true ? "PASS" : passes === false ? "FAIL" : "NOT_CHECKED";

  let smallSystemExempt: boolean | null = null;
  if (totalNameplateHp !== null) {
    smallSystemExempt = totalNameplateHp <= SMALL_SYSTEM_EXEMPT_HP + 1e-9;
  } else if (totalBhp !== null && totalBhp > SMALL_SYSTEM_EXEMPT_HP) {
    smallSystemExempt = false;
  }

  return {
    systemName: i.system_name ?? null,
    standard: i.standard,
    systemType: i.system_type,
    complianceOption: i.compliance_option,
    designSupplyCfm: i.design_supply_cfm,
    baseFactor,
    baseAllowableHp,
    positiveCreditBhp,
    deductionBhp,
    computedAdjustmentABhp,
    appliedAdjustmentABhp,
    allowableHp,
    adjustments,
    fans,
    totalBhp,
    totalNameplateHp,
    actualHp,
    totalElectricalKw,
    wPerCfm,
    utilization,
    marginHp,
    passes,
    status,
    smallSystemExempt,
  };
}

export function runAshrae901FanPower(i: z.output<typeof ashrae901FanPowerInputSchema>): CalcOutput<Ashrae901FanPowerResult> {
  const r = ashrae901FanPower(i);
  const std = r.standard;
  const t1Clause = std === "iecc_2021" ? "§C403.8.1, Table C403.8.1(1)" : "§6.5.3.1, Table 6.5.3.1-1";
  const t2Clause = std === "iecc_2021" ? "§C403.8.1, Table C403.8.1(2)" : "§6.5.3.1, Table 6.5.3.1-2";
  const exemptClause = std === "iecc_2021" ? "§C403.8.1" : "§6.5.3.1.1";

  const citeT1 = codeRef(std, t1Clause, `${r.systemType === "constant_volume" ? "Constant Volume" : "Variable Volume"} ${r.complianceOption === "option1_nameplate_hp" ? "Option 1 (Motor Nameplate HP)" : "Option 2 (Fan System BHP)"} factor = ${r.baseFactor}`);
  const citeT2 = codeRef(std, t2Clause, "Fan Power Limitation Pressure Drop Adjustment A = sum(PD × CFM_D / 4131)");
  const citeExempt = codeRef(std, exemptClause, "Applies to HVAC systems with total fan system motor nameplate > 5 hp");

  const usesNemaDefault = r.fans.some((f) => f.motorEfficiencySource === "nema_premium_default" || f.motorEfficiencySource === "fractional_default");
  const powerCites: Citation[] = [CITE_FAN_EQ, CITE_AMCA208, ...(usesNemaDefault ? [CITE_NEMA] : [])];

  const values: CalcValue[] = [
    { key: "design_supply_cfm", label: "Design supply airflow CFM_S", value: round(r.designSupplyCfm, 1), unit: "cfm", cite: [citeT1] },
    { key: "base_allowable_hp", label: r.complianceOption === "option1_nameplate_hp" ? "Base allowable nameplate HP" : "Base allowable BHP", value: round(r.baseAllowableHp, 4), unit: "hp", cite: [citeT1] },
    { key: "adjustment_a_bhp", label: "Applied pressure drop adjustment A", value: round(r.appliedAdjustmentABhp, 4), unit: "hp", cite: [citeT1, citeT2] },
    { key: "allowable_hp", label: r.complianceOption === "option1_nameplate_hp" ? "Allowable fan system nameplate HP" : "Allowable fan system BHP", value: round(r.allowableHp, 4), unit: "hp", cite: [citeT1, citeT2] },
    { key: "total_nameplate_hp", label: "Total fan motor nameplate HP", value: r.totalNameplateHp !== null ? round(r.totalNameplateHp, 4) : null, unit: r.totalNameplateHp !== null ? "hp" : null, cite: [citeT1] },
    { key: "total_bhp", label: "Total fan system BHP", value: r.totalBhp !== null ? round(r.totalBhp, 4) : null, unit: r.totalBhp !== null ? "hp" : null, cite: [citeT1, CITE_FAN_EQ] },
    { key: "actual_hp", label: r.complianceOption === "option1_nameplate_hp" ? "Actual fan system nameplate HP" : "Actual fan system BHP", value: r.actualHp !== null ? round(r.actualHp, 4) : null, unit: r.actualHp !== null ? "hp" : null, cite: [citeT1, CITE_FAN_EQ] },
    { key: "total_kw_e", label: "Total fan electrical input power kW_e", value: r.totalElectricalKw !== null ? round(r.totalElectricalKw, 4) : null, unit: r.totalElectricalKw !== null ? "kW" : null, cite: powerCites },
    { key: "w_per_cfm", label: "Specific fan power (W/CFM)", value: r.wPerCfm !== null ? round(r.wPerCfm, 4) : null, unit: null, cite: powerCites },
    { key: "utilization", label: "Fan power utilization (actual / allowable)", value: r.utilization !== null ? round(r.utilization, 4) : null, unit: r.utilization !== null ? "ratio" : null, cite: [citeT1, citeT2] },
    { key: "margin_hp", label: "Allowable power margin (allowable - actual)", value: r.marginHp !== null ? round(r.marginHp, 4) : null, unit: r.marginHp !== null ? "hp" : null, cite: [citeT1, citeT2] },
    { key: "passes", label: "Fan system power limitation passes", value: r.passes, unit: null, cite: [citeT1, citeT2] },
    { key: "status", label: "Compliance status", value: r.status, unit: null, cite: [citeT1, citeT2] },
    { key: "small_system_exempt", label: "Total nameplate <= 5 hp small-system exemption", value: r.smallSystemExempt, unit: null, cite: [citeExempt] },
  ];

  const steps: CalcStep[] = [
    {
      label: `Base fan power limit (${r.systemType === "constant_volume" ? "Constant Volume" : "Variable Volume"}, ${r.complianceOption === "option1_nameplate_hp" ? "Option 1 Nameplate HP" : "Option 2 BHP"})`,
      detail: `${r.designSupplyCfm.toLocaleString("en-US")} CFM × ${r.baseFactor} = ${round(r.baseAllowableHp, 4)} ${r.complianceOption === "option1_nameplate_hp" ? "hp" : "bhp"}`,
      cite: [citeT1],
    },
  ];

  for (const adj of r.adjustments) {
    steps.push({
      label: `Adjustment ${adj.index}: ${adj.label}`,
      detail: `${adj.effectivePdInWg >= 0 ? "+" : ""}${round(adj.effectivePdInWg, 3)} in. w.g. × ${adj.cfmD.toLocaleString("en-US")} CFM${adj.cfmDDefaulted ? " (CFM_S)" : ""} / 4131 = ${adj.adjustmentBhp >= 0 ? "+" : ""}${round(adj.adjustmentBhp, 4)} bhp (${adj.basis})`,
      cite: [citeT2],
    });
  }

  steps.push({
    label: "Net pressure drop adjustment A and allowable power",
    detail:
      r.complianceOption === "option2_bhp"
        ? `A = +${round(r.positiveCreditBhp, 4)} ${r.deductionBhp < 0 ? `${round(r.deductionBhp, 4)}` : "+ 0.0000"} = ${round(r.appliedAdjustmentABhp, 4)} bhp => BHP_allow = ${round(r.baseAllowableHp, 4)} + ${round(r.appliedAdjustmentABhp, 4)} = ${round(r.allowableHp, 4)} bhp`
        : `Option 1 uses motor nameplate HP with no pressure drop adjustment A => HP_allow = ${round(r.allowableHp, 4)} hp${r.adjustments.length > 0 ? ` (computed A = ${round(r.computedAdjustmentABhp, 4)} bhp not applied under Option 1)` : ""}`,
    cite: [citeT1, citeT2],
  });

  for (const fan of r.fans) {
    const bhpDesc =
      fan.bhpSource === "calculated" && fan.totalStaticPressureInWg !== null && fan.fanTotalEfficiency !== null && fan.bhp !== null
        ? `BHP = (${fan.airflowCfm.toLocaleString("en-US")} × ${fan.totalStaticPressureInWg}) / (6356 × ${fan.fanTotalEfficiency} × ${fan.driveEfficiency}) = ${round(fan.bhp, 4)} bhp`
        : fan.bhpSource === "explicit" && fan.bhp !== null
          ? `BHP = ${round(fan.bhp, 4)} bhp (given)`
          : "BHP not supplied";
    const kwDesc =
      fan.electricalKw !== null && fan.motorEfficiency !== null
        ? `; kW_e = ${round(fan.electricalKw, 4)} kW (η_motor = ${fan.motorEfficiency}${fan.motorEfficiencySource === "explicit" ? "" : " NEMA default"}, η_vfd = ${fan.vfdEfficiency})`
        : "";
    const npDesc = fan.nameplateHp !== null ? `; nameplate = ${fan.nameplateHp} hp` : "";
    steps.push({
      label: `Fan ${fan.index}: ${fan.name} (${fan.role})`,
      detail: `${fan.airflowCfm.toLocaleString("en-US")} CFM; ${bhpDesc}${npDesc}${kwDesc}`,
      cite: powerCites,
    });
  }

  const issues: CalcIssue[] = [];

  if (r.complianceOption === "option1_nameplate_hp" && r.adjustments.length > 0) {
    issues.push({
      severity: "warning",
      message: `${t1Clause} Option 1 (motor nameplate HP) does not permit pressure drop adjustments A (computed A = ${round(r.computedAdjustmentABhp, 4)} bhp was ignored). Switch to compliance_option: "option2_bhp" to claim Table 6.5.3.1-2 / C403.8.1(2) credits.`,
      cite: [citeT1, citeT2],
    });
  }

  if (r.complianceOption === "option2_bhp" && r.baseAllowableHp + r.appliedAdjustmentABhp <= 0) {
    issues.push({
      severity: "error",
      message: `Pressure drop deductions (${round(r.appliedAdjustmentABhp, 4)} bhp) exceed base allowable fan power (${round(r.baseAllowableHp, 4)} bhp); allowable BHP clamped to 0.`,
      cite: [citeT1, citeT2],
    });
  }

  if (r.fans.length === 0) {
    issues.push({
      severity: "warning",
      message: "Not checked: no fans were supplied, so actual fan power, electrical input kW_e, and PASS/FAIL compliance were not evaluated (actual_hp and passes are null). Supply fans to verify compliance.",
      cite: [citeT1],
    });
  } else if (r.passes === false && r.actualHp !== null && r.utilization !== null && r.marginHp !== null) {
    const unitWord = r.complianceOption === "option1_nameplate_hp" ? "nameplate hp" : "bhp";
    issues.push({
      severity: "error",
      message: `Fan system exceeds ${t1Clause} limit: actual ${round(r.actualHp, 4)} ${unitWord} > allowable ${round(r.allowableHp, 4)} ${unitWord} (utilization = ${round(r.utilization, 4)}, shortfall = ${round(Math.abs(r.marginHp), 4)} ${unitWord}).`,
      cite: [citeT1, citeT2],
    });
  }

  if (r.smallSystemExempt === true && r.totalNameplateHp !== null) {
    issues.push({
      severity: "info",
      message: `Total fan system motor nameplate (${round(r.totalNameplateHp, 2)} hp) is <= ${SMALL_SYSTEM_EXEMPT_HP} hp: exempt from ${t1Clause} fan power limitation per ${exemptClause}. Compliance check is still reported above for reference.`,
      cite: [citeExempt],
    });
  }

  if (usesNemaDefault) {
    issues.push({
      severity: "info",
      message: "One or more fans omitted motor_efficiency and used NEMA MG 1-2021 Table 12-12 4-pole TEFC NEMA Premium defaults (or 0.80 for fractional HP < 1 hp) for kW_e and W/CFM.",
      cite: [CITE_NEMA],
    });
  }

  issues.push({
    severity: "info",
    message: ASHRAE901_FAN_POWER_INPUTS_NOTE,
    cite: [CITE_AMCA208],
  });

  return { values, steps, issues, detail: r };
}

export const ASHRAE901_FAN_POWER_EXAMPLE: Ashrae901FanPowerInput = {
  system_name: "AHU-1",
  standard: "ashrae_90_1_2022",
  system_type: "variable_volume",
  compliance_option: "option2_bhp",
  design_supply_cfm: 20_000,
  pressure_drop_adjustments: [
    { kind: "fully_ducted_return_or_exhaust", cfm_d: 18_000 },
    { kind: "particulate_filtration_merv13_15" },
    { kind: "energy_recovery_device", erv_effectiveness: 0.7, airstreams: 2, cfm_d: 6_000 },
  ],
  fans: [
    {
      name: "SF-1",
      role: "supply",
      airflow_cfm: 20_000,
      total_static_pressure_inwg: 4.5,
      fan_total_efficiency: 0.72,
      drive_type: "direct",
      nameplate_hp: 25,
      motor_efficiency: 0.936,
      has_vfd: true,
      vfd_efficiency: 0.97,
    },
    {
      name: "RF-1",
      role: "return",
      airflow_cfm: 18_000,
      total_static_pressure_inwg: 1.8,
      fan_total_efficiency: 0.68,
      drive_type: "belt",
      nameplate_hp: 10,
      motor_efficiency: 0.917,
      has_vfd: true,
      vfd_efficiency: 0.97,
    },
  ],
};

export const ASHRAE901_FAN_POWER_CALC = defineCalc({
  id: ASHRAE901_FAN_POWER_CALC_ID,
  version: ASHRAE901_FAN_POWER_CALC_VERSION,
  domain: "mechanical",
  title: "Fan system power limitation and pressure drop allowance (ASHRAE 90.1-2022 §6.5.3.1 / IECC 2021 §C403.8.1)",
  summary:
    "ASHRAE 90.1-2022 §6.5.3.1 (Tables 6.5.3.1-1 & 6.5.3.1-2) and IECC 2021 §C403.8.1 fan system power limitation for constant-volume and variable-volume HVAC systems under Option 1 (motor nameplate HP) or Option 2 (fan system BHP + pressure drop adjustment A = sum(PD × CFM_D / 4131) with credits and deductions), per-fan shaft BHP = (CFM × SP)/(6356 × η_fan × η_drive), electrical input power kW_e with NEMA MG 1 Premium motor defaults and VFD efficiency, specific fan power (W/CFM), and <= 5 hp small-system threshold check.",
  codeFamily: null,
  needsModel: false,
  input: ashrae901FanPowerInputSchema,
  example: ASHRAE901_FAN_POWER_EXAMPLE,
  references: ASHRAE901_FAN_POWER_REFERENCES,
  run: (input) => runAshrae901FanPower(input),
});
