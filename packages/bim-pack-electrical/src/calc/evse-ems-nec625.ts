// SPDX-License-Identifier: Apache-2.0
import {
  CONDUCTOR_SIZES,
  CONDUIT_TABLE9_RACEWAY,
  SQRT3,
  defineCalc,
  necEdition,
  q,
  round,
  sizeIndex,
  sizeLabel,
  type CalcIssue,
  type CalcOutput,
  type CalcStep,
  type CalcValue,
  type Citation,
  type ConductorSize,
} from "@permitzip/bim-calc";
import { rotatingLineLoads } from "./line-currents";
import { z } from "zod";
import { EVSE_EMS_NEC625_CALC_ID, EVSE_EMS_NEC625_CALC_VERSION } from "./evse-ems-nec625-id";
import { EVSE_EMS_NEC625_REFERENCES } from "./evse-ems-nec625-references";
import {
  conductorAmpacity,
  effectiveImpedance,
  equipmentGround,
  meetsVoltageDropTarget,
  nextStandardRating,
  protection,
  voltageDrop,
} from "./nec";

/**
 * `electrical.evse_ems_nec625`: NFPA 70 (NEC 2023) Article 625 (Electric
 * Vehicle Power Transfer System), Article 750 (Energy Management Systems —
 * EMS), §220.57 (EVSE Load), §210.19 / §215.2 (125% Continuous Duty),
 * §240.6(A) (Standard OCPD), Table 310.16 (75 °C Cu Ampacity), Table 250.122
 * (EGC), and Chapter 9 Table 9 (Voltage Drop) EVSE feeder, branch, and
 * service headroom calculator.
 */

export { EVSE_EMS_NEC625_CALC_ID, EVSE_EMS_NEC625_CALC_VERSION } from "./evse-ems-nec625-id";

export const EVSE_EMS_VOLTAGES = [208, 240, 480] as const;
export type EvseServiceVoltage = (typeof EVSE_EMS_VOLTAGES)[number];

export const EVSE_PHASES = [1, 3] as const;
export type EvsePhase = (typeof EVSE_PHASES)[number];

export const EVSE_LEVELS = ["level_2_ac", "dc_fast"] as const;
export type EvseChargerLevel = (typeof EVSE_LEVELS)[number];

export const EVSE_EMS_MODES = ["none", "static_setpoint", "dynamic_load_management"] as const;
export type EvseEmsMode = (typeof EVSE_EMS_MODES)[number];

export const EVSE_CONDUIT_TYPES = ["emt", "pvc40", "pvc80"] as const;
export type EvseConduitType = (typeof EVSE_CONDUIT_TYPES)[number];

export type EvseComplianceStatus = "PASS" | "FAIL";

export const EVSE_EMS_INPUTS_NOTE =
  "Verify EVSE nameplate input currents, UL 916 / UL 3141 EMS listing, utility 12-month peak demand data (NEC 220.87), ambient/conduit derating, and local AHJ amendments before relying on this calculation. Four hand-worked synthetic reference cases are attached.";

export const EVSE_EMS_SCOPE_NOTE =
  "NEC 2023 Article 625 and Article 750 branch circuit, feeder, service headroom, Chapter 9 Table 9 voltage drop, and dwell-time charging analysis for Level 2 AC and DC Fast Charging groups (75 C copper conductors, 30 C ambient, <= 3 CCCs per raceway). Outside this check: bidirectional V2G/V2B interconnection (NEC 625.48 / Art. 705), hazardous locations (NEC 511), ventilation for non-listed batteries (NEC 625.52), short-circuit / arc-flash studies, and utility transformer upgrades.";

const SAE_J1772_MIN_AMPS = 6.0;
const NEC_220_57_MIN_VA = 7200;
const MAX_FEEDER_VD_PCT = 3.0;
const MAX_TOTAL_VD_PCT = 5.0;
const PREFERRED_MAX_PARALLEL_SIZE: ConductorSize = "600";
const MIN_PARALLEL_SIZE: ConductorSize = "1/0";

const NEC_2023 = necEdition("2023");

function nec2023Cite(clause: string, detail?: string): Citation {
  return {
    source: "code",
    code: "NEC",
    edition: "2023",
    clause,
    ...(detail ? { detail } : {}),
    text: `NEC 2023 ${clause}${detail ? `, ${detail}` : ""}`,
  };
}

function methodCite(code: string, clause: string, detail?: string): Citation {
  return {
    source: "method",
    code,
    edition: null,
    clause,
    ...(detail ? { detail } : {}),
    text: `${code} ${clause}${detail ? `, ${detail}` : ""}`,
  };
}

const CITE_625_40 = nec2023Cite("625.40", "Individual branch circuit per EVSE outlet");
const CITE_625_41 = nec2023Cite("625.41", "EVSE load considered continuous (125% branch & feeder sizing)");
const CITE_625_42 = nec2023Cite("625.42(A)", "EMS-controlled EVSE feeder load permitted at maximum EMS setpoint");
const CITE_625_43 = nec2023Cite("625.43", "Disconnecting means required when rated > 60 A or > 150 V to ground");
const CITE_750_30 = nec2023Cite("750.30(C)", "Energy Management System load control and setpoint verification");
const CITE_220_57 = nec2023Cite("220.57", "EVSE feeder/service load: larger of 7,200 VA or nameplate rating");
const CITE_220_87 = nec2023Cite("220.87", "Existing service peak demand and available headroom basis");
const CITE_240_6A = nec2023Cite("240.6(A)", "Standard ampere ratings for fuses and inverse time circuit breakers");
const CITE_310_16 = nec2023Cite("Table 310.16", "75 C copper conductor allowable ampacity");
const CITE_310_10G = nec2023Cite("310.10(G)", "Conductors in parallel (1/0 AWG and larger)");
const CITE_250_122 = nec2023Cite("Table 250.122", "Minimum copper equipment grounding conductor");
const CITE_CH9_T9 = nec2023Cite("Chapter 9, Table 9", "Effective AC impedance and voltage drop (<= 3% feeder, <= 5% total)");
const CITE_J1772 = methodCite("SAE J1772", "Control Pilot Minimum", "6 A minimum active EVSE charging current floor");
const CITE_DWELL = methodCite("EV Charging Physics", "Dwell-Time Energy & Range", "kWh = kW x dwell hours; range added = kW x mi/kWh");

