// SPDX-License-Identifier: Apache-2.0
import { defineCalc, round, type Citation, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import { z } from "zod";
import { BATTERY_UPS_IEEE485_CALC_ID, BATTERY_UPS_IEEE485_CALC_VERSION } from "./battery-ups-id";
import { BATTERY_UPS_IEEE485_REFERENCES } from "./battery-ups-references";

export { BATTERY_UPS_IEEE485_CALC_ID, BATTERY_UPS_IEEE485_CALC_VERSION } from "./battery-ups-id";

export const BATTERY_SYSTEM_MODES = ["dc_stationary", "ac_ups"] as const;
export type BatterySystemMode = (typeof BATTERY_SYSTEM_MODES)[number];

export const BATTERY_CHEMISTRIES = ["vlra_agm", "vla_flooded", "nicd", "lithium_lfp"] as const;
export type BatteryChemistry = (typeof BATTERY_CHEMISTRIES)[number];

export type BatteryUpsStatus = "PASS" | "FAIL";

export const BATTERY_UPS_INPUTS_NOTE =
  "Inputs taken as given: system mode, nominal DC voltage, chemistry, duty cycle or UPS kW/autonomy, voltage window, ambient temperature, design margin, aging factor, and recharge parameters are supplied by the engineer. Four hand-worked synthetic reference cases are pinned to v1.0.0.";

export const BATTERY_UPS_SCOPE_NOTE =
  "Deterministic IEEE Std 485-2020 (VLA/VRLA), IEEE Std 1115 (Ni-Cd), and commercial LiFePO4 UPS cell count, Peukert C8 rate-adjusted duty-cycle capacity, IEEE 946 charger sizing, recharge heat rejection, and NEC 480 / IEEE 1635 hydrogen dilution ventilation screen. Outside this calculation: manufacturer-specific cell discharge curves (Rt/Kt plate tables), short-circuit DC fault contribution (IEEE 946 Annex), rack seismic bracing (IEEE 693 / ASCE 7), DC breaker selective coordination, and UL 9540A thermal-runaway fire-protection engineering.";

const RATED_HOURS_C8 = 8;
const CHARGER_RECTIFIER_EFFICIENCY = 0.9;
const WATTS_TO_BTUH = 3.412142;
/** Faraday H2 evolution rate at 25 C (77 F): 0.000269 cfm/A/cell divided by 1% (0.01) max H2 concentration = 0.0269 cfm/(A*cell). */
const H2_VENT_CFM_PER_AMP_CELL = 0.0269;

const STANDARD_AH_STEPS = [
  25, 35, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350, 400, 500, 600, 700, 800, 1000, 1200, 1500, 1800, 2000, 2500, 3000, 3500, 4000,
] as const;

const STANDARD_CHARGER_AMPS = [25, 35, 50, 75, 100, 150, 200, 300, 400] as const;

interface ChemistryProfile {
  readonly label: string;
  readonly standard: string;
  readonly nominalVPerCell: number;
  readonly defaultEodVPerCell: number;
  readonly defaultFloatVPerCell: number;
  readonly peukertK: number;
  readonly defaultRechargeEff: number;
  readonly emitsHydrogen: boolean;
  /** Fraction of rated C8 Ah per string assumed as worst-case equalize/overcharge gassing current (A/Ah). */
  readonly gassingCFraction: number;
  readonly ktTable: readonly (readonly [number, number])[];
}

/**
 * Chemistry constants and temperature correction tables (Kt vs ambient temp F, 32 F to 120 F).
 * Lead-acid Kt values follow IEEE Std 485-2020 Table 1 (1.215 SG baseline, 77 F = 1.00).
 * Ni-Cd Kt values follow IEEE Std 1115 medium-rate temperature derating (77 F = 1.00).
 * LiFePO4 Kt values reflect commercial stationary LFP low-temperature capacity derating (77 F = 1.00).
 */
const LEAD_ACID_KT_TABLE: readonly (readonly [number, number])[] = [
  [32, 1.38],
  [35, 1.35],
  [40, 1.3],
  [45, 1.24],
  [50, 1.19],
  [55, 1.15],
  [60, 1.11],
  [65, 1.08],
  [70, 1.04],
  [75, 1.01],
  [77, 1.0],
  [80, 0.98],
  [85, 0.96],
  [90, 0.94],
  [95, 0.92],
  [100, 0.91],
  [110, 0.89],
  [120, 0.86],
];

const NICD_KT_TABLE: readonly (readonly [number, number])[] = [
  [32, 1.18],
  [40, 1.14],
  [50, 1.09],
  [60, 1.05],
  [68, 1.02],
  [77, 1.0],
  [86, 0.99],
  [100, 0.98],
  [120, 0.97],
];

const LFP_KT_TABLE: readonly (readonly [number, number])[] = [
  [32, 1.2],
  [40, 1.14],
  [50, 1.08],
  [60, 1.04],
  [68, 1.01],
  [77, 1.0],
  [86, 0.99],
  [100, 0.98],
  [120, 0.98],
];

export const BATTERY_CHEMISTRY_PROFILES: Readonly<Record<BatteryChemistry, ChemistryProfile>> = {
  vla_flooded: {
    label: "VLA Flooded Lead-Acid",
    standard: "IEEE Std 485-2020",
    nominalVPerCell: 2.0,
    defaultEodVPerCell: 1.75,
    defaultFloatVPerCell: 2.17,
    peukertK: 1.15,
    defaultRechargeEff: 1.1,
    emitsHydrogen: true,
    gassingCFraction: 0.05,
    ktTable: LEAD_ACID_KT_TABLE,
  },
  vlra_agm: {
    label: "VRLA AGM Lead-Acid",
    standard: "IEEE Std 485-2020",
    nominalVPerCell: 2.0,
    defaultEodVPerCell: 1.75,
    defaultFloatVPerCell: 2.2,
    peukertK: 1.18,
    defaultRechargeEff: 1.1,
    emitsHydrogen: true,
    gassingCFraction: 0.01,
    ktTable: LEAD_ACID_KT_TABLE,
  },
  nicd: {
    label: "Nickel-Cadmium (Ni-Cd)",
    standard: "IEEE Std 1115",
    nominalVPerCell: 1.2,
    defaultEodVPerCell: 1.1,
    defaultFloatVPerCell: 1.4,
    peukertK: 1.1,
    defaultRechargeEff: 1.15,
    emitsHydrogen: true,
    gassingCFraction: 0.05,
    ktTable: NICD_KT_TABLE,
  },
  lithium_lfp: {
    label: "Lithium Iron Phosphate (LiFePO4)",
    standard: "Commercial Li-Ion UPS / IEEE 1679.1",
    nominalVPerCell: 3.2,
    defaultEodVPerCell: 2.7,
    defaultFloatVPerCell: 3.35,
    peukertK: 1.03,
    defaultRechargeEff: 1.03,
    emitsHydrogen: false,
    gassingCFraction: 0,
    ktTable: LFP_KT_TABLE,
  },
};

const cite = (code: string, edition: string | null, clause: string, text: string, source: Citation["source"] = "method"): Citation => ({
  source,
  code,
  edition,
  clause,
  text,
});

const CITE_CELLS = cite("IEEE Std 485", "2020", "§5.3", "IEEE Std 485-2020 §5.3 — Cell count selection from DC system voltage window");
const CITE_DUTY = cite("IEEE Std 485", "2020", "§6.2", "IEEE Std 485-2020 §6.2 — Duty cycle multi-section sizing with Peukert C8 rate conversion");
const CITE_TEMP = cite("IEEE Std 485", "2020", "Table 1", "IEEE Std 485-2020 Table 1 / IEEE Std 1115 — Electrolyte temperature correction factor Kt");
const CITE_DERATE = cite("IEEE Std 485", "2020", "§6.3", "IEEE Std 485-2020 §6.3 — Temperature, design margin, and aging derating factors");
const CITE_PARALLEL = cite("IEEE Std 485", "2020", "§5.2", "IEEE Std 485-2020 §5.2 — Parallel string limit advisory (<= 4 strings)");
const CITE_CHARGER = cite("IEEE Std 946", "2020", "§5.2", "IEEE Std 946 — Stationary battery charger sizing and recharge heat rejection");
const CITE_VENT = cite("NEC / IEEE Std 1635", "2020", "480.10(A)", "NEC 480.10(A) / IEEE Std 1635 / ASHRAE 21 / IFC §1207 — Battery room ventilation advisory", "code");

export const batteryDutyPeriodSchema = z
  .object({
    /** Consecutive duty-cycle step duration in minutes. */
    duration_min: z.number().finite().positive().max(4320),
    /** Step discharge current in Amperes DC. */
    load_a: z.number().finite().positive().max(50_000),
  })
  .strict();

export const batteryUpsIeee485InputSchema = z
  .object({
    mark: z.string().trim().min(1).max(80).optional(),
    mode: z.enum(BATTERY_SYSTEM_MODES),
    chemistry: z.enum(BATTERY_CHEMISTRIES),
    /** Nominal DC system voltage for dc_stationary mode (e.g. 48, 125, 250 V). */
    nominal_v: z.number().finite().positive().max(1500).optional(),
    /** Nominal DC bus voltage for ac_ups mode (e.g. 240, 480 V). */
    dc_bus_v: z.number().finite().positive().max(1500).optional(),
    /** Commercial UPS AC output real power in kW (ac_ups mode). */
    ups_load_kw: z.number().finite().positive().max(10_000).optional(),
    /** Commercial UPS load power factor (ac_ups mode, default 0.90). */
    ups_load_pf: z.number().finite().min(0.5).max(1).default(0.9),
    /** UPS inverter DC-to-AC conversion efficiency (ac_ups mode, default 0.94). */
    inverter_efficiency: z.number().finite().min(0.5).max(0.999).default(0.94),
    /** Constant DC discharge current in Amperes (alternative to periods or load_kw in dc_stationary mode). */
    load_a: z.number().finite().positive().max(50_000).optional(),
    /** Constant DC discharge power in kW (alternative to load_a or periods in dc_stationary mode). */
    load_kw: z.number().finite().positive().max(10_000).optional(),
    /** Constant autonomy runtime in minutes (used with ups_load_kw, load_a, or load_kw). */
    runtime_min: z.number().finite().positive().max(4320).optional(),
    /** Consecutive IEEE 485 §6.2 step duty-cycle periods (1 to 10 periods). */
    periods: z.array(batteryDutyPeriodSchema).min(1).max(10).optional(),
    /** Minimum allowable DC bus voltage (default 0.875 * nominal_v). */
    min_system_v: z.number().finite().positive().max(1500).optional(),
    /** Maximum allowable DC bus voltage (default 1.10 * nominal_v). */
    max_system_v: z.number().finite().positive().max(1800).optional(),
    /** End-of-discharge voltage per cell (chemistry default: 1.75 V lead-acid, 1.10 V Ni-Cd, 2.70 V LFP). */
    eod_v_per_cell: z.number().finite().positive().max(5).optional(),
    /** Float charge voltage per cell (chemistry default: 2.17 V VLA, 2.20 V VRLA, 1.40 V Ni-Cd, 3.35 V LFP). */
    float_v_per_cell: z.number().finite().positive().max(5).optional(),
    /** Lowest expected electrolyte/room ambient temperature in deg F (32 to 120 F, default 77 F). */
    ambient_temp_f: z.number().finite().min(32).max(120).default(77),
    /** IEEE 485 §6.3.2 design margin multiplier (>= 1.0, default 1.10). */
    design_margin: z.number().finite().min(1).max(2.5).default(1.1),
    /** IEEE 485 §6.3.3 aging factor (>= 1.0, default 1.25 for 80% EOL; 1.0 option for LFP/custom). */
    aging_factor: z.number().finite().min(1).max(2).default(1.25),
    /** Battery recharge time in hours (default 8 h). */
    recharge_hours: z.number().finite().min(1).max(72).default(8),
    /** Recharge efficiency factor K_chg (chemistry default: 1.10 VLA/VRLA, 1.15 Ni-Cd, 1.03 LFP). */
    recharge_efficiency_factor: z.number().finite().min(1).max(1.5).optional(),
    /** Continuous steady-state DC load supplied by the charger during recharge in Amperes (default 0 A). */
    continuous_dc_load_a: z.number().finite().nonnegative().max(50_000).default(0),
    /** Number of parallel battery strings (1 to 12, default 1; warns if > 4 per IEEE 485 §5.2). */
    parallel_strings: z.number().int().min(1).max(12).default(1),
    /** Optional provided C8 Ah capacity per string to verify PASS/FAIL utilization. */
    provided_ah_per_string: z.number().finite().positive().max(100_000).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    const nominalV = i.mode === "ac_ups" ? (i.dc_bus_v ?? i.nominal_v) : (i.nominal_v ?? i.dc_bus_v);
    if (nominalV === undefined) {
      ctx.addIssue({
        code: "custom",
        path: [i.mode === "ac_ups" ? "dc_bus_v" : "nominal_v"],
        message: i.mode === "ac_ups" ? "Provide dc_bus_v for ac_ups mode (e.g. 240 or 480 V)" : "Provide nominal_v for dc_stationary mode (e.g. 48, 125, or 250 V)",
      });
    }
    if (i.min_system_v !== undefined && i.max_system_v !== undefined && i.min_system_v >= i.max_system_v) {
      ctx.addIssue({ code: "custom", path: ["min_system_v"], message: "min_system_v must be less than max_system_v" });
    }
    if (i.eod_v_per_cell !== undefined && i.float_v_per_cell !== undefined && i.eod_v_per_cell >= i.float_v_per_cell) {
      ctx.addIssue({ code: "custom", path: ["eod_v_per_cell"], message: "eod_v_per_cell must be less than float_v_per_cell" });
    }

    const hasPeriods = i.periods !== undefined && i.periods.length > 0;
    if (i.mode === "ac_ups") {
      if (i.load_a !== undefined || i.load_kw !== undefined) {
        ctx.addIssue({ code: "custom", path: ["ups_load_kw"], message: "In ac_ups mode, specify ups_load_kw and runtime_min (not load_a/load_kw)" });
      }
      if (!hasPeriods && i.ups_load_kw === undefined) {
        ctx.addIssue({ code: "custom", path: ["ups_load_kw"], message: "Provide ups_load_kw in ac_ups mode" });
      }
      if (!hasPeriods && i.runtime_min === undefined) {
        ctx.addIssue({ code: "custom", path: ["runtime_min"], message: "Provide runtime_min when periods is omitted" });
      }
      if (hasPeriods && i.runtime_min !== undefined) {
        ctx.addIssue({ code: "custom", path: ["runtime_min"], message: "Provide either periods or runtime_min, not both" });
      }
    } else {
      if (i.ups_load_kw !== undefined) {
        ctx.addIssue({ code: "custom", path: ["ups_load_kw"], message: "ups_load_kw applies to ac_ups mode; use load_a, load_kw, or periods in dc_stationary mode" });
      }
      const constantSources = Number(i.load_a !== undefined) + Number(i.load_kw !== undefined);
      if (hasPeriods && (constantSources > 0 || i.runtime_min !== undefined)) {
        ctx.addIssue({ code: "custom", path: ["periods"], message: "Provide either multi-period periods or constant load_a/load_kw with runtime_min, not both" });
      }
      if (!hasPeriods) {
        if (constantSources === 0) {
          ctx.addIssue({ code: "custom", path: ["load_a"], message: "Provide periods or constant load_a / load_kw with runtime_min" });
        } else if (constantSources > 1) {
          ctx.addIssue({ code: "custom", path: ["load_kw"], message: "Provide either load_a or load_kw, not both" });
        }
        if (i.runtime_min === undefined) {
          ctx.addIssue({ code: "custom", path: ["runtime_min"], message: "Provide runtime_min with constant load_a / load_kw" });
        }
      }
    }
  });

export type BatteryUpsIeee485Input = z.input<typeof batteryUpsIeee485InputSchema>;
export type BatteryUpsIeee485ParsedInput = z.output<typeof batteryUpsIeee485InputSchema>;

export interface BatteryDutySectionResult {
  readonly section: number;
  readonly durationMin: number;
  readonly cumulativeMin: number;
  readonly loadA: number;
  readonly rawAhCumulative: number;
  readonly uncorrectedAh: number;
}

export interface BatteryUpsIeee485Result {
  readonly status: BatteryUpsStatus;
  readonly failedChecks: readonly string[];
  readonly warnings: readonly string[];
  readonly mark: string | null;
  readonly mode: BatterySystemMode;
  readonly chemistry: BatteryChemistry;
  readonly chemistryLabel: string;
  readonly governingStandard: string;
  readonly nominalV: number;
  readonly minSystemV: number;
  readonly maxSystemV: number;
  readonly eodVPerCell: number;
  readonly floatVPerCell: number;
  readonly nCellsMin: number;
  readonly nCellsMax: number;
  readonly nCellsSelected: number;
  readonly windowConflict: boolean;
  readonly floatBusV: number;
  readonly eodBusV: number;
  readonly upsLoadKw: number | null;
  readonly upsLoadKva: number | null;
  readonly upsLoadPf: number | null;
  readonly inverterEfficiency: number | null;
  readonly peukertK: number;
  readonly totalDurationMin: number;
  readonly iDcA: number;
  readonly ahRaw: number;
  readonly governingSection: number;
  readonly sections: readonly BatteryDutySectionResult[];
  readonly ahUncorrected: number;
  readonly ambientTempF: number;
  readonly ktFactor: number;
  readonly designMargin: number;
  readonly agingFactor: number;
  readonly combinedDeratingFactor: number;
  readonly ahRequired: number;
  readonly parallelStrings: number;
  readonly parallelStringsWarning: boolean;
  readonly ahPerStringRequired: number;
  readonly recommendedAhPerString: number;
  readonly providedAhPerString: number | null;
  readonly providedAhTotal: number | null;
  readonly capacityUtilization: number | null;
  readonly capacityOk: boolean;
  readonly rechargeHours: number;
  readonly rechargeEfficiencyFactor: number;
  readonly continuousDcLoadA: number;
  readonly chargerAmpsMin: number;
  readonly chargerStandardA: number;
  readonly heatRejectionWatts: number;
  readonly heatRejectionBtuh: number;
  readonly emitsHydrogen: boolean;
  readonly qVentCfm: number;
  readonly ventilationBasis: string;
}

/** Piecewise-linear interpolation of Kt(ambient_temp_f) across [32 F, 120 F]. */
export function interpolateKt(chemistry: BatteryChemistry, ambientTempF: number): number {
  const table = BATTERY_CHEMISTRY_PROFILES[chemistry].ktTable;
  const first = table[0];
  const last = table[table.length - 1];
  if (!first || !last) return 1;
  if (ambientTempF <= first[0]) return first[1];
  if (ambientTempF >= last[0]) return last[1];
  for (let i = 0; i < table.length - 1; i++) {
    const low = table[i];
    const high = table[i + 1];
    if (!low || !high) continue;
    const [t0, k0] = low;
    const [t1, k1] = high;
    if (ambientTempF >= t0 && ambientTempF <= t1) {
      if (t1 === t0) return k0;
      const frac = (ambientTempF - t0) / (t1 - t0);
      return k0 + frac * (k1 - k0);
    }
  }
  return last[1];
}

/** Peukert C8 capacity rating factor Kp(t_hr) = t^(1/k) * T_R^(1 - 1/k) [Ah_C8 / A]. */
export function peukertC8Factor(durationHours: number, peukertK: number): number {
  const invK = 1 / peukertK;
  return Math.pow(durationHours, invK) * Math.pow(RATED_HOURS_C8, 1 - invK);
}

function nextStandardAh(requiredPerString: number): number {
  for (const step of STANDARD_AH_STEPS) {
    if (step >= requiredPerString - 1e-9) return step;
  }
  return Math.ceil(requiredPerString / 500) * 500;
}

function nextStandardChargerA(minAmps: number): number {
  for (const step of STANDARD_CHARGER_AMPS) {
    if (step >= minAmps - 1e-9) return step;
  }
  return Math.ceil(minAmps / 100) * 100;
}

export function runBatteryUpsIeee485(rawInput: BatteryUpsIeee485Input): CalcOutput<BatteryUpsIeee485Result> {
  const i = batteryUpsIeee485InputSchema.parse(rawInput);
  const profile = BATTERY_CHEMISTRY_PROFILES[i.chemistry];

  const nominalV = i.mode === "ac_ups" ? (i.dc_bus_v ?? i.nominal_v) : (i.nominal_v ?? i.dc_bus_v);
  if (nominalV === undefined) throw new Error("Missing nominal DC voltage");
  const minSystemV = i.min_system_v ?? nominalV * 0.875;
  const maxSystemV = i.max_system_v ?? nominalV * 1.1;
  const eodVPerCell = i.eod_v_per_cell ?? profile.defaultEodVPerCell;
  const floatVPerCell = i.float_v_per_cell ?? profile.defaultFloatVPerCell;

  // 1. Cell count bounds (IEEE 485 §5.3)
  const nCellsMin = Math.ceil(minSystemV / eodVPerCell - 1e-12);
  const nCellsMax = Math.floor(maxSystemV / floatVPerCell + 1e-12);
  const windowConflict = nCellsMin > nCellsMax;
  const nCellsSelected = nCellsMin;
  const floatBusV = nCellsSelected * floatVPerCell;
  const eodBusV = nCellsSelected * eodVPerCell;

  // 2. Duty cycle periods & governing DC current
  let upsLoadKw: number | null = null;
  let upsLoadKva: number | null = null;
  let upsLoadPf: number | null = null;
  let inverterEfficiency: number | null = null;

  const periods: { duration_min: number; load_a: number }[] = [];
  if (i.periods && i.periods.length > 0) {
    for (const p of i.periods) periods.push({ duration_min: p.duration_min, load_a: p.load_a });
    if (i.mode === "ac_ups" && i.ups_load_kw !== undefined) {
      upsLoadKw = i.ups_load_kw;
      upsLoadPf = i.ups_load_pf;
      upsLoadKva = i.ups_load_kw / i.ups_load_pf;
      inverterEfficiency = i.inverter_efficiency;
    }
  } else if (i.mode === "ac_ups") {
    if (i.ups_load_kw === undefined || i.runtime_min === undefined) throw new Error("Missing ups_load_kw or runtime_min");
    upsLoadKw = i.ups_load_kw;
    upsLoadPf = i.ups_load_pf;
    upsLoadKva = upsLoadKw / upsLoadPf;
    inverterEfficiency = i.inverter_efficiency;
    const iDcUps = (upsLoadKw * 1000) / (inverterEfficiency * minSystemV);
    periods.push({ duration_min: i.runtime_min, load_a: iDcUps });
  } else if (i.load_a !== undefined) {
    if (i.runtime_min === undefined) throw new Error("Missing runtime_min");
    periods.push({ duration_min: i.runtime_min, load_a: i.load_a });
  } else {
    if (i.load_kw === undefined || i.runtime_min === undefined) throw new Error("Missing load_kw or runtime_min");
    const iDcFromKw = (i.load_kw * 1000) / minSystemV;
    periods.push({ duration_min: i.runtime_min, load_a: iDcFromKw });
  }

  // 3. IEEE 485 §6.2 Multi-section sizing with Peukert C8 rate conversion
  const peukertK = profile.peukertK;
  const sections: BatteryDutySectionResult[] = [];
  let cumulativeMin = 0;
  let rawAhCumulative = 0;
  let peakLoadA = 0;
  let governingSection = 1;
  let ahUncorrected = 0;

  for (let s = 0; s < periods.length; s++) {
    const period = periods[s];
    if (!period) continue;
    cumulativeMin += period.duration_min;
    rawAhCumulative += period.load_a * (period.duration_min / 60);
    if (period.load_a > peakLoadA) peakLoadA = period.load_a;

    // IEEE 485 §6.2 superposition: F_S = sum_{p=1..S} (A_p - A_{p-1}) * Kp(t_{p->S})
    let fSection = 0;
    for (let p = 0; p <= s; p++) {
      const curr = periods[p];
      if (!curr) continue;
      const prev = p === 0 ? undefined : periods[p - 1];
      const aCurr = curr.load_a;
      const aPrev = prev ? prev.load_a : 0;
      let elapsedMin = 0;
      for (let j = p; j <= s; j++) {
        const step = periods[j];
        if (step) elapsedMin += step.duration_min;
      }
      fSection += (aCurr - aPrev) * peukertC8Factor(elapsedMin / 60, peukertK);
    }
    const clampedSection = Math.max(0, fSection);
    sections.push({
      section: s + 1,
      durationMin: period.duration_min,
      cumulativeMin,
      loadA: period.load_a,
      rawAhCumulative,
      uncorrectedAh: clampedSection,
    });
    if (clampedSection > ahUncorrected) {
      ahUncorrected = clampedSection;
      governingSection = s + 1;
    }
  }

  const ahRaw = rawAhCumulative;
  const totalDurationMin = cumulativeMin;
  const iDcA = peakLoadA;

  // 4. IEEE 485 §6.3 Derating Multipliers
  const ktFactor = interpolateKt(i.chemistry, i.ambient_temp_f);
  const designMargin = i.design_margin;
  const agingFactor = i.aging_factor;
  const combinedDeratingFactor = ktFactor * designMargin * agingFactor;
  const ahRequired = ahUncorrected * combinedDeratingFactor;

  const parallelStrings = i.parallel_strings;
  const parallelStringsWarning = parallelStrings > 4;
  const ahPerStringRequired = ahRequired / parallelStrings;
  const recommendedAhPerString = nextStandardAh(ahPerStringRequired);

  const providedAhPerString = i.provided_ah_per_string ?? null;
  const providedAhTotal = providedAhPerString !== null ? providedAhPerString * parallelStrings : null;
  const capacityUtilization = providedAhTotal !== null ? ahRequired / providedAhTotal : null;
  const capacityOk = providedAhTotal === null ? true : providedAhTotal + 1e-9 >= ahRequired;

  // 5. IEEE 946 Battery Charger Sizing & Thermal Heat Rejection
  const rechargeHours = i.recharge_hours;
  const rechargeEfficiencyFactor = i.recharge_efficiency_factor ?? profile.defaultRechargeEff;
  const continuousDcLoadA = i.continuous_dc_load_a;
  const chargerAmpsMin = continuousDcLoadA + (ahRaw * rechargeEfficiencyFactor) / rechargeHours;
  const chargerStandardA = nextStandardChargerA(chargerAmpsMin);

  const chargerLossWatts = floatBusV * chargerAmpsMin * ((1 - CHARGER_RECTIFIER_EFFICIENCY) / CHARGER_RECTIFIER_EFFICIENCY);
  const batteryRechargeLossWatts = floatBusV * ((ahRaw * (rechargeEfficiencyFactor - 1)) / rechargeHours);
  const heatRejectionWatts = chargerLossWatts + batteryRechargeLossWatts;
  const heatRejectionBtuh = heatRejectionWatts * WATTS_TO_BTUH;

  // 6. NEC 480 / IEEE 1635 / ASHRAE 21 / IFC §1207 Hydrogen Ventilation Advisory
  const basisAhPerString = providedAhPerString ?? recommendedAhPerString;
  const qVentCfm = profile.emitsHydrogen
    ? H2_VENT_CFM_PER_AMP_CELL * nCellsSelected * parallelStrings * (profile.gassingCFraction * basisAhPerString)
    : 0;
  const ventilationBasis = profile.emitsHydrogen
    ? `IEEE 1635 / ASHRAE 21 H2 dilution (<1% vol) at ${round(profile.gassingCFraction * 100, 1)}% C8 equalize gassing (${round(basisAhPerString, 0)} Ah/string)`
    : "LiFePO4 sealed cells do not evolve H2 during normal charging; verify UL 9540A / IFC 1207 / NFPA 855 thermal-runaway ventilation separately";

  // 7. Issues & Governing Status
  const failedChecks: string[] = [];
  const warnings: string[] = [];
  const issues: CalcIssue[] = [];

  if (windowConflict) {
    failedChecks.push("voltage_window");
    issues.push({
      severity: "error",
      message: `Cell count window conflict: min_system_v (${round(minSystemV, 2)} V) requires at least ${nCellsMin} cells at ${eodVPerCell} V/cell EOD, while max_system_v (${round(maxSystemV, 2)} V) allows at most ${nCellsMax} cells at ${floatVPerCell} V/cell float. Widen the DC voltage window or lower eod_v_per_cell.`,
      cite: [CITE_CELLS],
    });
  }

  if (!capacityOk && providedAhPerString !== null && providedAhTotal !== null) {
    failedChecks.push("battery_capacity");
    issues.push({
      severity: "error",
      message: `Undersized battery bank: required ${round(ahRequired, 2)} Ah (${round(ahPerStringRequired, 2)} Ah/string) exceeds provided ${round(providedAhTotal, 2)} Ah (${round(providedAhPerString, 2)} Ah/string x ${parallelStrings}, utilization ${round(capacityUtilization ?? 0, 3)}). Upsize to at least ${recommendedAhPerString} Ah/string.`,
      cite: [CITE_DERATE],
    });
  }

  if (parallelStringsWarning) {
    const msg = `Parallel string advisory: ${parallelStrings} parallel strings exceeds the IEEE 485 recommended maximum of 4 strings; verify circulating currents, balanced cabling, and per-string overcurrent protection.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_PARALLEL] });
  }

  if (i.ambient_temp_f > 85) {
    const msg = `Elevated ambient temperature (${i.ambient_temp_f} F > 85 F): high operating temperature accelerates grid corrosion and shortens battery service life; IEEE 485 §6.3.1 advises against taking capacity credit below Kt = 1.0 without thermal-life review.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_TEMP] });
  }

  if (chargerAmpsMin > 400) {
    const msg = `Charger demand (${round(chargerAmpsMin, 2)} A) exceeds standard 400 A commercial single-unit step; evaluate dual redundant chargers or a longer recharge window.`;
    warnings.push(msg);
    issues.push({ severity: "warning", message: msg, cite: [CITE_CHARGER] });
  }

  if (profile.emitsHydrogen) {
    issues.push({
      severity: "info",
      message: `NEC 480.10(A) / IEEE 1635 / IFC 1207 ventilation advisory: provide at least ${round(qVentCfm, 2)} cfm continuous or interlocked hydrogen dilution exhaust (${ventilationBasis}).`,
      cite: [CITE_VENT],
    });
  } else {
    issues.push({
      severity: "info",
      message: `NEC 480 / IFC 1207 / NFPA 855 advisory: ${ventilationBasis}.`,
      cite: [CITE_VENT],
    });
  }

  const status: BatteryUpsStatus = failedChecks.length === 0 ? "PASS" : "FAIL";

  const detail: BatteryUpsIeee485Result = {
    status,
    failedChecks,
    warnings,
    mark: i.mark ?? null,
    mode: i.mode,
    chemistry: i.chemistry,
    chemistryLabel: profile.label,
    governingStandard: profile.standard,
    nominalV,
    minSystemV,
    maxSystemV,
    eodVPerCell,
    floatVPerCell,
    nCellsMin,
    nCellsMax,
    nCellsSelected,
    windowConflict,
    floatBusV,
    eodBusV,
    upsLoadKw,
    upsLoadKva,
    upsLoadPf,
    inverterEfficiency,
    peukertK,
    totalDurationMin,
    iDcA,
    ahRaw,
    governingSection,
    sections,
    ahUncorrected,
    ambientTempF: i.ambient_temp_f,
    ktFactor,
    designMargin,
    agingFactor,
    combinedDeratingFactor,
    ahRequired,
    parallelStrings,
    parallelStringsWarning,
    ahPerStringRequired,
    recommendedAhPerString,
    providedAhPerString,
    providedAhTotal,
    capacityUtilization,
    capacityOk,
    rechargeHours,
    rechargeEfficiencyFactor,
    continuousDcLoadA,
    chargerAmpsMin,
    chargerStandardA,
    heatRejectionWatts,
    heatRejectionBtuh,
    emitsHydrogen: profile.emitsHydrogen,
    qVentCfm,
    ventilationBasis,
  };

  const values: CalcValue[] = [
    { key: "nominal_v", label: "Nominal DC bus voltage", value: round(nominalV, 2), unit: "V", cite: [CITE_CELLS] },
    { key: "min_system_v", label: "Minimum DC system voltage", value: round(minSystemV, 2), unit: "V", cite: [CITE_CELLS] },
    { key: "max_system_v", label: "Maximum DC system voltage", value: round(maxSystemV, 2), unit: "V", cite: [CITE_CELLS] },
    { key: "n_cells_min", label: "Minimum cells (EOD limit)", value: nCellsMin, unit: "ea", cite: [CITE_CELLS] },
    { key: "n_cells_max", label: "Maximum cells (float limit)", value: nCellsMax, unit: "ea", cite: [CITE_CELLS] },
    { key: "n_cells_selected", label: "Selected series cell count", value: nCellsSelected, unit: "ea", cite: [CITE_CELLS] },
    { key: "window_conflict", label: "Voltage window conflict", value: windowConflict ? "YES" : "NO", unit: null, cite: [CITE_CELLS] },
    { key: "i_dc_a", label: "Governing DC discharge current", value: round(iDcA, 2), unit: "A", cite: [CITE_DUTY] },
    { key: "ah_raw", label: "Raw ampere-hours discharged (Ah)", value: round(ahRaw, 2), unit: null, cite: [CITE_DUTY] },
    { key: "governing_section", label: "Governing IEEE 485 section", value: governingSection, unit: null, cite: [CITE_DUTY] },
    { key: "peukert_k", label: "Peukert exponent k", value: peukertK, unit: null, cite: [CITE_DUTY] },
    { key: "ah_uncorrected", label: "Uncorrected C8 rate-adjusted capacity (Ah)", value: round(ahUncorrected, 2), unit: null, cite: [CITE_DUTY] },
    { key: "kt_factor", label: "Temperature correction factor Kt", value: round(ktFactor, 4), unit: "ratio", cite: [CITE_TEMP] },
    { key: "design_margin", label: "Design margin multiplier", value: round(designMargin, 3), unit: "ratio", cite: [CITE_DERATE] },
    { key: "aging_factor", label: "Aging factor", value: round(agingFactor, 3), unit: "ratio", cite: [CITE_DERATE] },
    { key: "ah_required", label: "Total required C8 capacity (Ah)", value: round(ahRequired, 2), unit: null, cite: [CITE_DERATE] },
    { key: "ah_per_string_required", label: "Required capacity per string (Ah)", value: round(ahPerStringRequired, 2), unit: null, cite: [CITE_DERATE, CITE_PARALLEL] },
    { key: "recommended_ah_per_string", label: "Recommended commercial rating per string (Ah)", value: recommendedAhPerString, unit: null, cite: [CITE_DERATE] },
    { key: "capacity_utilization", label: "Provided capacity utilization", value: capacityUtilization !== null ? round(capacityUtilization, 3) : null, unit: "ratio", cite: [CITE_DERATE] },
    { key: "charger_amps_min", label: "Minimum charger output (IEEE 946)", value: round(chargerAmpsMin, 2), unit: "A", cite: [CITE_CHARGER] },
    { key: "charger_standard_a", label: "Recommended standard charger", value: chargerStandardA, unit: "A", cite: [CITE_CHARGER] },
    { key: "heat_rejection_btuh", label: "Room heat rejection during recharge", value: round(heatRejectionBtuh, 1), unit: "Btu/h", cite: [CITE_CHARGER] },
    { key: "q_vent_cfm", label: "Hydrogen dilution exhaust (IEEE 1635)", value: round(qVentCfm, 2), unit: "cfm", cite: [CITE_VENT] },
    { key: "status", label: "Battery bank & UPS sizing status", value: status, unit: null, cite: [CITE_CELLS, CITE_DERATE] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Cell count window",
      detail: `${profile.label} (${nominalV} V nominal, window ${round(minSystemV, 2)}–${round(maxSystemV, 2)} V): n_min = ceil(${round(minSystemV, 2)} / ${eodVPerCell}) = ${nCellsMin}, n_max = floor(${round(maxSystemV, 2)} / ${floatVPerCell}) = ${nCellsMax} -> ${windowConflict ? "WINDOW CONFLICT" : `${nCellsSelected} cells (${round(eodBusV, 1)} V EOD, ${round(floatBusV, 1)} V float)`}`,
      cite: [CITE_CELLS],
    },
    {
      label: "Duty cycle & Peukert C8 capacity",
      detail: `${periods.length} period(s), total ${round(totalDurationMin, 1)} min, peak ${round(iDcA, 2)} A, raw ${round(ahRaw, 2)} Ah. Peukert k = ${peukertK} (C8): governing section S${governingSection} -> ${round(ahUncorrected, 2)} Ah uncorrected.`,
      cite: [CITE_DUTY],
    },
    {
      label: "IEEE 485 derating & string sizing",
      detail: `${round(ahUncorrected, 2)} Ah x Kt(${i.ambient_temp_f} F)=${round(ktFactor, 4)} x Md=${designMargin} x Fa=${agingFactor} = ${round(ahRequired, 2)} Ah total (${round(ahPerStringRequired, 2)} Ah/string across ${parallelStrings} string(s)) -> recommend ${recommendedAhPerString} Ah/string${providedAhPerString !== null ? `; provided ${providedAhPerString} Ah/string (utilization ${round(capacityUtilization ?? 0, 3)}) -> ${capacityOk ? "PASS" : "FAIL"}` : ""}.`,
      cite: [CITE_TEMP, CITE_DERATE, CITE_PARALLEL],
    },
    {
      label: "Charger sizing & recharge heat",
      detail: `IEEE 946: ${round(continuousDcLoadA, 2)} A + (${round(ahRaw, 2)} Ah x ${rechargeEfficiencyFactor}) / ${rechargeHours} h = ${round(chargerAmpsMin, 2)} A -> ${chargerStandardA} A standard charger; recharge room heat rejection ${round(heatRejectionBtuh, 1)} BTU/h (${round(heatRejectionWatts, 1)} W).`,
      cite: [CITE_CHARGER],
    },
    {
      label: "Ventilation advisory",
      detail: profile.emitsHydrogen
        ? `Hydrogen off-gassing check (NEC 480.10 / IEEE 1635 / IFC 1207): minimum ${round(qVentCfm, 2)} cfm dilution exhaust for ${nCellsSelected} cells x ${parallelStrings} string(s).`
        : `Sealed LiFePO4: 0 cfm normal H2 off-gassing; verify UL 9540A / IFC 1207 thermal-runaway mitigation separately.`,
      cite: [CITE_VENT],
    },
  ];

  return { values, steps, issues, detail };
}