export const evseEmsNec625InputSchema = z
  .object({
    mark: z.string().trim().min(1).max(60).optional().describe("Equipment / charger group mark (e.g., EV-L2, EV-DC)."),
    service_voltage_v: z.union([z.literal(208), z.literal(240), z.literal(480)]).describe("Nominal system line-to-line voltage (208, 240, or 480 V)."),
    phase: z.union([z.literal(1), z.literal(3)]).describe("Feeder electrical phase (1 for single-phase, 3 for three-phase)."),
    level: z.enum(EVSE_LEVELS).describe("Charger class: level_2_ac (SAE J1772 AC) or dc_fast (commercial DCFC)."),
    charger_count: z.number().int().min(1).max(500).describe("Total number of EVSE charging ports in the group."),
    charger_output_amps: z.number().positive().max(2000).optional().describe("Rated continuous current per charger (A). Required for level_2_ac unless charger_power_kw is provided."),
    charger_power_kw: z.number().positive().max(1000).optional().describe("Rated output power per charger (kW). Primary rating for dc_fast; optional alternative to charger_output_amps for level_2_ac."),
    efficiency_pct: z.number().min(50).max(100).default(94).describe("DCFC rectifier conversion efficiency (%, default 94)."),
    power_factor: z.number().min(0.7).max(1.0).default(0.98).describe("Charger input power factor (default 0.98)."),
    power_sharing_ratio: z.number().min(1).max(16).default(1).describe("Local power-sharing ratio (e.g., 1 for 1:1 dedicated, 2 for 2:1 dual-port, 4 for 4:1 shared group)."),
    ems_mode: z.enum(EVSE_EMS_MODES).default("none").describe("NEC 625.42 / 750.30 load management mode: none, static_setpoint, or dynamic_load_management."),
    ems_setpoint_amps: z.number().positive().max(6000).optional().describe("EMS feeder continuous current setpoint (A). Required for static_setpoint; optional cap for dynamic_load_management."),
    min_guaranteed_amps: z.number().min(6).max(200).default(12).describe("Minimum guaranteed charging current per active vehicle at peak occupancy (A, default 12 A; SAE J1772 floor is 6 A)."),
    existing_service_amps: z.number().positive().max(10000).optional().describe("Existing building service or distribution panel rating (A) for NEC 220.87 / 750.30 headroom check."),
    existing_peak_demand_amps: z.number().min(0).max(10000).optional().describe("Measured 12-month maximum demand on the most heavily loaded line in amps, before the NEC 220.87 factor."),
    service_reserve_pct: z.number().min(0).max(50).default(10).describe("Reserved service headroom margin (%, default 10%)."),
    feeder_length_ft: z.number().positive().max(5000).default(100).describe("One-way feeder length from distribution panel to EVSE subpanel/hub (ft, default 100 ft)."),
    branch_length_ft: z.number().positive().max(1000).default(50).describe("One-way branch circuit length from EVSE panel to farthest charger (ft, default 50 ft)."),
    conduit: z.enum(EVSE_CONDUIT_TYPES).default("emt").describe("Raceway material for Chapter 9 Table 9 impedance: emt (steel), pvc40, or pvc80."),
    dwell_hours: z.number().positive().max(24).default(8).describe("Expected vehicle dwell duration (hours, default 8 hr)."),
    ev_efficiency_mi_per_kwh: z.number().positive().max(10).default(3.2).describe("Passenger EV consumption factor (mi/kWh, default 3.2)."),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.charger_output_amps === undefined && v.charger_power_kw === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["charger_output_amps"],
        message: "Provide either charger_output_amps or charger_power_kw.",
      });
    }
    if (v.level === "level_2_ac" && v.service_voltage_v === 480) {
      ctx.addIssue({
        code: "custom",
        path: ["service_voltage_v"],
        message: "Level 2 AC EVSEs operate at 208 V or 240 V (use dc_fast for 480 V service).",
      });
    }
    if (v.service_voltage_v === 240 && v.phase === 3) {
      ctx.addIssue({
        code: "custom",
        path: ["phase"],
        message: "240 V EVSE service is single-phase (phase: 1); use 208 V or 480 V for three-phase systems.",
      });
    }
    if (v.ems_mode === "static_setpoint" && v.ems_setpoint_amps === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["ems_setpoint_amps"],
        message: "ems_setpoint_amps is required when ems_mode is static_setpoint.",
      });
    }
    if (v.ems_mode === "dynamic_load_management" && (v.existing_service_amps === undefined || v.existing_peak_demand_amps === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["existing_service_amps"],
        message: "existing_service_amps and existing_peak_demand_amps are required for dynamic_load_management.",
      });
    }
    if (v.existing_service_amps !== undefined && v.existing_peak_demand_amps === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["existing_peak_demand_amps"],
        message: "Provide existing_peak_demand_amps for the existing service. An unknown load is not zero.",
      });
    }
    if (v.existing_peak_demand_amps !== undefined && v.existing_service_amps === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["existing_service_amps"],
        message: "Provide existing_service_amps whenever existing_peak_demand_amps is specified.",
      });
    }
  });

export type EvseEmsNec625Input = z.input<typeof evseEmsNec625InputSchema>;
export type EvseEmsNec625ResolvedInput = z.infer<typeof evseEmsNec625InputSchema>;

export interface EvseConductorSelection {
  readonly sets: number;
  readonly size: ConductorSize;
  readonly label: string;
  readonly ampacityPerSetA: number;
  readonly totalAmpacityA: number;
  readonly egcSize: ConductorSize;
  readonly egcLabel: string;
  readonly ampacityOk: boolean;
}

export interface EvseEmsNec625Result {
  readonly status: EvseComplianceStatus;
  readonly overallPass: boolean;
  readonly failedChecks: readonly string[];
  readonly mark: string | null;
  readonly serviceVoltageV: EvseServiceVoltage;
  readonly voltageToGroundV: number;
  readonly phase: EvsePhase;
  readonly level: EvseChargerLevel;
  readonly emsMode: EvseEmsMode;
  readonly conduit: EvseConduitType;
  readonly chargerCount: number;
  readonly powerSharingRatio: number;
  readonly branchCircuitCount: number;
  readonly efficiencyPct: number;
  readonly powerFactor: number;
  readonly chargerInputAmps: number;
  readonly chargerNameplateKva: number;
  readonly chargerNecDemandVa: number;
  readonly branchMinAmpacityA: number;
  readonly branchOcpdA: number;
  readonly branchConductor: EvseConductorSelection;
  readonly branchVoltageDropV: number;
  readonly branchVoltageDropPct: number;
  readonly unmanagedFeederKva: number;
  readonly unmanagedFeederAmps: number;
  readonly unmanagedMinAmpacityA: number;
  readonly unmanagedOcpdA: number;
  readonly managedFeederKva: number;
  readonly managedFeederAmps: number;
  readonly managedMinAmpacityA: number;
  readonly managedOcpdA: number;
  readonly feederCapacitySavingsPct: number;
  readonly feederOcpdSavingsPct: number;
  readonly feederConductor: EvseConductorSelection;
  readonly feederVoltageDropV: number;
  readonly feederVoltageDropPct: number;
  readonly totalVoltageDropPct: number;
  readonly existingServiceAmps: number | null;
  readonly existingPeakDemandAmps: number | null;
  readonly serviceReservePct: number;
  readonly usableServiceAmps: number | null;
  readonly availableEvseAmpacityA: number | null;
  readonly recommendedEmsSetpointA: number | null;
  readonly minGuaranteedAmps: number;
  readonly minAmpsPerCharger: number;
  readonly effectiveKwPerChargerAtPeak: number;
  readonly milesPerHourAdded: number;
  readonly kwhDeliveredInDwell: number;
  readonly dwellHours: number;
  readonly evEfficiencyMiPerKwh: number;
  readonly feederLengthFt: number;
  readonly branchLengthFt: number;
  readonly branchOcpdOk: boolean;
  readonly feederAmpacityOk: boolean;
  readonly serviceHeadroomOk: boolean | null;
  readonly j1772MinCurrentOk: boolean;
  readonly minGuaranteedCurrentOk: boolean;
  readonly voltageDropOk: boolean;
  readonly disconnectRequired: boolean;
  readonly emsRequired: boolean;
  readonly serviceUpgradeRequired: boolean;
}

function selectCopper75Conductor(requiredAmpacityA: number, ocpdA: number): EvseConductorSelection {
  const maxPreferredIdx = sizeIndex(PREFERRED_MAX_PARALLEL_SIZE);
  const minParallelIdx = sizeIndex(MIN_PARALLEL_SIZE);

  for (let sets = 1; sets <= 12; sets++) {
    for (const sz of CONDUCTOR_SIZES) {
      const idx = sizeIndex(sz);
      if (sets > 1 && idx < minParallelIdx) continue;
      if (idx > maxPreferredIdx) continue;
      const ampRes = conductorAmpacity(NEC_2023, {
        size: sz,
        material: "copper",
        insulationTempC: 75,
        terminalTempC: 75,
        ambientC: 30,
        currentCarrying: 3,
      });
      const perSet = ampRes.allowable;
      if (perSet === null) continue;
      const total = perSet * sets;
      if (total < requiredAmpacityA - 1e-9) continue;
      const prot = protection(NEC_2023, sz, "copper", total, ocpdA, false);
      if (!prot.ok) continue;
      const egc = equipmentGround(NEC_2023, ocpdA, "copper", sz, sz);
      const egcSize: ConductorSize = egc?.size ?? "10";
      return {
        sets,
        size: sz,
        label: sizeLabel(sz),
        ampacityPerSetA: perSet,
        totalAmpacityA: total,
        egcSize,
        egcLabel: sizeLabel(egcSize),
        ampacityOk: true,
      };
    }
  }

  // Fallback for extreme currents above 12 x 600 kcmil: flag ampacityOk false.
  const egc = equipmentGround(NEC_2023, Math.min(ocpdA, 6000), "copper", "600", "600");
  const egcSize: ConductorSize = egc?.size ?? "800";
  return {
    sets: 12,
    size: "600",
    label: sizeLabel("600"),
    ampacityPerSetA: 420,
    totalAmpacityA: 12 * 420,
    egcSize,
    egcLabel: sizeLabel(egcSize),
    ampacityOk: false,
  };
}

function computeVoltageDrop(
  conductor: EvseConductorSelection,
  conduit: EvseConduitType,
  amps: number,
  lengthFt: number,
  voltageV: number,
  phases: 1 | 3,
  powerFactor: number,
): { readonly volts: number; readonly pct: number } {
  const raceway = CONDUIT_TABLE9_RACEWAY[conduit];
  const imp = effectiveImpedance(NEC_2023, conductor.size, "copper", raceway, powerFactor);
  if (!imp) return { volts: 0, pct: 0 };
  const vd = voltageDrop(imp.ze, q(amps, "A"), q(lengthFt, "ft"), q(voltageV, "V"), phases, conductor.sets);
  return { volts: vd.volts, pct: vd.pct };
}