export const batteryUpsIeee485Calc = defineCalc({
  id: BATTERY_UPS_IEEE485_CALC_ID,
  version: BATTERY_UPS_IEEE485_CALC_VERSION,
  domain: "electrical",
  title: "Stationary battery bank & commercial UPS sizing (IEEE Std 485-2020 / IEEE 1115 / IEEE 946)",
  summary:
    "Sizes stationary DC battery banks (VLA flooded, VRLA AGM, Ni-Cd) and commercial AC UPS battery systems (including LiFePO4): DC voltage-window cell bounds, Peukert C8 rate-adjusted multi-section duty-cycle capacity (IEEE 485 §6.2), temperature correction Kt (32–120 F), design margin and aging derating (§6.3), parallel-string advisory (>4 strings), IEEE 946 charger sizing with recharge heat rejection, and NEC 480 / IEEE 1635 hydrogen ventilation advisory.",
  codeFamily: null,
  needsModel: false,
  input: batteryUpsIeee485InputSchema,
  example: {
    mark: "BATT-SUB-125",
    mode: "dc_stationary",
    chemistry: "vla_flooded",
    nominal_v: 125,
    min_system_v: 105,
    max_system_v: 140,
    periods: [
      { duration_min: 1, load_a: 120 },
      { duration_min: 59, load_a: 30 },
      { duration_min: 120, load_a: 15 },
    ],
    ambient_temp_f: 65,
    design_margin: 1.1,
    aging_factor: 1.25,
    recharge_hours: 8,
    continuous_dc_load_a: 15,
    parallel_strings: 1,
    provided_ah_per_string: 125,
  },
  references: BATTERY_UPS_IEEE485_REFERENCES,
  run: (input) => runBatteryUpsIeee485(input),
});