export function runEvseEmsNec625(rawInput: EvseEmsNec625Input): CalcOutput<EvseEmsNec625Result> {
  const i = evseEmsNec625InputSchema.parse(rawInput);

  const voltageToGroundV = i.service_voltage_v === 480 ? 277 : 120;
  // Level 2 AC EVSEs are single-phase (L-L 208 V or 240 V); DCFC uses the feeder phase configuration.
  const branchPhases: 1 | 3 = i.level === "level_2_ac" ? 1 : i.phase;
  const branchPhaseFactor = branchPhases === 3 ? SQRT3 : 1;

  // 1. Individual EVSE electrical rating
  let chargerInputAmps: number;
  let chargerNameplateVa: number;
  if (i.charger_output_amps !== undefined) {
    chargerInputAmps = i.charger_output_amps;
    chargerNameplateVa = branchPhaseFactor * i.service_voltage_v * chargerInputAmps;
  } else {
    const kw = i.charger_power_kw as number;
    const acInputKw = i.level === "dc_fast" ? kw / (i.efficiency_pct / 100) : kw;
    chargerNameplateVa = (acInputKw / i.power_factor) * 1000;
    chargerInputAmps = chargerNameplateVa / (branchPhaseFactor * i.service_voltage_v);
  }
  const chargerNameplateKva = chargerNameplateVa / 1000;
  const chargerNecDemandVa = i.level === "level_2_ac" ? Math.max(NEC_220_57_MIN_VA, chargerNameplateVa) : chargerNameplateVa;

  // 2. Branch circuit sizing (NEC 625.40, 625.41, 210.19, 240.6(A), Table 310.16)
  const branchCircuitCount = Math.ceil(i.charger_count / i.power_sharing_ratio);
  const branchMinAmpacityA = 1.25 * chargerInputAmps;
  const branchOcpdRaw = nextStandardRating(NEC_2023, branchMinAmpacityA);
  const branchOcpdA = branchOcpdRaw ?? 6000;
  const branchConductor = selectCopper75Conductor(branchMinAmpacityA, branchOcpdA);
  const branchOcpdOk = branchOcpdRaw !== null && branchConductor.ampacityOk;
  const disconnectRequired = branchOcpdA > 60 || chargerInputAmps > 60 || voltageToGroundV > 150;

  const branchVd = computeVoltageDrop(
    branchConductor,
    i.conduit,
    chargerInputAmps,
    i.branch_length_ft,
    i.service_voltage_v,
    branchPhases,
    i.power_factor,
  );

  // 3. Unmanaged feeder load (NEC 220.57 + 625.41 125% continuous duty)
  const unmanagedTotalVa = branchCircuitCount * chargerNecDemandVa;
  const unmanagedFeederKva = unmanagedTotalVa / 1000;
  const pairs = i.phase === 3 && branchPhases === 1 ? rotatingLineLoads(branchCircuitCount) : null;
  const lineFactor = pairs?.peakFactor ?? branchCircuitCount;
  const unmanagedFeederAmps = lineFactor * chargerNecDemandVa / (branchPhaseFactor * i.service_voltage_v);
  const unmanagedMinAmpacityA = 1.25 * unmanagedFeederAmps;
  const unmanagedOcpdA = nextStandardRating(NEC_2023, unmanagedMinAmpacityA) ?? 6000;

  // 4. Existing service headroom analysis (NEC 220.87 / 750.30)
  const existingServiceAmps = i.existing_service_amps ?? null;
  const existingPeakDemandAmps = i.existing_peak_demand_amps ?? null;
  const usableServiceAmps = existingServiceAmps !== null ? existingServiceAmps * (1 - i.service_reserve_pct / 100) : null;
  const availableEvseAmpacityA =
    usableServiceAmps !== null && existingPeakDemandAmps !== null ? usableServiceAmps - 1.25 * existingPeakDemandAmps : null;
  const recommendedEmsSetpointA =
    availableEvseAmpacityA !== null ? Math.max(0, Math.min(unmanagedFeederAmps, availableEvseAmpacityA / 1.25)) : null;

  // 5. EMS managed feeder load (NEC 625.42(A) / 750.30(C))
  let managedFeederAmps: number;
  if (i.ems_mode === "none") {
    managedFeederAmps = unmanagedFeederAmps;
  } else if (i.ems_mode === "static_setpoint") {
    managedFeederAmps = i.ems_setpoint_amps as number;
  } else {
    // dynamic_load_management
    const autoSetpoint = Math.max(0, (availableEvseAmpacityA ?? 0) / 1.25);
    const requested = i.ems_setpoint_amps !== undefined ? Math.min(i.ems_setpoint_amps, unmanagedFeederAmps) : autoSetpoint;
    managedFeederAmps = Math.min(requested, unmanagedFeederAmps);
  }

  // Equal allocation per circuit. Convert the limiting line current back to
  // total VA without treating an incomplete set of phase pairs as balanced.
  const managedFeederVa = (managedFeederAmps / lineFactor) * branchCircuitCount * branchPhaseFactor * i.service_voltage_v;
  const managedFeederKva = managedFeederVa / 1000;
  const managedMinAmpacityA = 1.25 * managedFeederAmps;
  const managedOcpdRaw = managedMinAmpacityA > 0 ? nextStandardRating(NEC_2023, managedMinAmpacityA) : null;
  const managedOcpdA = managedOcpdRaw ?? (managedMinAmpacityA <= 0 ? 15 : 6000);

  const feederConductor = selectCopper75Conductor(Math.max(managedMinAmpacityA, 1), managedOcpdA);
  const feederAmpacityOk = managedMinAmpacityA > 0 && managedOcpdRaw !== null && feederConductor.ampacityOk;

  const feederCapacitySavingsPct =
    unmanagedFeederAmps > 0 ? Math.max(0, ((unmanagedFeederAmps - managedFeederAmps) / unmanagedFeederAmps) * 100) : 0;
  const feederOcpdSavingsPct =
    unmanagedOcpdA > 0 ? Math.max(0, ((unmanagedOcpdA - managedOcpdA) / unmanagedOcpdA) * 100) : 0;

  // 6. Feeder and combined voltage drop (NEC Chapter 9 Table 9)
  const feederVd = computeVoltageDrop(
    feederConductor,
    i.conduit,
    managedFeederAmps,
    i.feeder_length_ft,
    i.service_voltage_v,
    i.phase,
    i.power_factor,
  );
  const totalVoltageDropPct = feederVd.pct + branchVd.pct;
  const voltageDropOk =
    meetsVoltageDropTarget(feederVd.pct, MAX_FEEDER_VD_PCT) &&
    meetsVoltageDropTarget(totalVoltageDropPct, MAX_TOTAL_VD_PCT);

  // 7. Per-charger current at 100% simultaneous occupancy & dwell-time charging metrics
  const localSharedCapAmps = chargerInputAmps / i.power_sharing_ratio;
  const emsPerChargerAmps =
    i.ems_mode === "none"
      ? localSharedCapAmps
      : managedFeederAmps / lineFactor / i.power_sharing_ratio;
  const minAmpsPerCharger = Math.max(0, Math.min(localSharedCapAmps, emsPerChargerAmps));

  const acKwPerChargerPeak = (branchPhaseFactor * i.service_voltage_v * minAmpsPerCharger * i.power_factor) / 1000;
  const effectiveKwPerChargerAtPeak =
    i.level === "dc_fast" ? acKwPerChargerPeak * (i.efficiency_pct / 100) : acKwPerChargerPeak;
  const milesPerHourAdded = effectiveKwPerChargerAtPeak * i.ev_efficiency_mi_per_kwh;
  const kwhDeliveredInDwell = effectiveKwPerChargerAtPeak * i.dwell_hours;

  // 8. Compliance flags
  const serviceHeadroomOk =
    availableEvseAmpacityA === null
      ? null
      : availableEvseAmpacityA > 0 && managedMinAmpacityA <= availableEvseAmpacityA + 1e-6;
  const emsRequired =
    availableEvseAmpacityA !== null && unmanagedMinAmpacityA > availableEvseAmpacityA + 1e-6;
  const j1772MinCurrentOk = minAmpsPerCharger >= SAE_J1772_MIN_AMPS - 1e-6;
  const minGuaranteedCurrentOk = minAmpsPerCharger >= i.min_guaranteed_amps - 1e-6;
  const serviceUpgradeRequired =
    availableEvseAmpacityA !== null &&
    (!serviceHeadroomOk || (i.ems_mode !== "none" && (!j1772MinCurrentOk || !minGuaranteedCurrentOk)));

  const failedChecks: string[] = [];
  if (!branchOcpdOk) failedChecks.push("branch_ocpd");
  if (!feederAmpacityOk) failedChecks.push("feeder_ampacity");
  if (serviceHeadroomOk === false) failedChecks.push("service_headroom");
  if (!j1772MinCurrentOk) failedChecks.push("sae_min_current");
  if (!minGuaranteedCurrentOk) failedChecks.push("min_guaranteed_current");
  if (!voltageDropOk) failedChecks.push("voltage_drop");

  const overallPass = failedChecks.length === 0;
  const status: EvseComplianceStatus = overallPass ? "PASS" : "FAIL";

  const detail: EvseEmsNec625Result = {
    status,
    overallPass,
    failedChecks,
    mark: i.mark ?? null,
    serviceVoltageV: i.service_voltage_v,
    voltageToGroundV,
    phase: i.phase,
    level: i.level,
    emsMode: i.ems_mode,
    conduit: i.conduit,
    chargerCount: i.charger_count,
    powerSharingRatio: i.power_sharing_ratio,
    branchCircuitCount,
    efficiencyPct: i.efficiency_pct,
    powerFactor: i.power_factor,
    chargerInputAmps: round(chargerInputAmps, 2),
    chargerNameplateKva: round(chargerNameplateKva, 2),
    chargerNecDemandVa: round(chargerNecDemandVa, 1),
    branchMinAmpacityA: round(branchMinAmpacityA, 2),
    branchOcpdA,
    branchConductor,
    branchVoltageDropV: round(branchVd.volts, 2),
    branchVoltageDropPct: round(branchVd.pct, 2),
    unmanagedFeederKva: round(unmanagedFeederKva, 2),
    unmanagedFeederAmps: round(unmanagedFeederAmps, 2),
    unmanagedMinAmpacityA: round(unmanagedMinAmpacityA, 2),
    unmanagedOcpdA,
    managedFeederKva: round(managedFeederKva, 2),
    managedFeederAmps: round(managedFeederAmps, 2),
    managedMinAmpacityA: round(managedMinAmpacityA, 2),
    managedOcpdA,
    feederCapacitySavingsPct: round(feederCapacitySavingsPct, 1),
    feederOcpdSavingsPct: round(feederOcpdSavingsPct, 1),
    feederConductor,
    feederVoltageDropV: round(feederVd.volts, 2),
    feederVoltageDropPct: round(feederVd.pct, 2),
    totalVoltageDropPct: round(totalVoltageDropPct, 2),
    existingServiceAmps,
    existingPeakDemandAmps,
    serviceReservePct: i.service_reserve_pct,
    usableServiceAmps: usableServiceAmps !== null ? round(usableServiceAmps, 2) : null,
    availableEvseAmpacityA: availableEvseAmpacityA !== null ? round(availableEvseAmpacityA, 2) : null,
    recommendedEmsSetpointA: recommendedEmsSetpointA !== null ? round(recommendedEmsSetpointA, 2) : null,
    minGuaranteedAmps: i.min_guaranteed_amps,
    minAmpsPerCharger: round(minAmpsPerCharger, 2),
    effectiveKwPerChargerAtPeak: round(effectiveKwPerChargerAtPeak, 2),
    milesPerHourAdded: round(milesPerHourAdded, 1),
    kwhDeliveredInDwell: round(kwhDeliveredInDwell, 1),
    dwellHours: i.dwell_hours,
    evEfficiencyMiPerKwh: i.ev_efficiency_mi_per_kwh,
    feederLengthFt: i.feeder_length_ft,
    branchLengthFt: i.branch_length_ft,
    branchOcpdOk,
    feederAmpacityOk,
    serviceHeadroomOk,
    j1772MinCurrentOk,
    minGuaranteedCurrentOk,
    voltageDropOk,
    disconnectRequired,
    emsRequired,
    serviceUpgradeRequired,
  };

  // All CalcValue keys are strictly alphabetical snake_case (no digits).
  const values: CalcValue[] = [
    { key: "charger_input_amps", label: "Charger rated input current", value: detail.chargerInputAmps, unit: "A", cite: [CITE_625_41] },
    { key: "charger_nameplate_kva", label: "Charger nameplate apparent power", value: detail.chargerNameplateKva, unit: "kVA", cite: [CITE_220_57] },
    { key: "branch_circuit_count", label: "EVSE branch circuits", value: detail.branchCircuitCount, unit: "ea", cite: [CITE_625_40] },
    { key: "branch_min_ampacity_a", label: "Branch minimum ampacity (125%)", value: detail.branchMinAmpacityA, unit: "A", cite: [CITE_625_41] },
    { key: "branch_ocpd_a", label: "Branch standard OCPD", value: detail.branchOcpdA, unit: "A", cite: [CITE_625_41, CITE_240_6A] },
    { key: "branch_conductor_size", label: "Branch 75 C Cu conductor", value: detail.branchConductor.label, unit: null, cite: [CITE_310_16] },
    { key: "branch_egc_size", label: "Branch Cu EGC", value: detail.branchConductor.egcLabel, unit: null, cite: [CITE_250_122] },
    { key: "unmanaged_feeder_kva", label: "Unmanaged feeder load (NEC 220.57)", value: detail.unmanagedFeederKva, unit: "kVA", cite: [CITE_220_57] },
    { key: "unmanaged_feeder_amps", label: "Unmanaged feeder current", value: detail.unmanagedFeederAmps, unit: "A", cite: [CITE_220_57] },
    { key: "unmanaged_min_ampacity_a", label: "Unmanaged feeder ampacity (125%)", value: detail.unmanagedMinAmpacityA, unit: "A", cite: [CITE_625_41] },
    { key: "unmanaged_ocpd_a", label: "Unmanaged feeder OCPD", value: detail.unmanagedOcpdA, unit: "A", cite: [CITE_240_6A] },
    { key: "managed_feeder_kva", label: "Managed EMS feeder load", value: detail.managedFeederKva, unit: "kVA", cite: [CITE_625_42, CITE_750_30] },
    { key: "managed_feeder_amps", label: "Managed EMS feeder current", value: detail.managedFeederAmps, unit: "A", cite: [CITE_625_42, CITE_750_30] },
    { key: "managed_min_ampacity_a", label: "Managed feeder ampacity (125%)", value: detail.managedMinAmpacityA, unit: "A", cite: [CITE_625_41, CITE_625_42] },
    { key: "managed_ocpd_a", label: "Managed feeder OCPD", value: detail.managedOcpdA, unit: "A", cite: [CITE_240_6A, CITE_625_42] },
    { key: "feeder_capacity_savings_pct", label: "Feeder demand reduction vs unmanaged", value: detail.feederCapacitySavingsPct, unit: "%", cite: [CITE_625_42, CITE_750_30] },
    { key: "feeder_parallel_sets", label: "Feeder parallel conductor sets", value: detail.feederConductor.sets, unit: "ea", cite: [CITE_310_10G, CITE_310_16] },
    { key: "feeder_conductor_size", label: "Feeder 75 C Cu conductor per set", value: detail.feederConductor.label, unit: null, cite: [CITE_310_16] },
    { key: "feeder_conductor_ampacity_a", label: "Feeder total 75 C Cu ampacity", value: detail.feederConductor.totalAmpacityA, unit: "A", cite: [CITE_310_16, CITE_310_10G] },
    { key: "feeder_egc_size", label: "Feeder Cu EGC per raceway", value: detail.feederConductor.egcLabel, unit: null, cite: [CITE_250_122] },
    { key: "feeder_vd_pct", label: "Feeder voltage drop", value: detail.feederVoltageDropPct, unit: "%", cite: [CITE_CH9_T9] },
    { key: "branch_vd_pct", label: "Branch voltage drop", value: detail.branchVoltageDropPct, unit: "%", cite: [CITE_CH9_T9] },
    { key: "total_vd_pct", label: "Combined feeder + branch voltage drop", value: detail.totalVoltageDropPct, unit: "%", cite: [CITE_CH9_T9] },
    { key: "min_amps_per_charger", label: "Minimum current per charger at peak", value: detail.minAmpsPerCharger, unit: "A", cite: [CITE_750_30, CITE_J1772] },
    { key: "effective_kw_per_charger_peak", label: "Effective power per charger at peak", value: detail.effectiveKwPerChargerAtPeak, unit: "kW", cite: [CITE_DWELL] },
    { key: "miles_per_hour_added", label: "Range added per hour at peak", value: detail.milesPerHourAdded, unit: "mph", cite: [CITE_DWELL] },
    { key: "kwh_delivered_in_dwell", label: "Energy delivered over dwell window", value: detail.kwhDeliveredInDwell, unit: "kWh", cite: [CITE_DWELL] },
    ...(detail.availableEvseAmpacityA !== null
      ? [
          { key: "available_evse_ampacity_a", label: "Available service headroom for EVSE", value: detail.availableEvseAmpacityA, unit: "A" as const, cite: [CITE_220_87, CITE_750_30] },
          { key: "recommended_ems_setpoint_a", label: "Recommended max EMS setpoint", value: detail.recommendedEmsSetpointA, unit: "A" as const, cite: [CITE_625_42, CITE_750_30] },
        ]
      : []),
    { key: "branch_ocpd_ok", label: "Branch OCPD & conductor check", value: detail.branchOcpdOk, unit: null, cite: [CITE_625_41, CITE_240_6A] },
    { key: "feeder_ampacity_ok", label: "Feeder ampacity & OCPD check", value: detail.feederAmpacityOk, unit: null, cite: [CITE_625_42, CITE_310_16] },
    { key: "service_headroom_ok", label: "Service headroom check", value: detail.serviceHeadroomOk ?? "not checked", unit: null, cite: [CITE_220_87, CITE_750_30] },
    { key: "sae_min_current_ok", label: "SAE J1772 6 A minimum current check", value: detail.j1772MinCurrentOk, unit: null, cite: [CITE_J1772] },
    { key: "min_guaranteed_current_ok", label: "Project minimum per-charger current check", value: detail.minGuaranteedCurrentOk, unit: null, cite: [CITE_750_30] },
    { key: "voltage_drop_ok", label: "Voltage drop check (<= 3% feeder, <= 5% total)", value: detail.voltageDropOk, unit: null, cite: [CITE_CH9_T9] },
    { key: "disconnect_required", label: "NEC 625.43 disconnecting means required", value: detail.disconnectRequired, unit: null, cite: [CITE_625_43] },
    { key: "ems_required", label: "EMS required to avoid service upgrade", value: detail.emsRequired, unit: null, cite: [CITE_625_42, CITE_750_30] },
    { key: "service_upgrade_required", label: "Service upgrade required under current mode", value: detail.serviceUpgradeRequired, unit: null, cite: [CITE_220_87, CITE_750_30] },
    { key: "overall_pass", label: "Overall NEC 625 / 750 compliance", value: detail.overallPass, unit: null, cite: [CITE_625_41, CITE_625_42, CITE_750_30] },
    { key: "status", label: "Compliance status", value: detail.status, unit: null, cite: [CITE_625_41, CITE_625_42, CITE_750_30] },
  ];

  const steps: CalcStep[] = [
    {
      label: "Branch circuit sizing (NEC 625.40 / 625.41)",
      detail: `${i.charger_count} x ${detail.chargerInputAmps} A (${detail.chargerNameplateKva} kVA each) across ${detail.branchCircuitCount} branch circuit(s) (${i.power_sharing_ratio}:1); 125% continuous = ${detail.branchMinAmpacityA} A -> ${detail.branchOcpdA} A OCPD, ${detail.branchConductor.sets} set(s) ${detail.branchConductor.label} 75 C Cu (${detail.branchConductor.totalAmpacityA} A), EGC ${detail.branchConductor.egcLabel} Cu; NEC 625.43 disconnect ${detail.disconnectRequired ? "REQUIRED" : "not required"}`,
      cite: [CITE_625_40, CITE_625_41, CITE_625_43, CITE_310_16],
    },
    {
      label: "Unmanaged vs EMS managed feeder (NEC 220.57 / 625.42 / 750.30)",
      detail: `${pairs ? `AB/BC/CA = ${pairs.ab}/${pairs.bc}/${pairs.ca} circuits, peak line governs. ` : ""}Unmanaged = ${detail.unmanagedFeederKva} kVA (${detail.unmanagedFeederAmps} A, 125% = ${detail.unmanagedMinAmpacityA} A -> ${detail.unmanagedOcpdA} A OCPD); ${i.ems_mode} managed = ${detail.managedFeederKva} kVA (${detail.managedFeederAmps} A, 125% = ${detail.managedMinAmpacityA} A -> ${detail.managedOcpdA} A OCPD, saving ${detail.feederCapacitySavingsPct}% demand); feeder conductors: ${detail.feederConductor.sets} set(s) ${detail.feederConductor.label} 75 C Cu (${detail.feederConductor.totalAmpacityA} A), EGC ${detail.feederConductor.egcLabel} Cu`,
      cite: [CITE_220_57, CITE_625_42, CITE_750_30, CITE_310_16],
    },
    {
      label: "Voltage drop (NEC Chapter 9 Table 9)",
      detail: `Feeder (${i.feeder_length_ft} ft, ${i.conduit.toUpperCase()}): ${detail.feederVoltageDropV} V (${detail.feederVoltageDropPct}% <= 3.0%); Branch (${i.branch_length_ft} ft): ${detail.branchVoltageDropV} V (${detail.branchVoltageDropPct}%); Combined: ${detail.totalVoltageDropPct}% <= 5.0% -> ${detail.voltageDropOk ? "OK" : "FAIL"}`,
      cite: [CITE_CH9_T9],
    },
    {
      label: "Service headroom & dwell-time performance",
      detail: `${detail.availableEvseAmpacityA !== null ? `Service ${detail.existingServiceAmps} A (${i.service_reserve_pct}% reserve -> ${detail.usableServiceAmps} A usable) minus 125% of ${detail.existingPeakDemandAmps} A peak = ${detail.availableEvseAmpacityA} A headroom (max EMS setpoint ${detail.recommendedEmsSetpointA} A); ` : "Existing service not checked. "}Peak per-charger delivery = ${detail.minAmpsPerCharger} A (${detail.effectiveKwPerChargerAtPeak} kW, ${detail.milesPerHourAdded} mph, ${detail.kwhDeliveredInDwell} kWh in ${i.dwell_hours} hr)`,
      cite: [CITE_220_87, CITE_J1772, CITE_DWELL],
    },
  ];

  const issues: CalcIssue[] = [];
  if (!branchOcpdOk) {
    issues.push({
      severity: "error",
      message: `Branch circuit sizing FAIL (NEC 625.41 / 240.6(A)): 125% continuous load ${detail.branchMinAmpacityA} A exceeds single-circuit standard ratings or copper conductor table bounds.`,
      cite: [CITE_625_41, CITE_240_6A],
    });
  }
  if (!feederAmpacityOk) {
    issues.push({
      severity: "error",
      message: `Feeder sizing FAIL (NEC 625.42 / 310.16): managed continuous load ${detail.managedMinAmpacityA} A cannot be served within standard OCPD/parallel conductor limits.`,
      cite: [CITE_625_42, CITE_310_16],
    });
  }
  if (!serviceHeadroomOk && detail.availableEvseAmpacityA !== null) {
    issues.push({
      severity: "error",
      message: `Service headroom FAIL (NEC 220.87 / 750.30): EVSE continuous feeder requirement (${detail.managedMinAmpacityA} A) exceeds available service headroom (${detail.availableEvseAmpacityA} A on ${detail.existingServiceAmps} A service with ${i.service_reserve_pct}% reserve and ${detail.existingPeakDemandAmps} A peak demand). ${detail.recommendedEmsSetpointA !== null && detail.recommendedEmsSetpointA > 0 ? `Enable NEC 750.30 EMS at <= ${detail.recommendedEmsSetpointA} A to avoid a service upgrade.` : "Existing service has zero available headroom; service upgrade required."}`,
      cite: [CITE_220_87, CITE_750_30],
    });
  }
  if (!j1772MinCurrentOk) {
    issues.push({
      severity: "error",
      message: `Over-subscribed EMS FAIL (SAE J1772): ${detail.minAmpsPerCharger} A per charger at 100% occupancy (${i.charger_count} chargers) falls below the 6.0 A SAE J1772 minimum pilot floor. Increase EMS setpoint or reduce chargers per feeder.`,
      cite: [CITE_J1772, CITE_750_30],
    });
  } else if (!minGuaranteedCurrentOk) {
    issues.push({
      severity: "error",
      message: `Minimum guaranteed current FAIL (NEC 750.30): ${detail.minAmpsPerCharger} A per charger at peak occupancy is below the specified ${i.min_guaranteed_amps} A project target.`,
      cite: [CITE_750_30],
    });
  }
  if (!voltageDropOk) {
    issues.push({
      severity: "error",
      message: `Voltage drop FAIL (NEC Chapter 9 Table 9): feeder VD = ${detail.feederVoltageDropPct}% (limit 3.0%), combined VD = ${detail.totalVoltageDropPct}% (limit 5.0%). Upsize feeder or branch conductors.`,
      cite: [CITE_CH9_T9],
    });
  }
  if (disconnectRequired) {
    issues.push({
      severity: "info",
      message: `NEC 625.43 disconnecting means REQUIRED: circuit exceeds 60 A (${detail.branchOcpdA} A OCPD) or 150 V to ground (${voltageToGroundV} V to ground). Provide a lockable disconnecting means in a readily accessible location.`,
      cite: [CITE_625_43],
    });
  }
  issues.push({ severity: "info", message: EVSE_EMS_SCOPE_NOTE, cite: [CITE_625_41, CITE_750_30] });
  issues.push({ severity: "info", message: EVSE_EMS_INPUTS_NOTE, cite: [CITE_220_57] });

  return { values, steps, issues, detail };
}

export const EVSE_EMS_NEC625_EXAMPLE: EvseEmsNec625Input = {
  mark: "EV-L2",
  service_voltage_v: 208,
  phase: 3,
  level: "level_2_ac",
  charger_count: 24,
  charger_output_amps: 48,
  ems_mode: "static_setpoint",
  ems_setpoint_amps: 320,
  min_guaranteed_amps: 16,
  feeder_length_ft: 80,
  branch_length_ft: 50,
  conduit: "emt",
  dwell_hours: 8,
};

export const evseEmsNec625Calc = defineCalc({
  id: EVSE_EMS_NEC625_CALC_ID,
  version: EVSE_EMS_NEC625_CALC_VERSION,
  domain: "electrical",
  title: "EVSE load management system (EMS), branch/feeder sizing & service headroom (NEC 625 / 750)",
  summary:
    "NFPA 70 (NEC 2023) Article 625 & Article 750 EVSE branch circuit and feeder sizing for Level 2 AC and DC Fast Chargers: 125% continuous OCPD (240.6(A)) and 75 C Cu conductors (Table 310.16), NEC 625.43 disconnecting means, NEC 220.57 unmanaged demand vs NEC 625.42/750.30 static or dynamic EMS load management, existing service headroom, Chapter 9 Table 9 voltage drop, SAE J1772 6 A floor, and dwell-time charging performance.",
  codeFamily: null,
  needsModel: false,
  input: evseEmsNec625InputSchema,
  example: EVSE_EMS_NEC625_EXAMPLE,
  references: EVSE_EMS_NEC625_REFERENCES,
  run: (input) => runEvseEmsNec625(input),
});
